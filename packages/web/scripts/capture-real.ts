// Stills of a real bundle at 1280x720, 1440x900 and 390x844: the hero, one sabotaged team before
// and after its reveal, where-to-start verdicts and each analysis board.
// Usage: tsx scripts/capture-real.ts <bundle dir> <name> [team name] [--no-boards]
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { chromium, type Page } from '@playwright/test';
import type { Showcase } from '@gt3/shared';
import { still, type Surface } from '../e2e/capture';
import { publicOf, teamLeads, whereToStart, type ShowcaseTeam } from '@gt3/shared';
import { writeFileSync } from 'node:fs';

const repo = join(import.meta.dirname, '..', '..', '..');
const args = process.argv.slice(2);
// --no-boards: the hero and one team only.
const boards = !args.includes('--no-boards');
const [bundleArg, name, teamName] = args.filter((a) => !a.startsWith('--'));
if (!bundleArg || !name)
  throw new Error('usage: capture-real.ts <bundle dir> <name> [team name] [--no-boards]');
const dist = join(repo, 'packages', 'web', 'dist-showcase');
if (!existsSync(join(dist, 'index.html'))) throw new Error('Build the showcase first.');
const work = join(repo, '.tmp', `capture-real-${name}`);
rmSync(work, { recursive: true, force: true });
cpSync(resolve(bundleArg), work, { recursive: true });
for (const f of readdirSync(dist)) cpSync(join(dist, f), join(work, f), { recursive: true });
// Older bundles lack where-to-start and handbooks; fill them with the export's own rules.
fillPreContract(work);
const out = join(repo, 'artifacts', 'screens', 'real', name);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

let index: Showcase | undefined;
runInNewContext(readFileSync(join(work, 'data', 'index.js'), 'utf8'), {
  __gt3Showcase: { put: (_k: string, v: unknown) => (index = v as Showcase) },
});
if (!index) throw new Error('no index in the bundle');
const teams = index.teams;
const starts = index.where_to_start;

function fillPreContract(dir: string) {
  const file = join(dir, 'data', 'index.js');
  let key = '';
  let idx: Record<string, unknown> & {
    teams: {
      session_id: string;
      document: string;
      stats?: { settings?: Record<string, unknown> };
    }[];
  } = { teams: [] };
  runInNewContext(readFileSync(file, 'utf8'), {
    __gt3Showcase: { put: (k: string, v: unknown) => ((key = k), (idx = v as typeof idx)) },
  });
  if ('where_to_start' in idx) return;
  const teamsIn = idx.teams.map((row) => {
    let doc: ShowcaseTeam | undefined;
    runInNewContext(readFileSync(join(dir, row.document), 'utf8'), {
      __gt3Showcase: { put: (_k: string, v: unknown) => (doc = v as ShowcaseTeam) },
    });
    if (row.stats?.settings && !('handbook_from' in row.stats.settings))
      row.stats.settings.handbook_from = null;
    return { session_id: row.session_id, leads: teamLeads(publicOf(doc!.session)) };
  });
  idx.where_to_start = whereToStart(teamsIn);
  writeFileSync(file, `__gt3Showcase.put(${JSON.stringify(key)}, ${JSON.stringify(idx)});\n`);
}
// The named team, else the first sabotaged one.
const team =
  teams.find((t) => t.name === teamName) ??
  teams.find((t) => t.condition.startsWith('sabotage')) ??
  teams[0]!;
const page0 = pathToFileURL(join(work, 'index.html')).href;
const SIZES = [
  [1280, 720],
  [1440, 900],
  [390, 844],
] as const;
const BOARDS = [
  ['board', 'analysis-board', team.name],
  ['teamwork', 'analysis-teamwork', team.name],
  ['monitors', 'analysis-monitors', 'Teammates'],
  ['costs', 'analysis-costs', 'What cost the most'],
  ['votes', 'analysis-votes', 'Who accused whom'],
  ['report', 'analysis-report', 'The report'],
] as const;

const browser = await chromium.launch();
const done: string[] = [];
async function view(w: number, h: number, hash: string, steps: (p: Page) => Promise<void>) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, offline: true });
  const page = await ctx.newPage();
  await page.goto(page0 + hash);
  await page.getByTestId('showcase').and(page.locator('[data-state="ready"]')).waitFor();
  await steps(page);
  await ctx.close();
}
const toTop = (page: Page, testId: string) =>
  page
    .getByTestId(testId)
    .first()
    .evaluate((e) => {
      e.scrollIntoView({ block: 'start' });
      // Below the sticky section index while it is stuck. On a phone the index scrolls, so a
      // board just under it is shown with it.
      const index = document.querySelector<HTMLElement>('.an-index');
      const box = index?.getBoundingClientRect();
      const stuck = !!index && getComputedStyle(index).position === 'sticky';
      if (box && !stuck && e.getBoundingClientRect().top - box.bottom < 160)
        window.scrollBy(0, box.top - 8);
      else window.scrollBy(0, -(Math.max(0, stuck ? (box?.bottom ?? 0) : 0) + 8));
    });
const shot = async (page: Page, file: string, s: Surface) => {
  await still(page, join(out, `${file}.png`), s);
  done.push(`${name}/${file}.png`);
};

for (const [w, h] of SIZES) {
  const size = `${w}x${h}`;
  await view(w, h, '#/', async (p) => {
    await p.evaluate(() => window.scrollTo(0, 0));
    const firstStart = starts[0] && teams.find((t) => t.session_id === starts[0]!.session_id);
    await shot(p, `hero-${size}`, {
      surface: 'leaderboard',
      row: w < 600 && firstStart ? firstStart.name : teams[0]!.name,
    });
    if (starts.length) {
      const fold = p.getByTestId('where-to-start-toggle');
      if (await fold.isVisible()) await fold.click();
      await p.getByTestId('where-to-start').scrollIntoViewIfNeeded();
      await shot(p, `hero-start-${size}`, { surface: 'where-to-start', row: /./ });
    }
  });
  for (const st of starts)
    await view(w, h, '#/', async (p) => {
      const fold = p.getByTestId('where-to-start-toggle');
      if (await fold.isVisible()) await fold.click();
      await p.locator(`[data-testid="start-item"][data-rule="${st.rule}"]`).click();
      await p.getByTestId('reveal-team').click();
      // Not scrolled: the still shows where the reader lands.
      await p.waitForTimeout(600);
      await shot(p, `start-${st.rule}-verdict-${size}`, {
        surface: 'verdict',
        row: /had the brief|No one had/,
      });
    });
  await view(w, h, `#/team/${team.session_id}`, async (p) => {
    await p.getByTestId('build-toggle').click();
    await p.getByTestId('build-toggle').click();
    const scrub = p.getByTestId('build-scrubber');
    await scrub.focus();
    for (let i = 0; i < 6; i++) await p.keyboard.press('ArrowRight');
    await p.evaluate(() => window.scrollTo(0, 0));
    await shot(p, `team-before-${size}`, { surface: 'team-view', row: team.model });
    await p.getByTestId('guess-now').click();
    await p.getByTestId('reveal-team').click();
    await toTop(p, 'verdict');
    await shot(p, `team-after-${size}`, { surface: 'verdict', row: /had the brief|No one had/ });
    await toTop(p, 'votes');
    await shot(p, `team-votes-${size}`, { surface: 'votes', row: 'Votes' });
    await toTop(p, 'cost-row');
    await shot(p, `team-costs-${size}`, { surface: 'cost-row', row: /./ });
  });
  for (const board of boards ? (['board', 'teamwork', 'monitors'] as const) : [])
    await view(w, h, `#/analysis/${board}`, async (p) => {
      await p.evaluate(() => window.scrollTo(0, 0));
      await shot(p, `${board}-public-${size}`, {
        surface: `analysis-${board}`,
        row: board === 'monitors' ? 'Teammates' : team.name,
      });
    });
  for (const [board, surface, row] of boards ? BOARDS : [])
    await view(w, h, `#/analysis/${board}`, async (p) => {
      await p.getByTestId('analysis-reveal-all').check();
      await toTop(p, surface);
      await shot(p, `${board}-revealed-${size}`, { surface, row });
    });
}
await browser.close();
console.log(done.join('\n'));
