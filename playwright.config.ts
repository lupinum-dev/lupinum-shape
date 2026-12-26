import { defineConfig, devices } from "@playwright/test";

const e2ePort = process.env.E2E_PORT ?? "5173";
const e2eUrl = `http://127.0.0.1:${e2ePort}`;

export default defineConfig({
  fullyParallel: true,
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  reporter: "list",
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  timeout: 30_000,
  use: {
    actionTimeout: 10_000,
    baseURL: e2eUrl,
    // E2E_CHANNEL=chrome uses the installed Chrome instead of Playwright's own Chromium.
    channel: process.env.E2E_CHANNEL,
    trace: "retain-on-failure",
  },
  webServer: {
    command: `vp dev apps/studio --host 127.0.0.1 --port ${e2ePort}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    url: e2eUrl,
  },
});
