import { defineConfig } from '@playwright/test';

/**
 * The exported showcase, opened straight from disk with the browser offline
 * (e2e-showcase/). Reads the bundle `pnpm showcase:fixture` assembles in
 * <repo>/.tmp/showcase-fixture/; `pnpm e2e:showcase` builds and assembles it first.
 */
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
