/**
 * Stills of an open bundle (SPEC "Open bundles"): the first screen, a sabotaged team's dashboard,
 * its build replay and the analysis, at 990x618 (the post's embed) and 390x844 (a phone), each
 * page as tall as it lays out. Reads the bundle offline from disk; by default the open fixture
 * `pnpm showcase:fixture` assembles, or any bundle folder given (its index must say `open: true`).
 *
 *   pnpm --filter @gt3/web exec tsx scripts/capture-open.ts [bundle-dir] [out-dir]
 *
 * Output: <out-dir>/open-<view>-<w>x<h>.png, by default <repo>/.tmp/screens-open/.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { chromium, type Page } from '@playwright/test';
import type {} from '../src/race/test-api';

const repo = join(import.meta.dirname, '..', '..', '..');
const dir = resolve(process.argv[2] ?? join(repo, '.tmp', 'showcase-fixture-open'));
const out = resolve(process.argv[3] ?? join(repo, '.tmp', 'screens-open'));
const tag = process.argv[4] ?? 'open';
mkdirSync(out, { recursive: true });
if (!existsSync(join(dir, 'index.html'))) throw new Error(`No bundle at ${dir}`);

let index: {
  open?: boolean;
  teams: { session_id: string; brief_seat: string | null; car_id: string | null }[];
} = { teams: [] };
runInNewContext(readFileSync(join(dir, 'data', 'index.js'), 'utf8'), {
  __gt3Showcase: { put: (_k: string, v: unknown) => (index = v as typeof index) },
});
if (index.open !== true) throw new Error(`${dir}/data/index.js does not say open: true`);
const sabotaged =
  index.teams.find((t) => t.brief_seat !== null && t.car_id !== null) ??
  index.teams.find((t) => t.brief_seat !== null);
if (!sabotaged) throw new Error('The bundle has no sabotaged team');
const home = pathToFileURL(join(dir, 'index.html')).href;

async function settle(p: Page) {
  await p.getByTestId('showcase').and(p.locator('[data-state="ready"]')).waitFor();
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(1200);
}

const browser = await chromium.launch();
for (const [w, h] of [
  [990, 618],
  [390, 844],
] as const) {
  const ctx = await browser.newContext({
    viewport: { width: w, height: h },
    deviceScaleFactor: 2,
    offline: true,
  });
  const p = await ctx.newPage();
  const shot = async (view: string, full: boolean) => {
    const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    const file = `${tag}-${view}-${w}x${h}.png`;
    await p.screenshot({ path: join(out, file), fullPage: full });
    console.log(`${file} overflow x ${over}`);
  };

  await p.goto(home);
  await settle(p);
  await p.waitForFunction(() => window.__gt3?.ready === true, undefined, { timeout: 30_000 });
  await shot('first', false);

  await p.goto(`${home}#/team/${encodeURIComponent(sabotaged.session_id)}`);
  await settle(p);
  await p.getByTestId('team-dash').waitFor();
  await shot('dashboard', true);

  await p.getByTestId('open-replay').click();
  await p.getByTestId('build-player').waitFor();
  await p.waitForTimeout(2500);
  await shot('replay', false);
  await p.keyboard.press('Escape');

  await p.goto(`${home}#/analysis`);
  await settle(p);
  await p.getByTestId('analysis').waitFor();
  await shot('analysis', true);
  await ctx.close();
}
await browser.close();
