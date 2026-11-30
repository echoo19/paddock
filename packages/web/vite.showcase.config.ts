import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';

/**
 * The showcase bundle (`pnpm --filter @gt3/web build:showcase`): a static
 * page in dist-showcase/ that `gt3 export-showcase` copies next to a
 * data/ folder (docs/API.md, "Showcase bundle"). The driver lab's page is
 * the same kind of page from lab/index.html into lab/dist/ (vite.lab.config.ts),
 * for `gt3 lab export`.
 *
 * It must open straight from disk. A page on `file://` cannot load ES modules
 * or anything marked `crossorigin` (both are CORS requests from an opaque
 * origin), so the app is one classic script and the HTML carries neither.
 * Every URL is relative, fonts are bundled, and nothing is fetched.
 */

const pkg = import.meta.dirname;

/** Classic scripts and no crossorigin: what a page opened from disk can load. */
function classicScripts(): Plugin {
  return {
    name: 'gt3-showcase-classic-scripts',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html
          .replace(/<script type="module" crossorigin src=/g, '<script defer src=')
          .replace(/<script type="module" src=/g, '<script defer src=')
          .replace(/ crossorigin(="[^"]*")?/g, '');
      },
    },
  };
}

/** In dev, serve the fixture bundle's data/ beside the page. */
function devData(fixtureData: string): Plugin {
  return {
    name: 'gt3-showcase-dev-data',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/data', (req, res, next) => {
        const url = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
        const file = join(fixtureData, url);
        if (!file.startsWith(fixtureData + sep) || !existsSync(file) || !statSync(file).isFile()) {
          next();
          return;
        }
        res.setHeader('Content-Type', 'text/javascript');
        res.end(readFileSync(file));
      });
    },
  };
}

/** A static page of the package: the showcase's or the driver lab's. */
export function staticPage(page: 'showcase' | 'lab') {
  return defineConfig({
    root: join(pkg, page),
    base: './',
    publicDir: false,
    plugins: [
      react(),
      classicScripts(),
      devData(join(pkg, 'fixtures', page === 'lab' ? 'lab-1' : 'showcase', 'data')),
    ],
    resolve: { conditions: ['@gt3/source', ...defaultClientConditions] },
    build: {
      // The lab page builds inside its own root: a `dist/` folder that git, prettier and eslint
      // already leave alone, and that the server (which serves packages/web/dist) never sees.
      outDir: page === 'lab' ? join(pkg, 'lab', 'dist') : join(pkg, 'dist-showcase'),
      emptyOutDir: true,
      target: 'es2023',
      sourcemap: false,
      // Fonts and images stay files beside the page, not data: URLs.
      assetsInlineLimit: 0,
      modulePreload: false,
      cssCodeSplit: false,
      chunkSizeWarningLimit: 2500,
      rollupOptions: {
        output: {
          format: 'iife',
          inlineDynamicImports: true,
          entryFileNames: `assets/${page}-[hash].js`,
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  });
}

export default staticPage('showcase');
