import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn(), report: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: mocks.queryRaw } }));
vi.mock("@/lib/monitoring", () => ({ reportErrorInBackground: mocks.report }));

const { clientIp, decide, enforceRateLimit, hit, LOGIN_PER_EMAIL, LOGIN_PER_IP, rateKey, rateLimitsOff, waitText, windowStartFor } = await import("@/lib/rate-limit");

const MINUTE = 60_000;
const rule = { limit: 5, windowMs: 15 * MINUTE };

beforeEach(() => {
  mocks.queryRaw.mockReset();
  mocks.report.mockReset();
});

describe("windowStartFor", () => {
  it("rounds down to the start of the window", () => {
    expect(windowStartFor(new Date("2026-12-13T10:07:30Z"), 15 * MINUTE)).toEqual(new Date("2026-12-13T10:00:00Z"));
    expect(windowStartFor(new Date("2026-12-13T10:15:00Z"), 15 * MINUTE)).toEqual(new Date("2026-12-13T10:15:00Z"));
    expect(windowStartFor(new Date("2026-12-13T10:00:59Z"), MINUTE)).toEqual(new Date("2026-12-13T10:00:00Z"));
  });
});

describe("decide", () => {
  const start = new Date("2026-12-13T10:00:00Z");

  it("allows up to the limit", () => {
    expect(decide(1, rule, start, start)).toEqual({ allowed: true, remaining: 4, retryAfterSec: 0 });
    expect(decide(5, rule, start, start)).toEqual({ allowed: true, remaining: 0, retryAfterSec: 0 });
  });

  it("refuses past the limit until the window ends", () => {
    expect(decide(6, rule, start, new Date("2026-12-13T10:10:00Z"))).toEqual({ allowed: false, remaining: 0, retryAfterSec: 300 });
    expect(decide(6, rule, start, new Date("2026-12-13T10:14:59.900Z")).retryAfterSec).toBe(1);
  });
});

describe("waitText", () => {
  it("says minutes in plain words", () => {
    expect(waitText(1)).toBe("a minute");
    expect(waitText(60)).toBe("a minute");
    expect(waitText(61)).toBe("2 minutes");
    expect(waitText(900)).toBe("15 minutes");
  });
});

describe("RATE_LIMIT_OFF", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("lets every request through outside production, without touching the database", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("RATE_LIMIT_OFF", "1");
    expect(rateLimitsOff()).toBe(true);
    expect(await hit("login:1.2.3.4", rule)).toEqual({ allowed: true, remaining: 5, retryAfterSec: 0 });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it("is ignored in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RATE_LIMIT_OFF", "1");
    expect(rateLimitsOff()).toBe(false);
    mocks.queryRaw.mockResolvedValue([{ count: 6 }]);
    expect((await hit("login:1.2.3.4", rule)).allowed).toBe(false);
  });
});

describe("hit", () => {
  it("counts the request in the database and reads back the count", async () => {
    mocks.queryRaw.mockResolvedValue([{ count: 3 }]);
    const result = await hit("login:1.2.3.4", rule, new Date("2026-12-13T10:07:00Z"));
    expect(result).toEqual({ allowed: true, remaining: 2, retryAfterSec: 0 });
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
    const values = mocks.queryRaw.mock.calls[0]!.slice(1);
    expect(values).toEqual(["login:1.2.3.4", new Date("2026-12-13T10:00:00Z")]);
  });

  it("caps very long keys", async () => {
    mocks.queryRaw.mockResolvedValue([{ count: 1 }]);
    await hit("x".repeat(500), rule);
    expect((mocks.queryRaw.mock.calls[0]![1] as string).length).toBe(200);
  });

  it("allows the request and reports when the database fails", async () => {
    mocks.queryRaw.mockRejectedValue(new Error("connection lost"));
    expect(await hit("login:1.2.3.4", rule)).toEqual({ allowed: true, remaining: 5, retryAfterSec: 0 });
    expect(mocks.report).toHaveBeenCalledTimes(1);
  });
});

describe("clientIp", () => {
  it("prefers x-real-ip", () => {
    expect(clientIp(new Headers({ "x-real-ip": " 9.9.9.9 ", "x-forwarded-for": "1.1.1.1" }))).toBe("9.9.9.9");
  });

  it("falls back to the first x-forwarded-for address", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" }))).toBe("1.2.3.4");
  });

  it("says unknown when there is no address", () => {
    expect(clientIp(new Headers())).toBe("unknown");
    expect(clientIp(new Headers({ "x-forwarded-for": " , " }))).toBe("unknown");
  });
});

describe("rateKey", () => {
  it("hashes the value so no email or IP is stored", () => {
    const key = rateKey("login-email", "ana@example.com");
    expect(key).toMatch(/^login-email:[0-9a-f]{32}$/);
    expect(key).not.toContain("ana");
  });

  it("treats case and spaces as the same person", () => {
    expect(rateKey("login-email", " Ana@Example.com ")).toBe(rateKey("login-email", "ana@example.com"));
  });

  it("keeps scopes apart", () => {
    expect(rateKey("login-ip", "1.2.3.4")).not.toBe(rateKey("login-email", "1.2.3.4"));
  });
});

describe("login limits", () => {
  it("allow more tries per IP than per email", () => {
    expect(LOGIN_PER_IP.limit).toBeGreaterThan(LOGIN_PER_EMAIL.limit);
    expect(LOGIN_PER_EMAIL).toEqual({ limit: 10, windowMs: 15 * MINUTE });
  });
});

describe("enforceRateLimit", () => {
  it("does nothing within the limit", async () => {
    mocks.queryRaw.mockResolvedValue([{ count: 5 }]);
    await expect(enforceRateLimit("login:1.2.3.4", rule)).resolves.toBeUndefined();
  });

  it("throws a 429 with a plain message past the limit", async () => {
    mocks.queryRaw.mockResolvedValue([{ count: 6 }]);
    await expect(enforceRateLimit("login:1.2.3.4", rule)).rejects.toMatchObject({
      status: 429,
      code: "TOO_MANY_REQUESTS",
      message: expect.stringMatching(/^Too many attempts\. Please wait (a minute|\d+ minutes) and try again\.$/),
    });
  });
});
