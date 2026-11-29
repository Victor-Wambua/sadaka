import { defineConfig, devices } from '@playwright/test';

const chrome = process.env.CHROME_PATH;

/** Screenshots are rebuilt with `npm run screenshots`; they are evidence for docs/ACCEPTANCE.md and docs/UX-REVIEW.md. */
export default defineConfig({
  testDir: 'e2e',
  testMatch: /screenshots\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  timeout: 2_400_000,
  use: {
    baseURL: 'http://localhost:4414',
    ...devices['Desktop Chrome'],
    ...(chrome ? { launchOptions: { executablePath: chrome } } : {}),
  },
  webServer: {
    command: 'npm run build && npm run preview',
    url: 'http://localhost:4414',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
