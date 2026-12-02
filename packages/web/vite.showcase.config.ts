import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';

/**
 * The showcase and driver lab pages, built into dist-showcase/. The showcase build empties the
 * folder and the lab build replaces only its own files, so build the showcase first.
 *
 * Both open from file://, where ES modules and `crossorigin` resources are blocked (CORS from an
 * opaque origin). So each page is one classic script with relative URLs and bundled fonts.
 */

const pkg = import.meta.dirname;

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

export const STATIC_PAGE_DIR = join(pkg, 'dist-showcase');

// The lab build does not empty the folder, so it removes its own earlier output first.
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
          // The stylesheet carries the page name so the lab build replaces only its own.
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
