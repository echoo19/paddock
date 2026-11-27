import { defineConfig, devices } from '@playwright/test';

// Browsers live in .toolchain/ms-playwright (PLAYWRIGHT_BROWSERS_PATH, set by scripts/env.sh).
//
// The specs under e2e/ are the browser half of the Phase 6 and Phase 8 gates. Each spec starts
// its own `gt3 start` on a free port with a data directory under .tmp/qa/ (see
// gates/support/product.ts), so nothing here depends on a fixed port, and stops it when done.
// One worker: the frame-time measurement must not share the machine with another browser.
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
});
