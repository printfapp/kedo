// End-to-end tests of the desktop app on .kedo files (e2e/files): no server,
// the app in a pretend desktop (e2e/files/fake.ts). A Vite on port 1432 serves
// the app as built without add-ons; your dev Vite (1441) is left alone.
// KEDO_E2E_APP overrides (an app already running).
import "./e2e/sigterm";
import { defineConfig, devices } from "@playwright/test";

const APP = process.env.KEDO_E2E_APP ?? "http://127.0.0.1:1432";

export default defineConfig({
  testDir: "e2e/files",
  timeout: 30_000,
  fullyParallel: false,
  workers: 3,
  reporter: [["list"]],
  use: {
    baseURL: APP,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    viewport: { width: 1440, height: 900 },
  },
  // Uses the installed Google Chrome (channel "chrome"), so no browser download is needed.
  projects: [
    {
      name: "chrome",
      use: {
        ...devices["Desktop Chrome"],
        channel: "chrome",
        viewport: { width: 1440, height: 900 },
        // Real 15px scrollbars, as on a Mac with a mouse ("Show scroll bars: Always").
        launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
      },
    },
  ],
  webServer: process.env.KEDO_E2E_APP
    ? []
    : [
        {
          // --bypass-lock: Vite refuses a second dev server for the project (your dev one on 1441) otherwise.
          command:
            "node e2e/while-parent.mjs node_modules/.bin/vite --port 1432 --strictPort --host 127.0.0.1 --bypass-lock",
          url: APP,
          reuseExistingServer: false,
          timeout: 60_000,
          env: { KEDO_FILES_ONLY: "1" },
        },
      ],
});
