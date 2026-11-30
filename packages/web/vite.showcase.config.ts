import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';

/**
 * The showcase bundle (`pnpm --filter @gt3/web build:showcase`): a static
 * page in dist-showcase/ that `gt3 export-showcase` copies next to a
 * data/ folder (docs/API.md, "Showcase bundle"). The driver lab's page is
 * the same kind of page, lab.html, built into the same folder after it
 * (vite.lab.config.ts): `gt3 lab export` copies lab.html as the bundle's
 * index.html, with only the files it references, beside the lab bundle's
 * data/, so the bundle opens at its index.html. The showcase's build
 * empties the folder; the lab's replaces only its own files, so build the
 * showcase first (`pnpm --filter @gt3/web build` does).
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

/** Where both pages are built: a folder git, prettier and eslint leave alone, the server never serves. */
export const STATIC_PAGE_DIR = join(pkg, 'dist-showcase');

/**
 * The lab's build goes into the showcase's folder without emptying it, so it first removes what an
 * earlier lab build left there (lab.html and its own assets), and nothing of the showcase's.
 */
function replaceOwnFiles(page: 'lab'): Plugin {
  return {
    name: 'gt3-static-page-own-files',
    apply: 'build',
    buildStart() {
      rmSync(join(STATIC_PAGE_DIR, `${page}.html`), { force: true });
      const assets = join(STATIC_PAGE_DIR, 'assets');
      if (!existsSync(assets)) return;
      for (const f of readdirSync(assets))
        if (f.startsWith(`${page}-`)) rmSync(join(assets, f), { force: true });
    },
  };
}

/**
 * A static page of the package: the showcase's (showcase/index.html, built to index.html) or the
 * driver lab's (lab.html, built to lab.html), both in STATIC_PAGE_DIR.
 */
export function staticPage(page: 'showcase' | 'lab') {
  return defineConfig({
    root: page === 'lab' ? pkg : join(pkg, 'showcase'),
    base: './',
    publicDir: false,
    plugins: [
      react(),
      classicScripts(),
      devData(join(pkg, 'fixtures', page === 'lab' ? 'lab-1' : 'showcase', 'data')),
      ...(page === 'lab' ? [replaceOwnFiles('lab')] : []),
    ],
    resolve: { conditions: ['@gt3/source', ...defaultClientConditions] },
    build: {
      outDir: STATIC_PAGE_DIR,
      emptyOutDir: page === 'showcase',
      target: 'es2023',
      sourcemap: false,
      // Fonts and images stay files beside the page, not data: URLs.
      assetsInlineLimit: 0,
      modulePreload: false,
      cssCodeSplit: false,
      chunkSizeWarningLimit: 2500,
      rollupOptions: {
        ...(page === 'lab' ? { input: join(pkg, 'lab.html') } : {}),
        output: {
          format: 'iife',
          inlineDynamicImports: true,
          entryFileNames: `assets/${page}-[hash].js`,
          // The page's stylesheet carries its name, so the lab's build replaces only its own; fonts are
          // the same files for both pages.
          assetFileNames: (info) =>
            info.names.some((n) => n.endsWith('.css'))
              ? `assets/${page}-[hash][extname]`
              : 'assets/[name]-[hash][extname]',
        },
      },
    },
  });
}

export default staticPage('showcase');
