import { defineConfig } from 'vitest/config';

// Resolve @gt3/shared to its TypeScript source so tests run without a build.
const conditions = ['@gt3/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['test/**/*.test.ts'],
    // Standings run real time trials on every protocol track; under a parallel
    // ./check.sh these take longer than vitest's 5 s default.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
