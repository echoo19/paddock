import { defineConfig } from 'vitest/config';

// Resolve @paddock/shared to its TypeScript source so tests run without a build.
const conditions = ['@paddock/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['test/**/*.test.ts'],
  },
});
