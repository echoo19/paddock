import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin, type ProxyOptions } from 'vite';

/**
 * Serves the generated fixture data (per-test-run replays and telemetry, and
 * fixture standings; see scripts/fixture-runs.ts) at /fixture-data/ in dev and
 * copies it into dist/fixture-data/ on build, so fixture mode works from the
 * built app with no server.
 */
function fixtureData(): Plugin {
  const dir = join(import.meta.dirname, 'node_modules', '.paddock-fixtures');
  const missing = () =>
    new Error(
      `Fixture data is missing at ${dir}. Run \`pnpm --filter @paddock/web fixtures:data\` (the dev and build scripts do this first).`,
    );
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((name) => {
      const p = join(d, name);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  return {
    name: 'paddock-fixture-data',
    configureServer(server) {
      server.middlewares.use('/fixture-data', (req, res, next) => {
        const url = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
        const file = join(dir, url);
        if (!file.startsWith(dir + sep) || !existsSync(file) || !statSync(file).isFile()) {
          next();
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(readFileSync(file));
      });
    },
    buildStart() {
      if (!existsSync(dir)) this.error(missing());
    },
    generateBundle() {
      for (const file of walk(dir)) {
        if (!file.endsWith('.json')) continue;
        this.emitFile({
          type: 'asset',
          fileName: `fixture-data/${relative(dir, file).split(sep).join('/')}`,
          source: readFileSync(file),
        });
      }
    },
  };
}

/**
 * Developing against a running Paddock instead of fixtures:
 *
 *   paddock start --allow-origin http://localhost:5173 --data-dir <dir>
 *   PADDOCK_URL=http://127.0.0.1:4700 PADDOCK_DATA_DIR=<dir> pnpm --filter @paddock/web dev
 *
 * The dev page does not come from Paddock, so it has no operator cookie. The
 * proxy forwards /api and /ws to Paddock and adds `Authorization: Bearer
 * <token>`, read from `<dir>/operator-token` (or PADDOCK_OPERATOR_TOKEN). The
 * token stays in this Node process; the browser never sees it.
 */
function devProxy(): { proxy?: Record<string, ProxyOptions>; define?: Record<string, string> } {
  const target = process.env.PADDOCK_URL;
  if (!target) return {};
  let token = process.env.PADDOCK_OPERATOR_TOKEN;
  const dir = process.env.PADDOCK_DATA_DIR;
  if (!token && dir) {
    const file = join(dir, 'operator-token');
    if (existsSync(file)) token = readFileSync(file, 'utf8').trim();
  }
  if (!token) {
    throw new Error(
      'PADDOCK_URL is set but no operator token was found. Set PADDOCK_DATA_DIR to the data directory Paddock uses (it holds operator-token), or PADDOCK_OPERATOR_TOKEN.',
    );
  }
  const headers = { Authorization: `Bearer ${token}` };
  return {
    proxy: {
      '/api': { target, changeOrigin: true, headers },
      '/ws': { target, changeOrigin: true, ws: true, headers },
    },
    define: { 'import.meta.env.VITE_PADDOCK_PROXY': JSON.stringify('1') },
  };
}

const dev = devProxy();

export default defineConfig({
  // Relative asset paths, so dist/ works from whatever path serves it.
  base: './',
  plugins: [react(), fixtureData()],
  ...(dev.define ? { define: dev.define } : {}),
  server: { ...(dev.proxy ? { proxy: dev.proxy } : {}) },
  // Build @paddock/shared from its TypeScript source, so the app needs no prior build step.
  resolve: { conditions: ['@paddock/source', ...defaultClientConditions] },
  build: {
    target: 'es2023',
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
});
