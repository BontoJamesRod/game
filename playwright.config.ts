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
    viewport: { width: 800, height: 500 },
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    {
      name: 'firefox',
      use: {
        browserName: 'firefox',
        // Without a GPU, Firefox needs telling to use software WebGL. On Linux it
        // also needs a display for that: `xvfb-run npx playwright test`.
        launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true } },
      },
    },
    // Safari's engine.
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: `npm run preview -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !CI,
  },
});
