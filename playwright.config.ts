import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: "chromium",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: `npx next dev -p ${PORT}`,
    url: `http://localhost:${PORT}/api/v1/branches`,
    reuseExistingServer: true,
    timeout: 240_000,
    // Lunchtime in the seeded branches' timezone, so tests pass at any hour. Rate limits are
    // off because the tests sign in as the same few accounts many times from one address.
    env: { NF_FAKE_NOW: "2026-11-05T18:30:00Z", RATE_LIMIT_OFF: "1" },
  },
});
