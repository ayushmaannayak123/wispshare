// Browser tests for WispShare. `npm test` in this folder starts the API and
// the built site by itself, so there's nothing else to run first.
//
// By default the API uses its in-memory store and local disk. To test against
// Redis and S3/MinIO, set REDIS_URL / S3_* in the environment before running.
import { defineConfig, devices } from "@playwright/test";

const API_PORT = 4100;
const WEB_PORT = 5173;
// Set E2E_BASE_URL to test an already-running site instead (e.g. the Docker
// stack: E2E_BASE_URL=http://localhost:8080).
const EXTERNAL = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: "./tests",
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: EXTERNAL || `http://localhost:${WEB_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } }],
  webServer: EXTERNAL ? undefined : [
    {
      command: "npm start",
      cwd: "../server",
      url: `http://localhost:${API_PORT}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        PORT: String(API_PORT),
        CLIENT_ORIGIN: `http://localhost:${WEB_PORT}`,
        ADMIN_KEY: "e2e-admin",
      },
    },
    {
      command: `npm run build && npm run preview -- --port ${WEB_PORT} --strictPort`,
      cwd: "../client",
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: { VITE_API_URL: `http://localhost:${API_PORT}` },
    },
  ],
});
