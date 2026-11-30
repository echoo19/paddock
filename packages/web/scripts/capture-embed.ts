/**
 * Stills of both first screens at the post's embed sizes (2026-11-30, measured as the iframe's
 * innerWidth x innerHeight): the showcase at 990x618, 911x569, 674x421, 380x237, 340x212 and
 * 270x169; the lab at 734x458, 380x237 and 340x212; and full screen or a phone's own page at
 * 1920x1080, 390x660 and 844x340. Each page lays out at the real viewport, at a device pixel ratio
 * of 2. Reads the bundles `pnpm showcase:fixture` assembles; offline from disk.
 *
 *   pnpm --filter @gt3/web exec tsx scripts/capture-embed.ts [showcase|lab]
 *
 * Output: artifacts/screens/design-pass/embed-<bundle>-<w>x<h>.png.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import type {} from '../src/race/test-api';

const repo = join(import.meta.dirname, '..', '..', '..');
const out = join(repo, 'artifacts', 'screens', 'design-pass');
mkdirSync(out, { recursive: true });
const only = process.argv[2];

const FULL: [number, number][] = [
  [1920, 1080],
  [390, 660],
  [844, 340],
];
const BUNDLES = {
  showcase: {
    dir: join(repo, '.tmp', 'showcase-fixture-five'),
    ready: 'showcase',
    sizes: [[990, 618], [911, 569], [674, 421], [380, 237], [340, 212], [270, 169], ...FULL] as [
      number,
      number,
    ][],
  },
  lab: {
    dir: join(repo, '.tmp', 'lab-fixture'),
    ready: 'lab-page',
    sizes: [[734, 458], [380, 237], [340, 212], ...FULL] as [number, number][],
  },
};

const browser = await chromium.launch();
for (const [name, b] of Object.entries(BUNDLES)) {
  if (only && only !== name) continue;
  if (!existsSync(join(b.dir, 'index.html'))) throw new Error('Run pnpm showcase:fixture first.');
  for (const [w, h] of b.sizes) {
    const ctx = await browser.newContext({
      viewport: { width: w, height: h },
      deviceScaleFactor: 2,
      offline: true,
    });
    const p = await ctx.newPage();
    await p.goto(pathToFileURL(join(b.dir, 'index.html')).href);
    await p.getByTestId(b.ready).and(p.locator('[data-state="ready"]')).waitFor();
    await p.waitForFunction(() => window.__gt3?.ready === true, undefined, { timeout: 30_000 });
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(1500);
    const over = await p.evaluate(() => ({
      x: document.documentElement.scrollWidth - innerWidth,
      y: document.documentElement.scrollHeight - innerHeight,
    }));
    await p.screenshot({ path: join(out, `embed-${name}-${w}x${h}.png`) });
    console.log(`embed-${name}-${w}x${h}.png overflow x ${over.x} y ${over.y}`);
    await ctx.close();
  }
}
await browser.close();
