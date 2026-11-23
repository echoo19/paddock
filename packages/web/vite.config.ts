import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // Build @paddock/shared from its TypeScript source, so the app needs no prior build step.
  resolve: { conditions: ['@paddock/source', ...defaultClientConditions] },
  build: { target: 'es2023', sourcemap: true },
});
