import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

const conditions = ['@gt3/source', ...defaultServerConditions];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    // Generates the per-test-run fixture data the fixture data source reads.
    globalSetup: ['test/global-setup.ts'],
    // Each test from a clean history entry.
    setupFiles: ['test/each-setup.ts'],
    testTimeout: 20000,
  },
});
