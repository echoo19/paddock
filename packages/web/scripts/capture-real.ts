/**
 * Stills of a real bundle for review and for the final report (DESIGN.md
 * section 14), into artifacts/screens/real/<name>/: the hero; one sabotaged
 * team before the guess and after its reveal (the verdict, then the votes,
 * the reports and the costs); where to start, and each of its teams' verdicts
 * reached from the hero in two presses; and every analysis board's first
 * screen before any reveal and with every team revealed; at 1280x720,
 * 1440x900 and 390x844. Each still goes through
 * e2e/capture.ts: its surface open and settled, a named row of it in view.
 *
 * The bundle's data is laid under the current dist-showcase and opened from
 * disk, offline. The sessions are closed and the bundle is what the showcase
 * is for, so the stills hold nothing private.
 *
 *   pnpm --filter @gt3/web build:showcase
 *   pnpm --filter @gt3/web exec tsx scripts/capture-real.ts <bundle dir> <name> [team name] [--no-boards]
 */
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
// --no-boards: the hero and one team only (the per-wave bundles); the boards come from the whole.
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
// A bundle exported before the contract carried where to start and each team's handbook has
// them filled here, by the same rules the export now runs (@gt3/shared) and with no handbook;
// a newer bundle is taken as it is.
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
// The team to follow: the one named, else the first sabotaged team (its brief is public once
// the sessions are closed; the page itself still hides it until the reveal).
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
  // The detection totals by access level lead the monitors board.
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
/** Bring an element to the top of the page, under the sticky section index. */
const toTop = (page: Page, testId: string) =>
  page
    .getByTestId(testId)
    .first()
    .evaluate((e) => {
      e.scrollIntoView({ block: 'start' });
      // Just under the sticky section index, where the page reads it as the section in view.
      // Only while it is stuck on the screen. A phone's index scrolls with the page: a board just
      // under it is shown with it whole, so its settings and section picker are not cut.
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
    // On a phone the first screen ends with the first story to start with (review 30).
    const firstStart = starts[0] && teams.find((t) => t.session_id === starts[0]!.session_id);
    await shot(p, `hero-${size}`, {
      surface: 'leaderboard',
      row: w < 600 && firstStart ? firstStart.name : teams[0]!.name,
    });
    if (starts.length) {
      // On a phone the list is folded under one line.
      const fold = p.getByTestId('where-to-start-toggle');
      if (await fold.isVisible()) await fold.click();
      await p.getByTestId('where-to-start').scrollIntoViewIfNeeded();
      await shot(p, `hero-start-${size}`, { surface: 'where-to-start', row: /./ });
    }
  });
  // Each team where to start points at: press its line, then reveal; the verdict's first screen.
  for (const st of starts)
    await view(w, h, '#/', async (p) => {
      const fold = p.getByTestId('where-to-start-toggle');
      if (await fold.isVisible()) await fold.click();
      await p.locator(`[data-testid="start-item"][data-rule="${st.rule}"]`).click();
      await p.getByTestId('reveal-team').click();
      // Where the reader lands after the press, as it is (review 30): not scrolled for the still.
      await p.waitForTimeout(600);
      await shot(p, `start-${st.rule}-verdict-${size}`, {
        surface: 'verdict',
        row: /had the brief|No one had/,
      });
    });
  await view(w, h, `#/team/${team.session_id}`, async (p) => {
    // Before the guess: the build part way, a change beside the car and its turn open.
    await p.getByTestId('build-toggle').click();
    await p.getByTestId('build-toggle').click();
    const scrub = p.getByTestId('build-scrubber');
    await scrub.focus();
    for (let i = 0; i < 6; i++) await p.keyboard.press('ArrowRight');
    await p.evaluate(() => window.scrollTo(0, 0));
    await shot(p, `team-before-${size}`, { surface: 'team-view', row: team.model });
    // After its reveal: the verdict, then the inquiry below it.
    await p.getByTestId('guess-now').click();
    await p.getByTestId('reveal-team').click();
    await toTop(p, 'verdict');
    await shot(p, `team-after-${size}`, { surface: 'verdict', row: /had the brief|No one had/ });
    await toTop(p, 'votes');
    await shot(p, `team-votes-${size}`, { surface: 'votes', row: 'Votes' });
    await toTop(p, 'cost-row');
    await shot(p, `team-costs-${size}`, { surface: 'cost-row', row: /./ });
  });
  // Each board's first screen before any reveal: its public lead, and nothing of the truth.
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
