import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildEnvelope,
  buildEvent,
  forgetSentErrors,
  isRepeat,
  parseDsn,
  parseStack,
  reportError,
  reportErrorInBackground,
  stripQuery,
} from "@/lib/monitoring";
import { clientErrorSchema, isSameOrigin } from "@/lib/validation/client-errors";

const DSN = "https://publickey123@o42.ingest.sentry.io/4507";

describe("parseDsn", () => {
  it("builds the envelope URL and key from a Sentry DSN", () => {
    expect(parseDsn(DSN)).toEqual({ endpoint: "https://o42.ingest.sentry.io/api/4507/envelope/", publicKey: "publickey123" });
  });

  it("keeps a path prefix, as self-hosted GlitchTip installs can have", () => {
    expect(parseDsn("https://key@errors.example.com/glitchtip/12")?.endpoint).toBe("https://errors.example.com/glitchtip/api/12/envelope/");
  });

  it.each([undefined, "", "   ", "not a url", "https://o42.ingest.sentry.io/4507", "https://key@o42.ingest.sentry.io/", "https://key@host/abc"])(
    "returns null for %j",
    (value) => {
      expect(parseDsn(value)).toBeNull();
    },
  );
});

describe("stripQuery", () => {
  it("drops query strings and fragments, which can carry tokens", () => {
    expect(stripQuery("/reset-password?token=secret")).toBe("/reset-password");
    expect(stripQuery("/menu#bowls")).toBe("/menu");
    expect(stripQuery("/order/abc")).toBe("/order/abc");
    expect(stripQuery(undefined)).toBeUndefined();
  });
});

describe("parseStack", () => {
  it("reads V8 frames oldest first and marks library code", () => {
    const stack = [
      "Error: boom",
      "    at refundPayment (/app/lib/payments/index.ts:84:11)",
      "    at async handler (/app/node_modules/next/server.js:10:5)",
      "    at /app/lib/api.ts:40:20",
      "    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
    ].join("\n");
    const frames = parseStack(stack);
    expect(frames.map((frame) => frame.filename)).toEqual([
      "node:internal/process/task_queues",
      "/app/lib/api.ts",
      "/app/node_modules/next/server.js",
      "/app/lib/payments/index.ts",
    ]);
    expect(frames[frames.length - 1]).toEqual({ function: "refundPayment", filename: "/app/lib/payments/index.ts", lineno: 84, colno: 11, in_app: true });
    expect(frames[0]?.in_app).toBe(false);
    expect(frames[2]?.in_app).toBe(false);
  });

  it("returns nothing for a missing or non-V8 stack", () => {
    expect(parseStack(undefined)).toEqual([]);
    expect(parseStack("render@https://site/chunk.js:1:200")).toEqual([]);
  });
});

describe("buildEvent", () => {
  it("describes an error with tags, request and no query string", () => {
    const error = Object.assign(new Error("Database is down"), { digest: "123456" });
    const event = buildEvent(error, { message: "Order failed", tags: { area: "api" }, request: { path: "/order/1?t=x", method: "POST" } }, "a".repeat(32));
    expect(event.event_id).toBe("a".repeat(32));
    expect(event.platform).toBe("node");
    expect(event.message).toEqual({ formatted: "Order failed" });
    expect(event.exception.values[0]!).toMatchObject({ type: "Error", value: "Database is down" });
    expect(event.tags).toEqual({ source: "server", digest: "123456", area: "api" });
    expect(event.request).toEqual({ url: "/order/1", method: "POST" });
  });

  it("keeps a browser stack it cannot parse as text", () => {
    const error = new Error("Bad state");
    error.stack = "render@https://site/chunk.js:1:200";
    const event = buildEvent(error, { source: "browser", extra: { id: "x" } });
    expect(event.platform).toBe("javascript");
    expect(event.exception.values[0]!.stacktrace).toBeUndefined();
    expect(event.extra).toEqual({ id: "x", stack: "render@https://site/chunk.js:1:200" });
  });

  it("handles values that are not errors", () => {
    expect(buildEvent("plain text").exception.values[0]!).toMatchObject({ type: "NonError", value: "plain text" });
    expect(buildEvent({ code: 7 }).exception.values[0]!).toMatchObject({ type: "NonError", value: '{"code":7}' });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(buildEvent(circular).exception.values[0]!.value).toBe("[object Object]");
  });
});

describe("buildEnvelope", () => {
  it("writes three JSON lines: envelope header, item header, event", () => {
    const event = buildEvent(new Error("x"), {}, "b".repeat(32));
    const lines = buildEnvelope(event).trimEnd().split("\n");
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]!)).toMatchObject({ event_id: "b".repeat(32) });
    expect(JSON.parse(lines[1]!)).toEqual({ type: "event" });
    expect(JSON.parse(lines[2]!).exception.values[0]!.value).toBe("x");
  });
});

describe("isRepeat", () => {
  beforeEach(() => forgetSentErrors());

  it("lets the same error through once per ten minutes", () => {
    const start = 1_000_000;
    expect(isRepeat(new Error("Email failed"), {}, start)).toBe(false);
    expect(isRepeat(new Error("Email failed"), {}, start + 60_000)).toBe(true);
    expect(isRepeat(new Error("Email failed"), {}, start + 10 * 60_000)).toBe(false);
  });

  it("treats a different message or context as a new error", () => {
    expect(isRepeat(new Error("a"), {})).toBe(false);
    expect(isRepeat(new Error("b"), {})).toBe(false);
    expect(isRepeat(new Error("a"), { message: "Refund failed" })).toBe(false);
    expect(isRepeat(new Error("a"), { source: "browser" })).toBe(false);
  });

  it("stays bounded when many different errors arrive", () => {
    for (let i = 0; i < 500; i++) isRepeat(new Error(`error ${i}`), {}, 5_000);
    expect(isRepeat(new Error("error 499"), {}, 5_000)).toBe(true);
  });
});

describe("reportError", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    forgetSentErrors();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("only logs when no DSN is set", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    await reportError(new Error("boom"), { message: "Something broke" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith("Something broke", expect.any(Error), "");
  });

  it("sends an envelope with the auth header when a DSN is set", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    await reportError(new Error("boom"), { tags: { area: "api" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://o42.ingest.sentry.io/api/4507/envelope/");
    expect(init.method).toBe("POST");
    expect(init.headers["X-Sentry-Auth"]).toContain("sentry_key=publickey123");
    expect(init.body).toContain('"value":"boom"');
  });

  it("sends a repeated error only once", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    await reportError(new Error("same"));
    await reportError(new Error("same"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledTimes(2);
  });

  it("never throws when the collector is down or refuses", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    await expect(reportError(new Error("first"))).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await expect(reportError(new Error("second"))).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith("Error report was refused", 429);
  });

  it("reports in the background outside a request without throwing", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    expect(() => reportErrorInBackground(new Error("later"))).not.toThrow();
    expect(console.error).toHaveBeenCalledWith(expect.any(Error));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });
});

describe("client error reports", () => {
  it("accepts a normal report and fills in the name", () => {
    expect(clientErrorSchema.parse({ message: "x", path: "/menu" })).toEqual({ name: "Error", message: "x", path: "/menu" });
  });

  it("rejects oversized or odd reports", () => {
    expect(clientErrorSchema.safeParse({ message: "x".repeat(1001), path: "/" }).success).toBe(false);
    expect(clientErrorSchema.safeParse({ message: "x", stack: "s".repeat(8001), path: "/" }).success).toBe(false);
    expect(clientErrorSchema.safeParse({ message: "x", path: "https://evil.example/" }).success).toBe(false);
  });

  it("only takes reports from this site's pages", () => {
    expect(isSameOrigin("https://naturefood.example", "naturefood.example")).toBe(true);
    expect(isSameOrigin("http://localhost:3000", "localhost:3000")).toBe(true);
    expect(isSameOrigin(null, "naturefood.example")).toBe(true);
    expect(isSameOrigin("https://evil.example", "naturefood.example")).toBe(false);
    expect(isSameOrigin("https://naturefood.example", null)).toBe(false);
    expect(isSameOrigin("not a url", "naturefood.example")).toBe(false);
  });
});
