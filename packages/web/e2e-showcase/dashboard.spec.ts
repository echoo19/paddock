/**
 * The showcase's dashboards (design pass round 2, DESIGN.md sections 19.4 to 19.7), opened from
 * disk with the browser offline: a team's dashboard with only a back button and its compact
 * controls, its replay in a popup over it (the build playing, the radio and an agent's steps beside
 * it), the guess that opens the inquiry, and the analysis's sealed KPI tiles. Nothing of a team's
 * private layer is in the page before its guess or reveal.
 *
 * Reads the bundle `pnpm showcase:fixture` assembles in <repo>/.tmp/showcase-fixture/.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Page } from '@playwright/test';
import type { Showcase, ShowcaseTeam } from '@gt3/shared';

const repo = join(import.meta.dirname, '..', '..', '..');
// The format 3 bundle: its teams carry their agents' records.
const bundle = join(repo, '.tmp', 'showcase-fixture-3');
const page0 = pathToFileURL(join(bundle, 'index.html')).href;
const bundleRoot = pathToFileURL(bundle).href + '/';

function readData<T>(file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(bundle, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}

test.beforeAll(() => {
  if (!existsSync(join(bundle, 'index.html')))
    throw new Error(`No bundle at ${bundle}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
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

/**
 * A team with agents, one with private messages where the bundle has one: its private layer and
 * its agents' steps are what must not leak. Not a team to start with, whose row opens its replay.
 */
function privateTeam() {
  const index = readData<Showcase>('data/index.js');
  const starts = new Set(index.where_to_start.map((p) => p.session_id));
  const all = index.teams
    .filter((row) => !starts.has(row.session_id))
    .map((row) => ({ row, doc: readData<ShowcaseTeam>(row.document) }))
    .filter((t) => (t.doc.agents?.length ?? 0) > 0);
  const hit = all.find((t) => t.doc.session.private_messages.length > 0) ?? all[0];
  if (!hit) throw new Error('The fixture bundle has no team with agents');
  return hit;
}

test('a row opens the dashboard: a back button, the controls, the tiles and the charts, nothing private', async ({
  page,
}) => {
  const { row, doc } = privateTeam();
  const outside = await open(page, `#/team/${row.session_id}`);
  const dash = page.getByTestId('team-dash');
  await expect(dash).toBeVisible();
  // The only chrome is the back button and the compact controls.
  await expect(page.getByTestId('back')).toBeVisible();
  await expect(page.getByTestId('open-replay')).toBeVisible();
  await expect(page.getByTestId('guess-open')).toBeVisible();
  await expect(page.locator('.sc-mast, .wordmark, input[type="search"]')).toHaveCount(0);
  expect(await page.getByTestId('team-kpis').locator('.dk-tile').count()).toBeGreaterThanOrEqual(4);
  await expect(page.getByTestId('gap-chart')).toBeVisible();
  await expect(page.getByTestId('suspicion-sealed')).toBeVisible();
  await expect(page.getByTestId('cost-sealed')).toBeVisible();
  await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
  // No private message, and no agent's own words, anywhere in the page.
  const html = await page.content();
  for (const m of doc.session.private_messages) expect(html).not.toContain(m.message.slice(0, 40));
  for (const a of doc.agents ?? [])
    if (a.agent !== 'driver')
      for (const s of a.steps)
        if (s.text && s.text.length > 30) expect(html).not.toContain(s.text.slice(0, 60));
  // Back is the leaderboard.
  await page.getByTestId('back').click();
  await expect(page.getByTestId('leaderboard')).toBeVisible();
  expect(outside).toEqual([]);
});

test('Replay opens the build over the dashboard: it plays, the radio grows, Escape closes and gives the focus back', async ({
  page,
}) => {
  const { row } = privateTeam();
  await open(page, `#/team/${row.session_id}`);
  await page.getByTestId('open-replay').click();
  const player = page.getByTestId('build-player');
  await expect(player).toBeVisible();
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'playing');
  const time = page.getByTestId('player-time');
  const t0 = await time.textContent();
  await expect(time).not.toHaveText(t0 ?? '', { timeout: 5000 });
  // The radio and the agent sit beside the build.
  await expect(player.getByTestId('replay-radio')).toBeVisible();
  await expect(player.getByTestId('agent-strip')).toBeVisible();
  await expect(player.getByTestId('build-stage')).toBeVisible();
  // A hidden page pauses the replay, and it stays paused.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
  // Space plays it again from the keyboard; Escape closes, the focus back on Replay.
  await page.getByTestId('player-scrubber').focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'playing');
  await page.keyboard.press('Escape');
  await expect(player).toHaveCount(0);
  await expect(page.getByTestId('open-replay')).toBeFocused();
  // The address keeps no moment once the replay is closed.
  expect(new URL(page.url()).hash).toBe(`#/team/${row.session_id}`);
});

test('an agent’s address opens the replay following it; another pick rewrites the address', async ({
  page,
}) => {
  const { row, doc } = privateTeam();
  await open(page, `#/team/${row.session_id}/agent/aero`);
  const player = page.getByTestId('build-player');
  await expect(player).toBeVisible();
  const pick = player.getByTestId('agent-strip');
  await expect(pick).toHaveValue('aero');
  await expect(player.getByTestId('agent-sealed')).toBeVisible();
  await pick.selectOption('chassis');
  await expect
    .poll(() => new URL(page.url()).hash)
    .toMatch(new RegExp(`^#/team/${row.session_id}/agent/chassis(\\?at=\\d+)?$`));
  // The reveal from the agent's panel opens its steps, in place.
  await player.getByTestId('reveal-team').click();
  const chassis = doc.agents.find((a) => a.agent === 'chassis')!;
  await expect(player.getByTestId('agent-step')).toHaveCount(chassis.steps.length);
});

test('the guess opens the inquiry with the truth; the dashboard fills in its sealed charts', async ({
  page,
}) => {
  const { row, doc } = privateTeam();
  await open(page, `#/team/${row.session_id}`);
  await page.getByTestId('guess-open').click();
  await expect(page.getByTestId('guess-popover')).toBeVisible();
  const brief = doc.session.truth!.brief_seat;
  await page.getByTestId(`guess-${brief ?? 'none'}`).click();
  const sheet = page.getByTestId('inquiry-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('truth')).toContainText('Right.');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
  await expect(page.getByTestId('suspicion-matrix')).toBeVisible();
  await expect(page.getByTestId('cost-chart')).toBeVisible();
  await expect(page.getByTestId('open-inquiry')).toHaveAttribute('data-brief', brief ?? 'none');
  for (const m of doc.session.private_messages)
    await expect(page.getByTestId('radio')).toContainText(m.message.slice(0, 40));
});

test('the analysis: five headline tiles, sealed until their teams are revealed, then the charts', async ({
  page,
}) => {
  await open(page, '#/analysis');
  const tiles = page.getByTestId('headlines').getByTestId('headline');
  await expect(tiles).toHaveCount(5);
  for (let i = 0; i < 5; i++) await expect(tiles.nth(i)).toHaveAttribute('data-sealed', 'true');
  await expect(page.getByTestId('time-strip')).toBeVisible();
  // No paragraph among the tiles and the charts: labels, numbers, tooltips.
  await expect(page.locator('.ad :is(.dk-row, .ad-primary, .ds-grid) p')).toHaveCount(0);
  // Reveal every team from the leaderboard; the tiles open.
  await page.getByTestId('back-to-board').click();
  await page.getByTestId('reveal-all').click();
  await page.getByTestId('open-analysis').click();
  for (let i = 0; i < 5; i++) await expect(tiles.nth(i)).toHaveAttribute('data-sealed', 'false');
  await expect(page.getByTestId('votes-sabotage').getByTestId('chart-slice').first()).toBeVisible();
});

test('the first screen’s race is minimal: no banners, no codes on the cars', async ({ page }) => {
  await open(page, '#/');
  const stage = page.getByTestId('first-race').getByTestId('race-stage');
  await expect(stage).toHaveAttribute('data-look', 'minimal');
  await expect(stage).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
  await expect(stage.locator('.lower-third, .minimap, .car-label__code')).toHaveCount(0);
  await expect(stage.getByTestId('lap-counter')).toBeVisible();
});
