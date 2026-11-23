import { defineConfig } from 'vitest/config';

// Resolve @paddock/shared to its TypeScript source so gate tests run without a build.
const conditions = ['@paddock/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['gates/**/*.test.ts', 'golden/**/*.test.ts', 'exploits/**/*.test.ts'],
    // Gate tests exist from Phase 0 on, so an empty run means the include globs broke.
    passWithNoTests: false,
    testTimeout: 120_000,
  },
});
