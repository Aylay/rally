import { defineConfig } from "@playwright/test";

const PORT = 3211;
const HOST_PORT = 3212; // the local server that the server of the site reads

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  reporter: "list",
  use: { baseURL: `http://localhost:${PORT}`, browserName: "chromium" },
  projects: [
    {
      name: "e2e",
      testMatch: "**/*.spec.ts",
      // Second barrier behind the request blocking of the tests: no outside host can be resolved.
      use: { launchOptions: { args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] } },
    },
    { name: "screenshots", testMatch: "**/*.capture.ts" },
  ],
  webServer: [{
    command: "node e2e/liveHost.mts",
    url: `http://localhost:${HOST_PORT}/ready`,
    reuseExistingServer: false,
    env: { PORT: String(HOST_PORT) },
  }, {
    command: `pnpm run build && pnpm exec next start --port ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 180_000,
    // Fictional addresses, inlined at build time. The tests simulate every response to the browser.
    env: {
      NEXT_PUBLIC_RALLY_STATE_URL: "https://anchor.test/state",
      NEXT_PUBLIC_RALLY_WS_URL: "wss://room.test",
      NEXT_PUBLIC_RALLY_STATS_URL: "https://stats.test/",
      NEXT_PUBLIC_RALLY_LIVE_URL: "https://live.test/",
      NEXT_PUBLIC_RALLY_LIVE_WS_URL: "wss://live-room.test/",
      RALLY_LIVE_SERVER_URL: `http://localhost:${HOST_PORT}/`,
    },
  }],
});
