import { defineConfig } from 'vitest/config';

// Tests that need the machine to themselves: race speed, and exploit attacks timed against the
// clock. Run after the parallel suites: `pnpm --filter @gt3/tests run test:speed`.
const conditions = ['@gt3/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['gates/**/*.serial.ts', 'exploits/**/*.serial.ts'],
    passWithNoTests: false,
    // Measured speeds are printed whether the test passes or not.
    fileParallelism: false,
    silent: false,
    testTimeout: 1_800_000,
  },
});
