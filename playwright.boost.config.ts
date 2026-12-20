import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "boosts.spec.ts",
  outputDir: "test-results-boosts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 2,
  use: {
    baseURL: "http://127.0.0.1:5174",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run dev -- --port 5174 --strictPort",
    url: "http://127.0.0.1:5174",
    reuseExistingServer: false,
    env: {
      BOOST_VITE_CACHE_DIR: "node_modules/.vite-boost-site-tests",
      VITE_BOOSTS_ENABLED: "true",
      VITE_BOOST_PAYMENTS_ENABLED: "true",
      VITE_BOOST_RELAYS: "wss://boost-receipts.example",
    },
  },
});
