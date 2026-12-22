import { defineConfig } from '@playwright/test';

const PORT = 4173;
const CI = Boolean(process.env.CI);

/**
 * Browser tests against the production build (`npm run build` first, or use
 * `npm run test:e2e`). CI machines have no GPU, so WebGL runs in software at
 * a low frame rate: the tests wait on the engine's own state, never on the clock.
 */
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  workers: 2,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: CI ? [['github'], ['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    browserName: 'chromium',
    viewport: { width: 800, height: 500 },
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npm run preview -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !CI,
  },
});
