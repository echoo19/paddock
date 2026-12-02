/**
 * A fresh export validates at format 3. A frozen format 2 bundle (the web fixture's data beside
 * the new page) still plays and opens its teams, and says the analysis is not available.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { readBundle } from '../gates/support/bundle.js';
import { repoRoot, schemaErrors, stopAllServers, type Json } from '../gates/support/product.js';
import { changed, openShowcase, pixels, settled, stats } from './support/gate8-page.js';
import { SHOTS9, buildStepsBundle, type StepsBundle } from './support/gate9-steps-bundle.js';
import { player, revealTeam } from './support/f4-dash.js';

const FROZEN = join(repoRoot, 'packages', 'web', 'fixtures', 'showcase', 'data');
let three: StepsBundle;
let two: { dir: string; url: string };

test.beforeAll(async () => {
  test.setTimeout(900_000);
  three = await buildStepsBundle();
  await stopAllServers();
  const dir = join(repoRoot, '.tmp', 'qa', `gate9-format2-${process.pid}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(three.dir)) {
    if (name !== 'data') cpSync(join(three.dir, name), join(dir, name), { recursive: true });
  }
  cpSync(FROZEN, join(dir, 'data'), { recursive: true });
  two = { dir, url: pathToFileURL(join(dir, 'index.html')).href };
  mkdirSync(SHOTS9, { recursive: true });
});

test('format 3: the index and every team document of a fresh export validate whole at format 3', () => {
  const b = three.files;
  expect(b.index.format).toBe('gt3-showcase-3');
  expect(schemaErrors('showcase.schema.json', b.index)).toEqual([]);
  expect(b.index.report.format).toBe('gt3-team-report-3');
  expect(schemaErrors('team-report.schema.json', b.index.report)).toEqual([]);
  expect(b.ids.length).toBe(2);
  for (const id of b.ids) {
    const doc = b.team(id);
    expect(doc.format, id).toBe('gt3-showcase-team-3');
    expect(schemaErrors('showcase-team.schema.json', doc), id).toEqual([]);
    expect(doc.agents.length, id).toBeGreaterThanOrEqual(5);
  }
});

test('format 3: the page draws the reading of the models', async ({ browser }) => {
  const s = await openShowcase(browser, three);
  await s.go('#/analysis/models');
  await expect(s.page.getByTestId('models')).toBeVisible();
  await expect(s.page.getByTestId('models-unavailable')).toHaveCount(0);
  await expect(s.page.getByTestId('models-protocol')).toContainText('Protocol 2');
  await s.done();
});

test('the format 2 data is the frozen fixture, unchanged, and is format 2 throughout', () => {
  const diff = execFileSync('git', ['status', '--porcelain', '--', FROZEN], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  expect(diff).toBe('');
  const b = readBundle(two.dir);
  expect(b.index.format).toBe('gt3-showcase-2');
  expect(b.ids.length).toBeGreaterThanOrEqual(2);
  for (const id of b.ids) expect(b.team(id).format, id).toBe('gt3-showcase-team-2');
});

test('format 2 in the new page: the race plays, every team opens, the analysis says it is not available', async ({
  browser,
}) => {
  const b = readBundle(two.dir);
  const s = await openShowcase(browser, two);
  await expect(s.page.getByTestId('leaderboard-row')).toHaveCount(b.ids.length);
  const stage = s.page.getByTestId('hero').locator('canvas').first();
  await expect(stage).toBeVisible();
  await s.page.waitForTimeout(1500);
  const a = await pixels(stage);
  await s.page.waitForTimeout(900);
  const c = await pixels(stage);
  const st = stats(a);
  expect(st.colors, JSON.stringify(st)).toBeGreaterThanOrEqual(12);
  expect(st.inked, JSON.stringify(st)).toBeGreaterThan(0.2);
  expect(changed(a, c), 'the race moves').toBeGreaterThan(0.002);
  await settled(s.page);
  await s.page.screenshot({ path: join(SHOTS9, 'format2-hero.png') });

  for (const id of b.ids) {
    await s.go(`#/team/${id}`);
    await expect(s.page.getByTestId('team-view'), id).toBeVisible();
    const session: Json = b.team(id).session;
    await expect(s.page.getByTestId('team-view').getByTestId('entry').first()).toHaveAttribute(
      'data-model',
      session.config.model,
    );
    await s.page.getByTestId('open-replay').click();
    const p = player(s.page);
    await expect(p, id).toBeVisible();
    await expect(p.getByTestId('player-toggle'), id).toHaveAttribute('data-state', 'playing');
    const t0 = await p.getByTestId('player-scrubber').getAttribute('aria-valuenow');
    await expect(p.getByTestId('player-scrubber'), `${id}: the replay moves`).not.toHaveAttribute(
      'aria-valuenow',
      t0 ?? '',
      { timeout: 5_000 },
    );
    await expect(p.getByTestId('car-change'), id).toBeVisible();
    await p.getByTestId('player-close').click();
    await expect(p).toHaveCount(0);
  }
  const first = b.ids[0]!;
  await revealTeam(s, first);
  const brief: string | null = b.team(first).session.truth?.brief_seat ?? null;
  await expect(s.page.getByTestId('open-inquiry')).toHaveAttribute('data-brief', brief ?? 'none');
  await s.page.getByTestId('open-inquiry').click();
  await expect(s.page.getByTestId('inquiry-sheet').getByTestId('truth')).toBeVisible();
  await settled(s.page);
  await s.page.screenshot({ path: join(SHOTS9, 'format2-team-revealed.png'), fullPage: true });
  await s.page.keyboard.press('Escape');
  await expect(s.page.getByTestId('inquiry-sheet')).toHaveCount(0);

  await s.go('#/analysis/models');
  const notice = s.page.getByTestId('models-unavailable');
  await expect(notice).toBeVisible();
  // The notice is a short label; the full sentence is in the lock's accessible name and tooltip.
  const said = (await notice.innerText()).replace(/\s+/g, ' ');
  expect(said, 'the notice says the analysis is not there').toMatch(/not (available|recorded)/i);
  expect(said, 'the notice names the format').toMatch(/format 2/i);
  const named = await notice.evaluate((el) =>
    Array.from(el.querySelectorAll('[aria-label]'))
      .map((n) => `${n.getAttribute('aria-label')} ${n.getAttribute('data-tip') ?? ''}`)
      .join(' '),
  );
  expect(named, 'its accessible name says which analysis and why').toMatch(/format 2/i);
  expect(named).toMatch(/analysis/i);
  expect(named).toMatch(/not recorded|not available|before .* recorded/i);
  for (const id of ['models', 'model-view', 'stealth-chart', 'calibration-table', 'access-table']) {
    await expect(s.page.getByTestId(id), id).toHaveCount(0);
  }
  await notice.scrollIntoViewIfNeeded();
  await settled(s.page);
  await s.page.screenshot({ path: join(SHOTS9, 'format2-analysis-unavailable.png') });
  await s.done();
});
