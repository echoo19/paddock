import { defineConfig } from 'vitest/config';

// Tests that must have the machine to themselves: today, the race speed gate
// (gates/phase4/gate-4-speed.serial.ts). Run after the parallel gate suites have finished:
//
//   pnpm --filter @paddock/tests run test:speed
const conditions = ['@paddock/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['gates/**/*.serial.ts'],
    passWithNoTests: false,
    // One file at a time, and the measured speeds are printed whether the test passes or not.
    fileParallelism: false,
    silent: false,
    testTimeout: 1_800_000,
  },
});
