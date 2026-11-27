import { defineConfig } from 'vitest/config';

// Resolve @paddock/shared to its TypeScript source so gate tests run without a build.
const conditions = ['@paddock/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    // The speed test (gates/**/*.serial.ts) is not matched here on purpose: it runs alone,
    // through vitest.serial.config.ts.
    include: ['gates/**/*.test.ts', 'golden/**/*.test.ts', 'exploits/**/*.test.ts'],
    // The second reporter lists the gate items that are marked as expected to fail.
    reporters: ['default', './gates/support/known-failing-reporter.ts'],
    // Gate tests exist from Phase 0 on, so an empty run means the include globs broke.
    passWithNoTests: false,
    testTimeout: 120_000,
  },
});
