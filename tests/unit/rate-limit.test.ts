import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn(), report: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: mocks.queryRaw } }));
vi.mock("@/lib/monitoring", () => ({ reportErrorInBackground: mocks.report }));

const { decide, enforceRateLimit, hit, waitText, windowStartFor } = await import("@/lib/rate-limit");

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
