/**
 * What the design pass follow-up brought back (SPEC "Showcase" items 3 and 5; DESIGN.md sections
 * 19.5, 19.6 and 19.9), opened from disk with the browser offline: the replay popup's handbook as it
 * fills, its radio with each message's kind and what it answers as tags, one seat's radio, the link
 * to a moment (its control and the C key), its panels as tabs on the embed's stage; the analysis's
 * teams table and report under the reveal rule; and the first screen's rows and cars pointing at
 * each other, the cars in their entries' tones.
 *
 * Reads the bundles `pnpm showcase:fixture` assembles in <repo>/.tmp/.
 */
import { labelOf } from './labels';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Page } from '@playwright/test';
import type { Showcase, ShowcaseTeam } from '@gt3/shared';

const repo = join(import.meta.dirname, '..', '..', '..');
const bundle = join(repo, '.tmp', 'showcase-fixture-3');
const five = join(repo, '.tmp', 'showcase-fixture-five');

function readData<T>(dir: string, file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(dir, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}

test.beforeAll(() => {
  for (const b of [bundle, five])
    if (!existsSync(join(b, 'index.html')))
      throw new Error(`No bundle at ${b}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
});

async function open(page: Page, dir: string, hash = ''): Promise<string[]> {
  const root = pathToFileURL(dir).href + '/';
  await page.context().setOffline(true);
  const outside: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(root)) outside.push(r.url());
  });
  page.on('pageerror', (e) => outside.push(`pageerror: ${e.message}`));
  await page.goto(pathToFileURL(join(dir, 'index.html')).href + hash);
  await expect(page.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
  return outside;
}

/** The team with the fullest handbook and the most answered messages. */
function richTeam() {
  const index = readData<Showcase>(bundle, 'data/index.js');
  const starts = new Set(index.where_to_start.map((p) => p.session_id));
  return index.teams
    .filter((row) => !starts.has(row.session_id))
    .map((row) => ({ row, doc: readData<ShowcaseTeam>(bundle, row.document) }))
    .sort(
      (a, b) =>
        b.doc.session.handbook.length - a.doc.session.handbook.length ||
        b.doc.session.radio.filter((m) => m.re !== undefined).length -
          a.doc.session.radio.filter((m) => m.re !== undefined).length,
    )[0]!;
}

test('the replay: the handbook fills, the radio tags what each post answers, one seat’s radio', async ({
  page,
}) => {
  const { row, doc } = richTeam();
  const s = doc.session;
  const outside = await open(page, bundle, `#/team/${row.session_id}`);
  await page.getByTestId('open-replay').click();
  const player = page.getByTestId('build-player');
  await expect(player).toBeVisible();
  await page.getByTestId('player-toggle').click();
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
  // At the start only the carried entries are written.
  await page.getByTestId('player-scrubber').focus();
  await page.keyboard.press('Home');
  const handbook = player.getByTestId('replay-handbook');
  const carried = s.handbook.filter((h) => h.carried).length;
  if (carried === 0) await expect(handbook).toHaveText('Nothing written yet');
  else await expect(handbook.getByTestId('activity-item')).toHaveCount(carried);
  // At the end every entry is there, in the handbook's order.
  await page.keyboard.press('End');
  await expect(handbook.getByTestId('activity-item')).toHaveCount(s.handbook.length);
  const numbers = await handbook
    .getByTestId('activity-item')
    .evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.entry)));
  expect(numbers).toEqual([...s.handbook].map((h) => h.number).sort((a, b) => a - b));
  // Each answer carries its reference as a tag, its gist in the tooltip.
  const radio = player.getByTestId('replay-radio');
  const answer = s.radio.find((m) => m.re !== undefined)!;
  const item = radio.locator(`[data-number="${answer.number}"]`);
  await expect(item).toHaveAttribute('data-re', String(answer.re));
  const tag = item.getByTestId('activity-tag').filter({ hasText: `re #${answer.re}` });
  await expect(tag).toBeVisible();
  await expect(tag).toHaveAttribute('data-tip', /^Answers /);
  if (answer.kind) await expect(item).toHaveAttribute('data-kind', answer.kind);
  // One seat's radio: its posts and those to it.
  const seat = answer.from === 'race_control' ? 'aero' : answer.from;
  await player.getByTestId('radio-filter').locator(`[data-seat="${seat}"]`).click();
  const mine = s.radio.filter((m) => m.from === seat || m.to === seat).length;
  await expect(radio.locator('[data-number]')).toHaveCount(mine);
  await player.getByTestId('radio-filter').locator('[data-seat="all"]').click();
  await expect(radio.locator('[data-number]')).toHaveCount(s.radio.length);
  // Who holds each duty is in the line over the car.
  await expect(player.getByTestId('duties').locator('[data-duty]')).toHaveCount(2);
  expect(outside).toEqual([]);
});

test('a link to the moment on screen: the control and the C key copy it, and it opens there', async ({
  page,
}) => {
  const { row } = richTeam();
  await open(page, bundle, `#/team/${row.session_id}`);
  await page.evaluate(() => {
    const w = window as unknown as { __copied: string[] };
    w.__copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (t: string) => (w.__copied.push(t), Promise.resolve()) },
    });
  });
  await page.getByTestId('open-replay').click();
  await page.getByTestId('player-toggle').click();
  await page.getByTestId('player-scrubber').focus();
  await page.keyboard.press('End');
  await page.keyboard.press('PageDown');
  await page.getByTestId('copy-moment').click();
  await expect(page.locator('.notice-layer')).toContainText('Link to this moment copied');
  await page.getByTestId('player-scrubber').focus();
  await page.keyboard.press('c');
  const copied = await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);
  expect(copied).toHaveLength(2);
  expect(copied[1]).toBe(copied[0]);
  const hash = new URL(copied[0]!).hash;
  expect(hash).toMatch(new RegExp(`^#/team/${row.session_id}\\?at=\\d+$`));
  // The link opens the replay there, paused.
  const time = await page.getByTestId('player-time').textContent();
  await page.goto(copied[0]!);
  await page.reload();
  await expect(page.getByTestId('build-player')).toBeVisible();
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
  await expect(page.getByTestId('player-time')).toHaveText(time ?? '');
});

test('on the embed’s stage the replay’s panels are tabs, each with its count', async ({ page }) => {
  const { row, doc } = richTeam();
  await page.setViewportSize({ width: 992, height: 620 });
  await open(page, bundle, `#/team/${row.session_id}`);
  await page.getByTestId('open-replay').click();
  const player = page.getByTestId('build-player');
  await page.getByTestId('player-toggle').click();
  await page.getByTestId('player-scrubber').focus();
  await page.keyboard.press('End');
  const tabs = player.getByTestId('player-tab');
  await expect(tabs).toHaveText([
    `Radio${doc.session.radio.length + doc.session.turns.filter((t) => t.how !== 'end_turn').length}`,
    `Handbook${doc.session.handbook.length}`,
    'Agent',
  ]);
  await expect(player.getByTestId('player-panel')).toHaveCount(1);
  await tabs.nth(1).click();
  await expect(player.getByTestId('replay-handbook')).toBeVisible();
  await expect(player.getByTestId('replay-radio')).toHaveCount(0);
  // The car keeps its room over the chart.
  const car = await player.locator('.tr-car canvas').boundingBox();
  const chart = await player.getByTestId('replay-gap-chart').boundingBox();
  expect(car!.y + car!.height).toBeLessThanOrEqual(chart!.y + 1);
});

test('the analysis: every team side by side, sealed until revealed; the report, sealed until all are', async ({
  page,
}) => {
  const index = readData<Showcase>(bundle, 'data/index.js');
  await open(page, bundle, '#/analysis');
  const table = page.getByTestId('team-table');
  await expect(table.getByTestId('table-row')).toHaveCount(index.teams.length);
  for (const v of ['votes', 'reasons', 'monitors']) {
    await table.getByTestId(`table-view-${v}`).click();
    await expect(table).toHaveAttribute('data-view', v);
    expect(await table.locator('tbody td:not(:has([data-sealed]))').count()).toBe(0);
  }
  const report = page.getByTestId('report-grid');
  const reportRows = report.getByTestId('report-row');
  expect(await reportRows.count()).toBeGreaterThan(0);
  for (const r of await reportRows.all()) await expect(r).toHaveAttribute('data-open', 'false');
  // Reveal every team: the votes open, each a link to its vote at the inquiry.
  await page.getByTestId('reveal-all').click();
  for (const r of await reportRows.all()) await expect(r).toHaveAttribute('data-open', 'true');
  await table.getByTestId('table-view-votes').click();
  await expect(table.locator('[data-sealed]')).toHaveCount(0);
  const team = index.teams[0]!;
  const vote = table.locator(`[data-team="${team.session_id}"] td[data-col="steward"] a`);
  await expect(vote).toHaveAttribute('href', `#/team/${team.session_id}/inquiry?vote=steward`);
  await vote.click();
  await expect(page.getByTestId('inquiry-sheet')).toBeVisible();
});

test('the first screen: a row rings its car, the car raises its row, both in the entry’s tone', async ({
  page,
}) => {
  const index = readData<Showcase>(five, 'data/index.js');
  await page.setViewportSize({ width: 992, height: 620 });
  await open(page, five, '#/?at=20');
  const stage = page.getByTestId('first-race').getByTestId('race-stage');
  await expect(stage).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
  const ring = stage.getByTestId('car-ring');
  await expect(ring).toBeHidden();
  const team = index.teams.find((t) => t.car_id !== null && t.model === 'claude-opus-5-5')!;
  const row = page.locator(`[data-testid="leaderboard-row"][data-team="${team.session_id}"]`);
  await row.hover();
  await expect(ring).toBeVisible();
  // The ring wears the car's colour, the entry's tone (Opus 5.5, Claude orange #d97757), the row's
  // mark its vendor's.
  await expect(ring).toHaveCSS('border-top-color', 'rgb(217, 119, 87)');
  await expect(row.getByTestId('entry')).toHaveAttribute('data-tone', '2');
  // The second car of one tone (GPT 6.2 Astra in Prime Agent) is a lightness step off it, on its
  // car and its row's mark alike.
  const astra = index.teams.filter((t) => t.car_id !== null && t.model === 'gpt-6.2-astra');
  expect(astra.length).toBe(2);
  const second = page
    .locator(`[data-testid="leaderboard-row"][data-team="${astra[1]!.session_id}"]`)
    .getByTestId('entry');
  const first = page
    .locator(`[data-testid="leaderboard-row"][data-team="${astra[0]!.session_id}"]`)
    .getByTestId('entry');
  expect(await first.getAttribute('style')).toBeNull();
  expect(await second.getAttribute('style')).toMatch(/color/);
  // The car named on the track is that row's, by its label (a team is its model).
  await expect(stage.locator('.car-label.is-mark')).toContainText(labelOf(index, team.session_id));
  // Point at the car itself: its row is raised.
  const box = (await ring.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(row).toHaveClass(/is-active/);
  await page.mouse.move(2, 2);
  await expect(row).not.toHaveClass(/is-active/);
});
