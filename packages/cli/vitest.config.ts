import { defineConfig } from 'vitest/config';

// Resolve @gt3/shared and @gt3/server to their TypeScript source so tests run without a build.
const conditions = ['@gt3/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
