import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    ignores: [
      '**/node_modules/',
      '**/dist/',
      '**/coverage/',
      '.toolchain/',
      '.worktrees/',
      '.tmp/',
      'target/',
      'crates/',
      'tests/sim-gates/',
      'artifacts/',
      // Generated showcase data: one __gt3Showcase.put(...) call per file.
      'packages/web/fixtures/showcase/data/',
      'packages/web/fixtures/showcase-3/data/',
      'packages/web/fixtures/showcase-3-protocol1/data/',
      'packages/web/fixtures/lab-1/data/',
      'packages/web/dist-showcase/',
      'playwright-report/',
      'test-results/',
      '**/playwright-report/',
      '**/test-results/',
      'packages/shared/src/generated/',
      'packages/shared/test/generated/',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: ['**/*.{js,cjs,mjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    // Stand-in for wasm-bindgen's CommonJS output.
    files: ['**/*.cjs', 'packages/shared/test/fixtures/fake-sim-pkg/**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } },
  },
  {
    // Tests poke at malformed values on purpose.
    files: ['**/test/**/*.ts', 'tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
    },
  },
  {
    files: ['packages/web/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
    languageOptions: { globals: { ...globals.browser } },
  },
);
