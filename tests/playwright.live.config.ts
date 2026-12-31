import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.VERUNE_E2E_BASE_URL ?? 'http://127.0.0.1:8080';

export default defineConfig({
  testDir: './e2e',
  testMatch: [
    '**/auth-otp.spec.ts',
    '**/ap-lifecycle.spec.ts',
    '**/scan-bezier-nd123.spec.ts',
    '**/sample-library.spec.ts',
    '**/ui-ux-polish.spec.ts',
    '**/vendor-portal.spec.ts',
    '**/admin-audit-reports.spec.ts',
  ],
  outputDir: '../docs/qa/evidence/full-suite/e2e/test-results',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: [
    ['list'],
    ['json', { outputFile: '../docs/qa/evidence/full-suite/e2e/playwright-results.json' }],
    ['html', { outputFolder: '../docs/qa/evidence/full-suite/e2e/html-report', open: 'never' }],
  ],
  use: {
    baseURL,
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
    colorScheme: 'light',
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  expect: { timeout: 15_000 },
  timeout: 90_000,
  projects: [
    {
      name: 'chromium-desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'firefox-desktop',
      grep: /@cross-browser/,
      use: { ...devices['Desktop Firefox'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'webkit-desktop',
      grep: /@cross-browser/,
      use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'mobile-chrome',
      grep: /@cross-browser/,
      use: { ...devices['Pixel 7'] },
    },
    {
      name: 'mobile-safari',
      grep: /@cross-browser/,
      use: { ...devices['iPhone 13'] },
    },
  ],
});
