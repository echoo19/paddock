import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

const conditions = ['@paddock/source', ...defaultServerConditions];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    // Generates the per-test-run fixture data the fixture data source reads.
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 20000,
  },
});
