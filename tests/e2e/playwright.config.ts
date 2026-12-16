import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests drive the real Management Website and Staff App in a browser.
 * They run against their own embedded database (.data/e2e-postgres) on port 4310, never the app's own data.
 * Set PW_CHROME to use an installed Chrome instead of Playwright's own browser.
 */
const env = { AW_ENV: 'test', PORT: '4310', AW_DATA_DIR: '.data/e2e-postgres', AW_PG_PORT: '54349' };
const executablePath = process.env.PW_CHROME || undefined;

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { outputFolder: '../../playwright-report', open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:4310',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: { executablePath, args: executablePath ? ['--no-sandbox'] : [] },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: 'node --import tsx server/src/scripts/reset.ts && node --import tsx server/src/start.ts',
    cwd: '../..',
    url: 'http://127.0.0.1:4310/api/health',
    env,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
