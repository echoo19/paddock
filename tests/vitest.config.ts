import { defineConfig } from 'vitest/config';

// Resolve @gt3/shared to its TypeScript source so gate tests run without a build.
const conditions = ['@gt3/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    // *.serial.ts files run alone, through vitest.serial.config.ts.
    include: ['gates/**/*.test.ts', 'golden/**/*.test.ts', 'exploits/**/*.test.ts'],
    reporters: ['default', './gates/support/known-failing-reporter.ts'],
    // An empty run means the include globs broke.
    passWithNoTests: false,
    testTimeout: 120_000,
  },
});
