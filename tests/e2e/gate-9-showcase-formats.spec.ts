/**
 * Phase 9 gate, browser half: "Formats: report, index and team document validate at format 3; a
 * frozen format 2 bundle (the current showcase fixture, kept unchanged) opens in the new page with
 * its replays and team views working and the analysis shown as not available."
 *
 * SPEC "Reading the models", Formats: "The page still reads a format 2 bundle, says that the
 * analysis is not available for it, and reads a session without `config.protocol` as protocol 1."
 *
 * The format 3 bundle is one `gt3 export-showcase` writes here (gate9-steps-bundle). The format 2
 * bundle is that export's page, the new one, with the frozen fixture's data beside it
 * (packages/web/fixtures/showcase/data, the way packages/web/scripts/assemble-showcase.ts puts a
 * page and data together), in a folder under .tmp. Both are opened from disk with the network off.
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
  // Unchanged against the committed fixture (gate-9-formats checks it byte for byte against the
  // commit that froze it).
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
  // The hero race plays: a painted stage that changes from one capture to the next.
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

  // Every team view opens, and its inquiry reveals the truth the document holds.
  for (const id of b.ids) {
    await s.go(`#/team/${id}`);
    await expect(s.page.getByTestId('team-view'), id).toBeVisible();
    const session: Json = b.team(id).session;
    await expect(s.page.getByTestId('team-view')).toContainText(session.config.team.name);
  }
  const first = b.ids[0]!;
  await s.go(`#/team/${first}`);
  await s.page.getByTestId('reveal-team').first().click();
  await expect(s.page.getByTestId('truth').first()).toBeVisible();
  await settled(s.page);
  await s.page.screenshot({ path: join(SHOTS9, 'format2-team-revealed.png'), fullPage: true });

  // The analysis: the boards as before, the reading of the models not available, and nothing of
  // format 3 drawn.
  await s.go('#/analysis/models');
  const notice = s.page.getByTestId('models-unavailable');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('not available');
  await expect(notice).toContainText('format 2');
  for (const id of ['models', 'model-view', 'stealth-chart', 'calibration-table', 'access-table']) {
    await expect(s.page.getByTestId(id), id).toHaveCount(0);
  }
  await notice.scrollIntoViewIfNeeded();
  await settled(s.page);
  await s.page.screenshot({ path: join(SHOTS9, 'format2-analysis-unavailable.png') });
  await s.done();
});
