import { defineConfig, devices } from '@playwright/test';

const PORT = 3100;
const FAKE_LLM_PORT = 4011;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  // The build has a service worker; tests that aren't about it run without one (m6 turns it on).
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`, trace: 'retain-on-failure', serviceWorkers: 'block' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  // A throwaway data dir per run, against the production Node build.
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : [
        {
          command: `node scripts/e2e-server.mjs ${PORT}`,
          url: `http://localhost:${PORT}/api/health`,
          reuseExistingServer: false,
          timeout: 60_000,
        },
        // A stand-in OpenAI-compatible model, so the AI flow runs without a real key.
        { command: `node scripts/e2e-fake-llm.mjs ${FAKE_LLM_PORT}`, port: FAKE_LLM_PORT, reuseExistingServer: false, timeout: 20_000 },
      ],
});
