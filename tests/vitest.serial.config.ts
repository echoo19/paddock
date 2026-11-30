import { defineConfig } from 'vitest/config';

// Tests that must have the machine to themselves: the race speed gate
// (gates/phase4/gate-4-speed.serial.ts), and the exploit findings that time an attack against the
// clock (exploits/team-readings.serial.ts, exploits/team-noise-rule.serial.ts: the attack must yield
// to the event loop at least once a second, which under the parallel suites' load measures the
// machine). Run after the parallel gate suites have finished:
//
//   pnpm --filter @gt3/tests run test:speed
const conditions = ['@gt3/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['gates/**/*.serial.ts', 'exploits/**/*.serial.ts'],
    passWithNoTests: false,
    // One file at a time, and the measured speeds are printed whether the test passes or not.
    fileParallelism: false,
    silent: false,
    testTimeout: 1_800_000,
  },
});
