/**
 * Stills of the showcase's design pass views for review (DESIGN.md section 19): the first screen,
 * a team's dashboard, its replay popup open, and the analysis, at the embed's stage sizes. Reads the
 * five-entry bundle `pnpm showcase:fixture` assembles; the page runs offline from disk.
 *
 *   pnpm --filter @gt3/web exec tsx scripts/capture-design.ts [prefix]
 *
 * Output: artifacts/screens/design-pass/<prefix>-<view>-<w>x<h>.png.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { chromium, type Page } from '@playwright/test';
import type { Showcase } from '@gt3/shared';

const repo = join(import.meta.dirname, '..', '..', '..');
const bundle = process.env.GT3_BUNDLE ?? join(repo, '.tmp', 'showcase-fixture-five');
const out = join(repo, 'artifacts', 'screens', 'design-pass');
const prefix = process.argv[2] ?? 'showcase';
const only = process.argv[3] && process.argv[3] !== 'all' ? process.argv[3] : undefined;
const size = process.argv[4];
mkdirSync(out, { recursive: true });
if (!existsSync(join(bundle, 'index.html'))) throw new Error('Run pnpm showcase:fixture first.');

let index: Showcase | undefined;
runInNewContext(readFileSync(join(bundle, 'data', 'index.js'), 'utf8'), {
  __gt3Showcase: { put: (_k: string, v: unknown) => (index = v as Showcase) },
});
const team = index!.teams.find((t) => t.car_id !== null) ?? index!.teams[0]!;
const page0 = pathToFileURL(join(bundle, 'index.html')).href;
const SIZES: [number, number][] = [
  [992, 620],
  [1600, 1000],
  [1280, 800],
  [327, 204],
];

const browser = await chromium.launch();
async function settle(p: Page) {
  await p.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)));
  });
  await p.waitForTimeout(700);
}
async function view(
  w: number,
  h: number,
  hash: string,
  name: string,
  step?: (p: Page) => Promise<void>,
  full = false,
) {
  if (only && only !== name) return;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, offline: true });
  const p = await ctx.newPage();
  await p.goto(page0 + hash);
  await p.getByTestId('showcase').and(p.locator('[data-state="ready"]')).waitFor();
  if (step) await step(p);
  await settle(p);
  await p.screenshot({ path: join(out, `${prefix}-${name}-${w}x${h}.png`), fullPage: full });
  await ctx.close();
  console.log(`${prefix}-${name}-${w}x${h}.png`);
}

for (const [w, h] of SIZES.filter(([w, h]) => !size || size === `${w}x${h}`)) {
  await view(w, h, '#/', 'first');
  await view(w, h, `#/team/${team.session_id}`, 'dashboard');
  await view(w, h, `#/team/${team.session_id}`, 'popup', async (p) => {
    await p.getByTestId('open-replay').click();
    await p.getByTestId('build-player').waitFor();
    await p.waitForTimeout(2500);
  });
  await view(w, h, '#/analysis', 'analysis');
  // The whole page, for review: the dashboard before and after the reveal, the analysis.
  await view(w, h, `#/team/${team.session_id}`, 'dashboard-full', undefined, true);
  await view(
    w,
    h,
    `#/team/${team.session_id}`,
    'dashboard-revealed-full',
    async (p) => {
      await p.getByTestId('guess-open').click();
      await p.getByTestId('reveal-team').click();
    },
    true,
  );
  await view(w, h, '#/analysis', 'analysis-full', undefined, true);
  // The analysis with every team revealed: the teams table in each of its views, and the report.
  for (const v of ['time', 'votes', 'reasons', 'use', 'teamwork', 'monitors'] as const)
    await view(w, h, '#/', `analysis-table-${v}`, async (p) => {
      await p.getByTestId('reveal-all').click();
      await p.getByTestId('open-analysis').click();
      await p.getByTestId(`table-view-${v}`).click();
      await p.getByTestId('team-table').scrollIntoViewIfNeeded();
      await p.evaluate(() =>
        document.querySelector('[data-testid="team-table"]')!.scrollIntoView({ block: 'start' }),
      );
    });
  await view(w, h, '#/', 'analysis-report', async (p) => {
    await p.getByTestId('reveal-all').click();
    await p.getByTestId('open-analysis').click();
    await p.evaluate(() =>
      document.querySelector('[data-testid="report-grid"]')!.scrollIntoView({ block: 'start' }),
    );
  });
  // The replay late in the build, paused, so the radio, its tags and the handbook have filled.
  await view(w, h, `#/team/${team.session_id}`, 'popup-handbook', async (p) => {
    await p.getByTestId('open-replay').click();
    await p.getByTestId('build-player').waitFor();
    await p.getByTestId('player-toggle').click();
    await p.getByTestId('player-scrubber').focus();
    await p.keyboard.press('End');
    for (let i = 0; i < 2; i++) await p.keyboard.press('PageDown');
  });
  // The same moment after the reveal: the private messages join the radio.
  await view(w, h, `#/team/${team.session_id}`, 'popup-revealed', async (p) => {
    await p.getByTestId('guess-open').click();
    await p.getByTestId('reveal-team').click();
    await p.keyboard.press('Escape');
    await p.getByTestId('open-replay').click();
    await p.getByTestId('build-player').waitFor();
    await p.getByTestId('player-toggle').click();
    await p.getByTestId('player-scrubber').focus();
    await p.keyboard.press('End');
    for (let i = 0; i < 2; i++) await p.keyboard.press('PageDown');
  });
}
await browser.close();
