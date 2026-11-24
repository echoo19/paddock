import { defineConfig } from 'vitest/config';

// Resolve @paddock/shared to its TypeScript source so tests run without a build.
// Worker threads cannot run TypeScript, so test/setup.ts builds the package first.
const conditions = ['@paddock/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/setup.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
