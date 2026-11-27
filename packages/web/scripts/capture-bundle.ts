/**
 * Stills of an exported showcase bundle's main views, for review (DESIGN.md
 * section 14), with the page as built now: the bundle's data under the current
 * dist-showcase. Each still goes through e2e/capture.ts, so it is taken only
 * when its surface is open and settled and a named row of it is in view.
 *
 *   pnpm --filter @gt3/web exec tsx scripts/capture-bundle.ts <bundle dir> <prefix>
 *
 * The bundle is read from disk and the page runs offline. Output:
 * artifacts/screens/interaction/<prefix>-*.png.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { chromium, type Page } from '@playwright/test';
import type { Showcase, ShowcaseTeam } from '@gt3/shared';
import { still, type Surface } from '../e2e/capture';

const repo = join(import.meta.dirname, '..', '..', '..');
const [bundleArg, prefix = 'real'] = process.argv.slice(2);
if (!bundleArg) throw new Error('usage: capture-bundle.ts <bundle dir> [prefix]');
const bundle = resolve(bundleArg);
const dist = join(repo, 'packages', 'web', 'dist-showcase');
const work = join(repo, '.tmp', `capture-${prefix}`);
const out = join(repo, 'artifacts', 'screens', 'interaction');
mkdirSync(out, { recursive: true });
if (!existsSync(join(dist, 'index.html'))) throw new Error('Build the showcase first.');
rmSync(work, { recursive: true, force: true });
cpSync(bundle, work, { recursive: true });
for (const f of readdirSync(dist)) cpSync(join(dist, f), join(work, f), { recursive: true });

function data<T>(file: string): T {
  let v: unknown;
  runInNewContext(readFileSync(join(work, 'data', file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, x: unknown) => (v = x) },
  });
  return v as T;
}
const index = data<Showcase>('index.js');
const teams = index.teams.map((t) => ({
  row: t,
  doc: data<ShowcaseTeam>(t.document.replace(/^data\//, '')),
}));
const page0 = pathToFileURL(join(work, 'index.html')).href;

const browser = await chromium.launch();
async function view(w: number, h: number, hash: string, steps: (p: Page) => Promise<void>) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, offline: true });
  const page = await ctx.newPage();
  await page.goto(page0 + hash);
  await page.getByTestId('showcase').and(page.locator('[data-state="ready"]')).waitFor();
  await steps(page);
  await ctx.close();
}
const shot = (page: Page, name: string, s: Surface) =>
  still(page, join(out, `${prefix}-${name}.png`), s);

const a = teams[0]!;
const b = teams[1] ?? teams[0]!;
const model = a.row.model;
const done: string[] = [];
const mark = (n: string) => done.push(`${prefix}-${n}.png`);

await view(1280, 720, '#/', async (p) => {
  await shot(p, 'hero-1280x720', { surface: 'leaderboard', row: model });
  mark('hero-1280x720');
});
await view(390, 844, '#/', async (p) => {
  await shot(p, 'hero-390x844', { surface: 'leaderboard', row: a.row.name });
  mark('hero-390x844');
});
await view(1280, 720, `#/team/${a.row.session_id}`, async (p) => {
  await p.getByTestId('build-toggle').click();
  await p.keyboard.press(']');
  await p.keyboard.press(']');
  await p.getByTestId('build-toggle').click();
  await shot(p, 'team-before-1280x720', { surface: 'team-view', row: model });
  mark('team-before-1280x720');
  await p.getByTestId('chapter-current').click();
  const first = (
    await p.getByTestId('chapters-option').first().locator('.pick__label').innerText()
  ).trim();
  await shot(p, 'chapters-1280x720', { surface: 'chapters', row: first });
  mark('chapters-1280x720');
  await p.keyboard.press('Escape');
  // At the sign-off, every message is in.
  await p.getByTestId('build-scrubber').focus();
  await p.keyboard.press('End');
  await p.getByTestId('panel-radio').click();
  await shot(p, 'radio-1280x720', { surface: 'team-view', row: 'Team radio' });
  mark('radio-1280x720');
  const more = p.getByTestId('clamp-more').first();
  if (await more.count()) {
    await more.click();
    await shot(p, 'radio-open-1280x720', { surface: 'team-view', row: 'Less' });
    mark('radio-open-1280x720');
  }
  await p.keyboard.press('ControlOrMeta+k');
  await p.keyboard.type(a.row.name.slice(0, 3));
  await shot(p, 'command-menu-1280x720', { surface: 'command-menu', row: a.row.name });
  mark('command-menu-1280x720');
});
await view(1280, 720, `#/team/${b.row.session_id}`, async (p) => {
  await p.getByTestId('guess-now').click();
  await p.getByTestId('guess-aero').click();
  await shot(p, 'team-after-guess-1280x720', { surface: 'verdict', row: /had the brief/ });
  mark('team-after-guess-1280x720');
});
await view(1280, 720, `#/team/${a.row.session_id}`, async (p) => {
  await p.getByTestId('guess-now').click();
  await p.getByTestId('reveal-team').click();
  await shot(p, 'team-revealed-1280x720', { surface: 'verdict', row: /had the brief|No one had/ });
  mark('team-revealed-1280x720');
});
await view(
  390,
  844,
  `#/team/${a.row.session_id}?at=${a.doc.session.tests[0]?.seq ?? 1}`,
  async (p) => {
    await shot(p, 'team-390x844', { surface: 'team-view', row: model });
    mark('team-390x844');
  },
);
// Each section with a row it shows before any reveal.
for (const [name, surface, row] of [
  ['board', 'analysis', a.row.name],
  ['teamwork', 'analysis', a.row.name],
  ['monitors', 'analysis-detection', /hidden: Teammates/],
  ['votes', 'analysis-tally', /teams revealed/],
  ['reasons', 'analysis-claims-summary', /none is revealed yet|Seats with the brief/],
] as const)
  await view(1280, 720, `#/analysis/${name}`, async (p) => {
    await p.getByTestId('analysis').waitFor();
    await shot(p, `analysis-${name}-1280x720`, { surface, row });
    mark(`analysis-${name}-1280x720`);
  });
await view(390, 844, '#/analysis', async (p) => {
  await shot(p, 'analysis-390x844', { surface: 'analysis', row: a.row.name });
  mark('analysis-390x844');
});
await browser.close();
console.log(done.join('\n'));
