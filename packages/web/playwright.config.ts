import { defineConfig } from '@playwright/test';

/**
 * Self-check for the web package: drives the built app (dist/) in fixture
 * mode. Run with `pnpm --filter @paddock/web e2e` (builds first).
 */
// PADDOCK_E2E_PORT lets two checkouts (the main one and a worktree) run the suite side by side.
const port = Number(process.env.PADDOCK_E2E_PORT ?? 4799);

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${port}/`,
    viewport: { width: 1600, height: 900 },
  },
  webServer: {
    command: `vite preview --port ${port} --strictPort`,
    url: `http://localhost:${port}/`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
