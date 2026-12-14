import { createHash } from "node:crypto";
import { ApiError } from "./api";
import { prisma } from "./db";
import { reportErrorInBackground } from "./monitoring";

// Fixed-window rate limiting kept in Postgres, so no paid service is needed. Each key (for
// example "login:<ip>") gets `limit` requests per window. The count is one atomic statement, so
// parallel requests cannot slip past it. Real time is used on purpose: NF_FAKE_NOW would freeze
// the window and lock a developer out.

export type RateRule = { limit: number; windowMs: number };
export type RateResult = { allowed: boolean; remaining: number; retryAfterSec: number };

const MAX_KEY_LENGTH = 200;
const MINUTE = 60_000;

/**
 * Sign-in limits. Per email stops guessing one account's password from many addresses; per IP
 * stops one address trying many accounts. The IP limit is higher because offices and mobile
 * networks put many people behind one address.
 */
export const LOGIN_PER_EMAIL: RateRule = { limit: 10, windowMs: 15 * MINUTE };
export const LOGIN_PER_IP: RateRule = { limit: 50, windowMs: 15 * MINUTE };

/**
 * The visitor's IP address. Vercel sets x-real-ip and x-forwarded-for itself, so they can be
 * trusted there. When self-hosting, put the app behind a proxy that sets them too.
 */
export function clientIp(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}

/** A key like "login-email:3f2a…". The value is hashed so no email or IP is stored in the table. */
export function rateKey(scope: string, value: string): string {
  return `${scope}:${createHash("sha256").update(value.trim().toLowerCase()).digest("hex").slice(0, 32)}`;
}

/** Start of the fixed window that contains `at`. */
export function windowStartFor(at: Date, windowMs: number): Date {
  return new Date(Math.floor(at.getTime() / windowMs) * windowMs);
}

/** Whether the `count`-th request in this window is allowed, and how long to wait if not. */
export function decide(count: number, rule: RateRule, windowStart: Date, at: Date): RateResult {
  const allowed = count <= rule.limit;
  const remaining = Math.max(0, rule.limit - count);
  const retryAfterSec = allowed ? 0 : Math.max(1, Math.ceil((windowStart.getTime() + rule.windowMs - at.getTime()) / 1000));
  return { allowed, remaining, retryAfterSec };
}

/** "a minute" or "5 minutes", for the message a guest sees. */
export function waitText(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  return minutes <= 1 ? "a minute" : `${minutes} minutes`;
}

/**
 * RATE_LIMIT_OFF=1 turns limits off for the end-to-end tests, which sign in as the same few
 * accounts from one address many times. It is ignored in production.
 */
export function rateLimitsOff(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.RATE_LIMIT_OFF === "1";
}

/** Counts one request against `key`. If the count cannot be stored, the request is allowed. */
export async function hit(key: string, rule: RateRule, at: Date = new Date()): Promise<RateResult> {
  if (rateLimitsOff()) return { allowed: true, remaining: rule.limit, retryAfterSec: 0 };
  const start = windowStartFor(at, rule.windowMs);
  try {
    const rows = await prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO "rate_limits" ("key", "windowStart", "count") VALUES (${key.slice(0, MAX_KEY_LENGTH)}, ${start}, 1)
      ON CONFLICT ("key", "windowStart") DO UPDATE SET "count" = "rate_limits"."count" + 1
      RETURNING "count"`;
    return decide(Number(rows[0]?.count ?? 1), rule, start, at);
  } catch (error) {
    reportErrorInBackground(error, { message: "Rate limit check failed; request allowed", tags: { area: "rate-limit" } });
    return { allowed: true, remaining: rule.limit, retryAfterSec: 0 };
  }
}

/** Throws a 429 the API and forms already know how to show when `key` is over its limit. */
export async function enforceRateLimit(key: string, rule: RateRule): Promise<void> {
  const result = await hit(key, rule);
  if (!result.allowed) {
    throw new ApiError(429, "TOO_MANY_REQUESTS", `Too many attempts. Please wait ${waitText(result.retryAfterSec)} and try again.`);
  }
}
