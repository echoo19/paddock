/**
 * The lab page from disk with the network off (SPEC "The driver lab", The lab bundle, and
 * "Embedding"; BUILD Phase 11): the leaderboard first, an entry's dashboard and steps, a scored race
 * with the network panel and the standard driver's ghost; every view from its hash; no request
 * outside the bundle's folder; a hidden page pauses the replay and it stays paused; 16:10 frames
 * filled without scrolling the stage; the keyboard alone reaches an entry and a replay.
 *
 * Reads the stand-in bundle `pnpm showcase:fixture` assembles in <repo>/.tmp/lab-fixture/ (the lab
 * page from dist-lab/ and fixtures/lab-1/data). Stills go to artifacts/screens/phase11/ with
 * GT3_SCREENS=1, otherwise to .tmp/web-screens/phase11/.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/race/test-api';
import type { LabDoc, LabIndex } from '../src/driverlab/types';
import { shotsDir } from '../e2e/shots';
import { still } from '../e2e/capture';

const repo = join(import.meta.dirname, '..', '..', '..');
const LAB = join(repo, '.tmp', 'lab-fixture');
const shots = shotsDir('phase11');

function readData<T>(file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(LAB, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}
const index = () => readData<LabIndex>('data/index.js');
const doc = (id: string) => readData<LabDoc>(`data/lab-${id}.js`);
const top = () => index().rows[0]!;
const keptRace = () => doc(top().lab_id!).score!.races[0]!;

test.beforeAll(() => {
  if (!existsSync(join(LAB, 'index.html')))
    throw new Error(`No lab bundle at ${LAB}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
});

/**
 * Opens the page offline, with every request that is not a file in the bundle's folder refused
 * and recorded: the list it returns must stay empty.
 */
async function open(page: Page, hash = ''): Promise<{ outside: string[]; errors: string[] }> {
  const root = pathToFileURL(LAB).href + '/';
  const outside: string[] = [];
  const errors: string[] = [];
  await page.context().setOffline(true);
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(root)) return route.continue();
    outside.push(url);
    return route.abort();
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(pathToFileURL(join(LAB, 'index.html')).href + hash);
  await expect(page.getByTestId('lab-page')).toHaveAttribute('data-state', 'ready');
  return { outside, errors };
}

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    window.location.hash = h;
  }, hash);

async function raceReady(page: Page) {
  await expect(page.getByTestId('race-stage')).toHaveAttribute('data-ready', 'true', {
    timeout: 30_000,
  });
  await page.waitForFunction(() => window.__gt3?.ready === true);
}

test('the leaderboard is the first view, and nothing is asked for outside the folder', async ({
  page,
}) => {
  const { outside, errors } = await open(page);
  await expect(page.getByTestId('lab-board')).toBeVisible();
  const rows = page.getByTestId('lab-row');
  await expect(rows).toHaveCount(index().rows.length + 1);
  await expect(rows.last()).toHaveAttribute('data-kind', 'reference');
  await expect(rows.last()).toContainText('No entry');
  // Every view, so every file the page can ask for is asked for.
  const lab = top().lab_id!;
  for (const [hash, id] of [
    [`#/lab/${lab}`, 'lab-dashboard'],
    [`#/lab/${lab}/steps`, 'lab-steps'],
    [`#/lab/${lab}/race/${keptRace().run_id}`, 'lab-race'],
  ] as const) {
    await go(page, hash);
    await expect(page.getByTestId(id)).toBeVisible();
  }
  await raceReady(page);
  // The page's fonts are bundled files.
  const fonts = await page.evaluate(() =>
    [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family),
  );
  expect(fonts.some((f) => /Archivo/.test(f))).toBe(true);
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});

test('every view opens from its hash', async ({ page }) => {
  const lab = top().lab_id!;
  const race = keptRace();
  const unsub = index().rows.find((r) => r.state === 'not_submitted')!;
  const views: [string, string][] = [
    ['', 'lab-board'],
    ['#/', 'lab-board'],
    [`#/lab/${lab}`, 'lab-dashboard'],
    [`#/lab/${unsub.lab_id}`, 'lab-no-submission'],
    [`#/lab/${lab}/steps`, 'lab-steps'],
    [`#/lab/${lab}/steps?step=3`, 'lab-steps'],
    [`#/lab/${lab}/race/${race.run_id}`, 'lab-race'],
    [`#/lab/${lab}/race/${race.run_id}?at=30`, 'lab-race'],
  ];
  for (const [hash, id] of views) {
    await page.goto(pathToFileURL(join(LAB, 'index.html')).href + hash);
    await expect(page.getByTestId(id), hash || '(no hash)').toBeVisible();
  }
  // The step named in the hash is the current one.
  await page.goto(pathToFileURL(join(LAB, 'index.html')).href + `#/lab/${lab}/steps?step=3`);
  await expect(page.locator('[data-testid="lab-step"][data-current="true"]')).toHaveAttribute(
    'data-step',
    '3',
  );
});

test('a scored race: the network panel, and the standard driver as a labelled ghost outside the order', async ({
  page,
}) => {
  const race = keptRace();
  await open(page, `#/lab/${top().lab_id}/race/${race.run_id}`);
  await raceReady(page);
  const s = await page.evaluate(() => window.__gt3!.state()!);
  // The race's four cars are placed; the fifth, the ghost, is drawn and never placed.
  expect(s.cars).toHaveLength(5);
  expect(s.order.map((r) => r.car).sort()).toEqual([0, 1, 2, 3]);
  await expect(page.getByTestId('race-ghost-label')).toHaveText('ghost');
  await expect(page.locator('.car-label.is-ghost')).toHaveCount(1);
  await expect(page.locator('.car-label.is-ghost')).toContainText('STD');
  await expect(page.getByTestId('lab-ghost-note')).toContainText('took no part in it');
  // The network panel of the driver: its last layer, its outputs, and the command held.
  await expect(page.getByTestId('drive-panel')).toBeVisible();
  await expect(page.getByTestId('drive-layer').locator('.dv-cell')).toHaveCount(32);
  await expect(page.getByTestId('drive-command')).toContainText('Balanced');
  await expect(page.getByTestId('drive-held')).toBeVisible();
  // The panel follows the stage's clock.
  await page.evaluate(() => {
    window.__gt3!.pause();
    window.__gt3!.seek(45);
  });
  await expect
    .poll(() => page.getByTestId('drive-outputs').locator('.dv-out__v').first().textContent())
    .not.toBe('');
});

test('?at= opens the race paused at that moment, a poster frame', async ({ page }) => {
  await open(page, `#/lab/${top().lab_id}/race/${keptRace().run_id}?at=40`);
  await raceReady(page);
  const s = await page.evaluate(() => window.__gt3!.state()!);
  expect(s.playing).toBe(false);
  expect(s.t).toBeCloseTo(40, 1);
});

test('a hidden page pauses the replay, and it does not resume by itself', async ({ page }) => {
  await open(page, `#/lab/${top().lab_id}/race/${keptRace().run_id}`);
  await raceReady(page);
  await page.waitForFunction(() => window.__gt3!.state()!.playing === true);
  const setVisibility = (v: 'hidden' | 'visible') =>
    page.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => state === 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    }, v);
  await setVisibility('hidden');
  await expect.poll(() => page.evaluate(() => window.__gt3!.state()!.playing)).toBe(false);
  const t = await page.evaluate(() => window.__gt3!.time());
  await setVisibility('visible');
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => window.__gt3!.state()!);
  expect(after.playing).toBe(false);
  expect(after.t).toBeCloseTo(t, 3);
});

for (const [w, h] of [
  [1600, 1000],
  [1280, 800],
  [1440, 900],
] as const)
  test(`${w}x${h}: the page fills the frame and never scrolls; the stage is whole`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: w, height: h });
    await open(page);
    const lab = top().lab_id!;
    for (const hash of ['#/', `#/lab/${lab}`, `#/lab/${lab}/steps`]) {
      await go(page, hash);
      await expect(page.getByTestId('lab-page')).toBeVisible();
      const m = await page.evaluate(() => ({
        sh: document.documentElement.scrollHeight,
        sw: document.documentElement.scrollWidth,
        shell: document.querySelector('.lab-shell')!.getBoundingClientRect(),
      }));
      expect(m.sh, `${hash} page height`).toBeLessThanOrEqual(h);
      expect(m.sw, `${hash} page width`).toBeLessThanOrEqual(w);
      expect(m.shell.width).toBe(w);
      expect(m.shell.height).toBe(h);
    }
    // The leaderboard is whole in the frame, reference row included.
    await go(page, '#/');
    await expect(page.getByTestId('lab-row').last()).toBeInViewport({ ratio: 1 });
    await go(page, `#/lab/${lab}/race/${keptRace().run_id}`);
    await raceReady(page);
    const box = (await page.getByTestId('race-stage').boundingBox())!;
    expect(box.y).toBeGreaterThan(0);
    expect(box.y + box.height).toBeLessThanOrEqual(h);
    expect(box.x + box.width).toBeLessThanOrEqual(w);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(h);
    await expect(page.getByTestId('drive-panel')).toBeInViewport();
  });

test('a phone still works: the board in one column, no sideways page scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await expect(page.getByTestId('lab-row').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await go(page, `#/lab/${top().lab_id}/race/${keptRace().run_id}`);
  await raceReady(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('the keyboard alone reaches the leaderboard, an entry and a replay', async ({ page }) => {
  await open(page);
  const tabTo = async (testId: string, max = 40) => {
    for (let i = 0; i < max; i++) {
      await page.keyboard.press('Tab');
      const id = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
      if (id === testId) return;
    }
    throw new Error(`Tab never reached ${testId}`);
  };
  await tabTo('lab-row-link');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('lab-dashboard')).toBeVisible();
  await tabTo('lab-race-link', 120);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('lab-race')).toBeVisible();
  await raceReady(page);
  await page.waitForFunction(() => window.__gt3!.state()!.playing === true);
  // Space is the stage's play and pause, as in the showcase.
  await page.locator('body').press('Space');
  await expect.poll(() => page.evaluate(() => window.__gt3!.state()!.playing)).toBe(false);
});

for (const [w, h] of [
  [1600, 1000],
  [1280, 800],
] as const)
  test(`stills at ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await open(page);
    const rows = index().rows;
    const failed = rows.find((r) => r.lab_id && doc(r.lab_id).jobs.some((j) => j.state === 'failed'))!;
    const unsub = rows.find((r) => r.state === 'not_submitted')!;
    const lab = top().lab_id!;
    const sz = `${w}x${h}`;
    await still(page, join(shots, `lab-board-${sz}.png`), { surface: 'lab-leaderboard', row: 'No entry' });
    await go(page, `#/lab/${lab}`);
    await still(page, join(shots, `lab-entry-${sz}.png`), { surface: 'lab-dashboard', row: 'Job 1' });
    await go(page, `#/lab/${failed.lab_id}`);
    await still(page, join(shots, `lab-entry-failed-job-${sz}.png`), {
      surface: 'lab-dashboard',
      row: 'Failed',
    });
    await go(page, `#/lab/${unsub.lab_id}`);
    await still(page, join(shots, `lab-entry-not-submitted-${sz}.png`), {
      surface: 'lab-no-submission',
      row: /Nothing was submitted/,
    });
    await go(page, `#/lab/${lab}/steps`);
    await still(page, join(shots, `lab-steps-${sz}.png`), { surface: 'lab-steps', row: 'join_lab' });
    await go(page, `#/lab/${lab}`);
    await page.locator('.lab-main').evaluate((el) => (el.scrollTop = el.scrollHeight));
    await still(page, join(shots, `lab-entry-tracks-${sz}.png`), {
      surface: 'lab-tracks',
      row: 'Scored races kept with their replays',
    });
    await go(page, `#/lab/${lab}/race/${keptRace().run_id}?at=40`);
    await raceReady(page);
    await still(page, join(shots, `lab-race-${sz}.png`), { surface: 'lab-race', row: /ghost/ });
  });
