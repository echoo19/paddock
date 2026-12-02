import { defineConfig } from '@playwright/test';

// Drives the built app (dist/) in fixture mode. GT3_E2E_PORT lets two checkouts run it at once.
const port = Number(process.env.GT3_E2E_PORT ?? 4799);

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
