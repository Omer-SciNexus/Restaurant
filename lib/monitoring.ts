import { after } from "next/server";

// Error reporting with no SDK and no paid service. When SENTRY_DSN is set, errors go to any
// Sentry-compatible collector over its public HTTP protocol: Sentry's free plan, or GlitchTip
// self-hosted. Without a DSN they are only written to the server log, as before.
//
// Privacy: no headers, cookies, query strings or user details are sent. Query strings are
// dropped because some links carry tokens (password reset, guest order links).
//
// Reporting never throws and never makes a guest wait: the send has a short timeout, and inside
// a request it runs after the response has gone.

export type ErrorContext = {
  /** What was happening, for example "Refund failed". Shown as the event title prefix. */
  message?: string;
  /** Short searchable labels, for example { area: "payments" }. */
  tags?: Record<string, string>;
  /** Extra details for whoever fixes it. Keep ids, never personal data. */
  extra?: Record<string, unknown>;
  request?: { path?: string; method?: string };
  /** "server" by default; the browser report route sets "browser". */
  source?: "server" | "browser";
};

type Dsn = { endpoint: string; publicKey: string };

type Frame = { function?: string; filename: string; lineno?: number; colno?: number; in_app: boolean };

const SEND_TIMEOUT_MS = 3000;
const MAX_FRAMES = 50;
const CLIENT_NAME = "nature-food/0.1.0";
/** The same error is sent at most once per window per server, to stay inside free-plan quotas. */
const REPEAT_WINDOW_MS = 10 * 60_000;
const MAX_REMEMBERED = 200;
const lastSent = new Map<string, number>();

/** Reads a DSN such as https://key@o1.ingest.sentry.io/123 into the envelope URL and key. */
export function parseDsn(dsn: string | undefined): Dsn | null {
  if (!dsn?.trim()) return null;
  try {
    const url = new URL(dsn.trim());
    const segments = url.pathname.split("/").filter(Boolean);
    const projectId = segments.pop();
    if (!url.username || !projectId || !/^\d+$/.test(projectId)) return null;
    const prefix = segments.length ? `/${segments.join("/")}` : "";
    return { endpoint: `${url.protocol}//${url.host}${prefix}/api/${projectId}/envelope/`, publicKey: url.username };
  } catch {
    return null;
  }
}

/** "/order/abc?token=x" → "/order/abc". */
export function stripQuery(path: string | undefined): string | undefined {
  if (!path) return path;
  return path.split(/[?#]/)[0];
}

/** Turns a V8 stack ("at fn (file:1:2)") into frames, oldest call first as Sentry expects. */
export function parseStack(stack: string | undefined): Frame[] {
  if (!stack) return [];
  const frames: Frame[] = [];
  for (const line of stack.split("\n")) {
    const match = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/.exec(line);
    if (!match?.[2]) continue;
    const [, fn, , lineno, colno] = match;
    const filename = match[2];
    frames.push({
      function: fn || undefined,
      filename,
      lineno: Number(lineno),
      colno: Number(colno),
      in_app: !filename.includes("node_modules") && !filename.startsWith("node:"),
    });
    if (frames.length >= MAX_FRAMES) break;
  }
  return frames.reverse();
}

function describe(error: unknown): { type: string; value: string; stack?: string; digest?: string } {
  if (error instanceof Error) {
    const digest = "digest" in error && error.digest ? String(error.digest) : undefined;
    return { type: error.name || "Error", value: error.message, stack: error.stack, digest };
  }
  return { type: "NonError", value: typeof error === "string" ? error : safeJson(error) };
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function buildEvent(error: unknown, context: ErrorContext = {}, eventId: string = newEventId()) {
  const { type, value, stack, digest } = describe(error);
  const frames = parseStack(stack);
  return {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: context.source === "browser" ? "javascript" : "node",
    level: "error",
    logger: context.source ?? "server",
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || "development",
    release: process.env.SENTRY_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA || undefined,
    message: context.message ? { formatted: context.message } : undefined,
    exception: { values: [{ type, value, stacktrace: frames.length ? { frames } : undefined }] },
    tags: { source: context.source ?? "server", ...(digest ? { digest } : {}), ...context.tags },
    // Firefox and Safari stacks are not in V8 format; keep them as text so nothing is lost.
    extra: stack && !frames.length ? { ...context.extra, stack } : context.extra,
    request: context.request ? { url: stripQuery(context.request.path), method: context.request.method } : undefined,
  };
}

/** The envelope body: a header line, an item header line, then the event, each on one line. */
export function buildEnvelope(event: ReturnType<typeof buildEvent>): string {
  const header = { event_id: event.event_id, sent_at: new Date().toISOString() };
  return `${JSON.stringify(header)}\n${JSON.stringify({ type: "event" })}\n${safeJson(event)}\n`;
}

function newEventId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/** True when this error was already sent within the repeat window; otherwise records it. */
export function isRepeat(error: unknown, context: ErrorContext, at: number = Date.now()): boolean {
  const { type, value } = describe(error);
  const key = `${context.source ?? "server"}|${context.message ?? ""}|${type}|${value}`.slice(0, 500);
  const previous = lastSent.get(key);
  if (previous !== undefined && at - previous < REPEAT_WINDOW_MS) return true;
  if (lastSent.size >= MAX_REMEMBERED) {
    for (const [oldKey, sentAt] of lastSent) {
      if (at - sentAt >= REPEAT_WINDOW_MS) lastSent.delete(oldKey);
    }
    if (lastSent.size >= MAX_REMEMBERED) lastSent.clear();
  }
  lastSent.set(key, at);
  return false;
}

/** For tests. */
export function forgetSentErrors(): void {
  lastSent.clear();
}

function logError(error: unknown, context: ErrorContext): void {
  if (context.message) console.error(context.message, error, context.extra ?? "");
  else console.error(error);
}

async function sendError(error: unknown, context: ErrorContext): Promise<void> {
  try {
    const dsn = parseDsn(process.env.SENTRY_DSN);
    if (!dsn || isRepeat(error, context)) return;

    const event = buildEvent(error, context);
    const response = await fetch(dsn.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=${CLIENT_NAME}`,
      },
      body: buildEnvelope(event),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!response.ok) console.error("Error report was refused", response.status);
  } catch (cause) {
    console.error("Error report could not be sent", cause);
  }
}

/** Logs the error and, with a DSN, sends it. Resolves once sent or given up; never rejects. */
export async function reportError(error: unknown, context: ErrorContext = {}): Promise<void> {
  logError(error, context);
  await sendError(error, context);
}

/**
 * Logs now and sends without blocking: inside a request the send runs after the response has
 * gone; outside one (scripts, tests) it starts straight away and is not awaited.
 */
export function reportErrorInBackground(error: unknown, context: ErrorContext = {}): void {
  logError(error, context);
  try {
    after(() => sendError(error, context));
  } catch {
    void sendError(error, context);
  }
}
