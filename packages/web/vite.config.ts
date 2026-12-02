import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';
import { devProxy } from './dev-proxy';

// Serves the generated fixture data at /fixture-data/ in dev and copies it into dist/ on build,
// so fixture mode works with no server.
function fixtureData(): Plugin {
  const dir = join(import.meta.dirname, 'node_modules', '.gt3-fixtures');
  const missing = () =>
    new Error(
      `Fixture data is missing at ${dir}. Run \`pnpm --filter @gt3/web fixtures:data\` (the dev and build scripts do this first).`,
    );
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((name) => {
      const p = join(d, name);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  return {
    name: 'gt3-fixture-data',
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

// The showcase fixture bundle's data files, at showcase/data/ in dev and in dist/.
function showcaseData(): Plugin {
  const dir = join(import.meta.dirname, 'fixtures', 'showcase', 'data');
  return {
    name: 'gt3-showcase-data',
    configureServer(server) {
      server.middlewares.use('/showcase/data', (req, res, next) => {
        const url = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
        const file = join(dir, url);
        if (!file.startsWith(dir + sep) || !existsSync(file) || !statSync(file).isFile()) {
          next();
          return;
        }
        res.setHeader('Content-Type', 'text/javascript');
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.js')) continue;
        this.emitFile({
          type: 'asset',
          fileName: `showcase/data/${name}`,
          source: readFileSync(join(dir, name)),
        });
      }
    },
  };
}

const dev = devProxy(process.env);
if (dev.warning) console.warn(`\n  ${dev.warning}\n`);

export default defineConfig({
  base: './',
  plugins: [react(), fixtureData(), showcaseData()],
  ...(dev.define ? { define: dev.define } : {}),
  server: { ...(dev.server ?? {}), ...(dev.proxy ? { proxy: dev.proxy } : {}) },
  // Build @gt3/shared from its TypeScript source, so the app needs no prior build step.
  resolve: { conditions: ['@gt3/source', ...defaultClientConditions] },
  build: {
    target: 'es2023',
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
});
