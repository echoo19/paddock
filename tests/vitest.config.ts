import { defineConfig } from 'vitest/config';

// Resolve @paddock/shared to its TypeScript source so gate tests run without a build.
const conditions = ['@paddock/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['gates/**/*.test.ts', 'golden/**/*.test.ts', 'exploits/**/*.test.ts'],
    // Gate, golden, and exploit tests are added phase by phase; an empty suite is not a failure.
    passWithNoTests: true,
    testTimeout: 120_000,
  },
});
