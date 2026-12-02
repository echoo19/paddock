import { defineConfig } from '@playwright/test';

// The exported showcase, opened from disk with the browser offline. Reads the bundles
// `pnpm showcase:fixture` assembles under <repo>/.tmp/.
export default defineConfig({
  testDir: 'e2e-showcase',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    viewport: { width: 1440, height: 900 },
  },
});
