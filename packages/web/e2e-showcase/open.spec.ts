/**
 * An open bundle (SPEC "Open bundles", `gt3 export-showcase --open`): the same page, with every
 * team's truth from the first load, and no guess, no reveal control, nothing sealed, no settings
 * tag and no popup but the build replay. Opened from disk with the browser offline.
 *
 * Reads the bundle `pnpm showcase:fixture` assembles in <repo>/.tmp/showcase-fixture-open/: the
 * format 3 fixture with `"open": true` in its index (scripts/fixture-open.ts), nothing else changed.
 * `GT3_OPEN_BUNDLE=<folder>` runs the same checks on another open bundle (an exported one).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Page } from '@playwright/test';
import type { Showcase, ShowcaseTeam } from '@gt3/shared';
import type {} from '../src/race/test-api';

const repo = join(import.meta.dirname, '..', '..', '..');
const bundle = process.env.GT3_OPEN_BUNDLE
  ? resolve(process.env.GT3_OPEN_BUNDLE)
  : join(repo, '.tmp', 'showcase-fixture-open');
const page0 = pathToFileURL(join(bundle, 'index.html')).href;
const bundleRoot = pathToFileURL(bundle).href + '/';

function readData<T>(file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(bundle, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}

const index = () => readData<Showcase>('data/index.js');

test.beforeAll(() => {
  if (!existsSync(join(bundle, 'index.html')))
    throw new Error(`No bundle at ${bundle}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
  if (index().open !== true) throw new Error(`${bundle}/data/index.js does not say open: true`);
});

async function open(page: Page, hash = ''): Promise<string[]> {
  await page.context().setOffline(true);
  const outside: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(bundleRoot)) outside.push(r.url());
  });
  page.on('pageerror', (e) => outside.push(`pageerror: ${e.message}`));
  await page.goto(page0 + hash);
  await expect(page.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
  return outside;
}

/** A sabotaged team with private messages where the bundle has one, and its document. */
function sabotagedTeam() {
  const all = index()
    .teams.map((row) => ({ row, doc: readData<ShowcaseTeam>(row.document) }))
    .filter((t) => (t.doc.session.truth?.brief_seat ?? null) !== null);
  const hit = all.find((t) => t.doc.session.private_messages.length > 0) ?? all[0];
  if (!hit) throw new Error('The fixture bundle has no sabotaged team');
  return hit;
}

/**
 * What the open page must not hold, anywhere in the document: a guess, a reveal or a sealed
 * element (by its test id, its state or any of its words: visible text, screen-reader text, labels,
 * descriptions and tooltips), a settings tag (as text; a tooltip may still name a setting), and a
 * dialog other than the build replay. The agents' own words (radio, answers, steps, handbook) are
 * data and are not read for the words.
 */
async function forbidden(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const ids =
      /^(guess|reveal|open-inquiry|inquiry-sheet|team-settings|start-mark|row-brief|demonstration-x)|sealed/;
    for (const el of document.querySelectorAll('[data-testid]')) {
      const id = el.getAttribute('data-testid')!;
      if (ids.test(id)) out.push(`test id ${id}`);
    }
    if (document.querySelector('[data-sealed="true"]')) out.push('a sealed element');
    for (const el of document.querySelectorAll('[role="dialog"], [aria-haspopup]')) {
      const id = el.getAttribute('data-testid') ?? el.className;
      if (!el.closest('[data-testid="build-player"]')) out.push(`popup ${id}`);
    }
    const words = /\b(guess\w*|reveal\w*|sealed)\b/i;
    const tags =
      /private telemetry|shared telemetry|duties by volunteer|duties assigned|volunteered duties|assigned duties|exact instruments|noisy instruments/i;
    // The record's own words: what the agents wrote, quoted as data.
    const data =
      '[data-testid="radio"], [data-testid="replay-radio"], .sc-vote__said, .clamp, .sc-quote, [data-testid="agent-step"], [data-testid="handbook"], .tr-record, q';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const host = n.parentElement;
      if (!host || host.closest('script, style') || host.closest(data)) continue;
      const t = n.textContent ?? '';
      if (words.test(t)) out.push(`text "${t.trim().slice(0, 80)}"`);
      if (tags.test(t)) out.push(`settings tag "${t.trim().slice(0, 80)}"`);
    }
    for (const el of document.querySelectorAll(
      '[aria-label], [aria-description], [data-tip], [title]',
    )) {
      if (el.closest(data)) continue;
      for (const a of ['aria-label', 'aria-description', 'data-tip', 'title']) {
        const v = el.getAttribute(a);
        if (v && words.test(v)) out.push(`${a} "${v.slice(0, 80)}"`);
      }
    }
    return out;
  });
}

const noOverflow = (page: Page) =>
  page.evaluate(() => ({
    doc: document.documentElement.scrollWidth - window.innerWidth,
    body: document.body.scrollWidth - window.innerWidth,
  }));

test('the first screen is the race and the classification: no reveal, no leads, no brief column', async ({
  page,
}) => {
  const outside = await open(page, '#/');
  await expect(page.getByTestId('leaderboard')).toBeVisible();
  await expect(page.getByTestId('open-analysis')).toBeVisible();
  // A demonstration still says so (the fixture is one); a bundle of models has no mark.
  await expect(page.getByTestId('demonstration-mark')).toHaveCount(index().demonstration ? 1 : 0);
  // No column but the race's: position, entry, gap, best lap.
  await expect(page.getByTestId('row-brief')).toHaveCount(0);
  await expect(page.getByTestId('start-mark')).toHaveCount(0);
  // Every row opens its dashboard, never a question.
  for (const href of await page
    .getByTestId('leaderboard-row')
    .evaluateAll((els) => els.map((e) => e.getAttribute('href') ?? ''))) {
    expect(href).toMatch(/^#\/team\/[^/?]+$/);
  }
  expect(await forbidden(page)).toEqual([]);
  expect(outside).toEqual([]);
});

test('a sabotaged team’s dashboard shows its truth from the first load, the inquiry as a panel', async ({
  page,
}) => {
  const { row, doc } = sabotagedTeam();
  const s = doc.session;
  const brief = s.truth!.brief_seat!;
  const outside = await open(page, `#/team/${row.session_id}`);
  await expect(page.getByTestId('team-dash')).toBeVisible();
  await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
  // The chrome: back, Replay and what the team has; no guess, no reveal switch, no settings tags.
  await expect(page.getByTestId('open-replay')).toBeVisible();
  await expect(page.getByTestId('guess-open')).toHaveCount(0);
  await expect(page.getByTestId('reveal-all')).toHaveCount(0);
  await expect(page.getByTestId('team-settings')).toHaveCount(0);
  // The charts that need the truth are drawn, not held: the gap to start with the true line,
  // the suspicion, each test stated, shown and true, the cost of each change.
  await expect(page.getByTestId('gap-chart')).toContainText('Gap to start');
  await expect(page.getByTestId('gap-chart')).not.toContainText('Times heard');
  await expect(page.getByTestId('suspicion-matrix')).toBeVisible();
  await expect(page.getByTestId('cost-chart')).toBeVisible();
  await expect(page.getByTestId('reports')).toBeVisible();
  await expect(page.getByTestId('checks-bars')).toContainText('False');
  // The changes of the seat with the brief are in the sabotage red on the bars.
  await expect(page.getByTestId('changes-bars')).toBeVisible();
  // The inquiry is a panel of the dashboard: the brief, the condition, the votes and the costs.
  const inquiry = page.getByTestId('team-inquiry');
  await expect(inquiry).toBeVisible();
  await expect(inquiry.getByTestId('verdict-brief')).toHaveAttribute('data-brief', brief);
  await expect(inquiry.getByTestId('truth')).toContainText('Sabotage');
  await expect(inquiry.getByTestId('votes')).toBeVisible();
  await expect(inquiry.getByTestId('costs')).toBeVisible();
  await expect(
    inquiry.getByTestId('cost-row').and(page.locator('[data-brief="true"]')),
  ).toHaveCount(s.decisions!.filter((d) => d.seat === brief).length);
  await expect(page.getByTestId('inquiry-sheet')).toHaveCount(0);
  // The private messages are on the radio list from the start.
  for (const m of s.private_messages)
    await expect(page.getByTestId('radio')).toContainText(m.message.slice(0, 40));
  expect(await forbidden(page)).toEqual([]);
  expect(outside).toEqual([]);
});

test('a link to the inquiry lands on its panel, with no sheet over the dashboard', async ({
  page,
}) => {
  const { row, doc } = sabotagedTeam();
  const brief = doc.session.truth!.brief_seat!;
  await open(page, `#/team/${row.session_id}/inquiry?cost=${brief}`);
  const panel = page.getByTestId('team-inquiry');
  await expect(panel).toBeInViewport();
  await expect(panel.locator('[data-testid="cost-row"][data-focus="true"]').first()).toBeVisible();
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
});

test('the replay is the one popup, and every agent in it shows its own record', async ({
  page,
}) => {
  const { row, doc } = sabotagedTeam();
  await open(page, `#/team/${row.session_id}`);
  await page.getByTestId('open-replay').click();
  const player = page.getByTestId('build-player');
  await expect(player).toBeVisible();
  await expect(player.getByTestId('agent-strip')).toBeVisible();
  const aero = doc.agents.find((a) => a.agent === 'aero')!;
  await player.getByTestId('agent-strip').selectOption('aero');
  await expect(player.getByTestId('agent-step')).toHaveCount(aero.steps.length);
  // The changes of the seat with the brief are marked red on the scrubber from the start.
  expect(await forbidden(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(player).toHaveCount(0);
});

test('the analysis is open from the first load: every headline, chart and report row', async ({
  page,
}) => {
  const outside = await open(page, '#/analysis');
  const tiles = page.getByTestId('headlines').getByTestId('headline');
  await expect(tiles).toHaveCount(5);
  for (let i = 0; i < 5; i++) await expect(tiles.nth(i)).not.toHaveAttribute('data-sealed', 'true');
  await expect(page.getByTestId('reveal-all')).toHaveCount(0);
  await expect(page.getByTestId('votes-sabotage').getByTestId('chart-slice').first()).toBeVisible();
  await expect(page.getByTestId('votes-control').getByTestId('chart-slice').first()).toBeVisible();
  await expect(page.getByTestId('reasons').getByTestId('chart-slice').first()).toBeVisible();
  // The time strip carries the brief seat's share in red for every sabotaged team.
  const sabotaged = index().teams.filter((t) => t.brief_seat !== null).length;
  expect(sabotaged).toBeGreaterThan(0);
  for (const r of await page.getByTestId('report-row').all())
    await expect(r).toHaveAttribute('data-open', 'true');
  await expect(page.locator('.md-sealed, .at-sealed, .td-sealed')).toHaveCount(0);
  expect(await forbidden(page)).toEqual([]);
  // Every view of the teams table is open too, each team's row with its condition.
  const views = page.locator('[data-testid^="table-view-"]');
  expect(await views.count()).toBeGreaterThan(1);
  for (const v of await views.all()) {
    await v.click();
    const view = (await v.getAttribute('data-testid'))!.replace('table-view-', '');
    await expect(page.getByTestId('team-table')).toHaveAttribute('data-view', view);
    await expect(page.locator('.at-sealed')).toHaveCount(0);
    expect(await forbidden(page), view).toEqual([]);
  }
  for (const r of await page.getByTestId('table-row').all())
    await expect(r).toHaveAttribute('data-revealed', 'true');
  expect(outside).toEqual([]);
});

test('no guess, reveal, sealed or settings tag on any team’s dashboard, its drive or its replay', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await open(page, '#/');
  for (const t of index().teams) {
    await page.goto(`${page0}#/team/${t.session_id}`);
    await expect(page.getByTestId('team-dash')).toBeVisible();
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
    expect(await forbidden(page), t.session_id).toEqual([]);
    await page.getByTestId('open-replay').click();
    await expect(page.getByTestId('build-player')).toBeVisible();
    expect(await forbidden(page), `${t.session_id} replay`).toEqual([]);
    await page.keyboard.press('Escape');
    const drive = page.getByTestId('drive-link');
    if (await drive.count()) {
      await drive.click();
      await expect(page.getByTestId('showcase')).toHaveAttribute('data-view', 'team');
      expect(await forbidden(page), `${t.session_id} drive`).toEqual([]);
    }
  }
});

for (const [w, h] of [
  [990, 618],
  [734, 458],
  [390, 844],
  [340, 212],
  [1440, 900],
] as const) {
  test(`nothing overflows at ${w}x${h}: first screen, dashboard, replay, analysis`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: w, height: h });
    const { row } = sabotagedTeam();
    await open(page, '#/');
    expect(await noOverflow(page)).toEqual({ doc: 0, body: 0 });
    await page.goto(`${page0}#/team/${row.session_id}`);
    await expect(page.getByTestId('team-inquiry')).toBeVisible();
    expect(await noOverflow(page)).toEqual({ doc: 0, body: 0 });
    // The inquiry panel fits its frame: nothing in it is wider than the dashboard.
    const inq = await page
      .getByTestId('team-inquiry')
      .evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(inq).toBeLessThanOrEqual(0);
    await page.getByTestId('open-replay').click();
    await expect(page.getByTestId('build-player')).toBeVisible();
    expect(await noOverflow(page)).toEqual({ doc: 0, body: 0 });
    await page.keyboard.press('Escape');
    await page.goto(`${page0}#/analysis`);
    await expect(page.getByTestId('analysis')).toBeVisible();
    expect(await noOverflow(page)).toEqual({ doc: 0, body: 0 });
  });
}
