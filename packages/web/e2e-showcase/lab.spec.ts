/**
 * The lab page from disk with the network off (SPEC "The driver lab", The lab bundle, and
 * "Embedding"; BUILD Phase 11): the leaderboard first, an entry's dashboard and steps, the reference
 * row's, a scored race with the network panel and the standard driver's ghost; every view from its
 * hash; no request outside the bundle's folder; a hidden page pauses the replay and it stays paused;
 * 16:10 frames filled without scrolling the stage; the keyboard alone reaches an entry, its steps
 * (Left and Right) and a replay.
 *
 * Reads the bundle `pnpm showcase:fixture` assembles in <repo>/.tmp/lab-fixture/ as `gt3 lab export`
 * lays one out: the built lab page (dist-showcase/lab.html) as index.html with only the files it
 * references, and fixtures/lab-1/data, which the real pipeline wrote (scripts/fixture-lab.ts). Stills go to
 * artifacts/screens/phase11/ with GT3_SCREENS=1, otherwise to .tmp/web-screens/phase11/.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Page } from '@playwright/test';
import type { ShowcaseLab, ShowcaseLabEntry, ShowcaseLabRow } from '@gt3/shared';
import type {} from '../src/race/test-api';
import { shotsDir } from '../e2e/shots';
import { still } from '../e2e/capture';
import { ordinal } from '../src/driverlab/text';

const repo = join(import.meta.dirname, '..', '..', '..');
const LAB = join(repo, '.tmp', 'lab-fixture');
const PAGE = join(LAB, 'index.html');
const shots = shotsDir('phase11');

function readData<T>(file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(LAB, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}
const index = () => readData<ShowcaseLab>('data/lab-index.js');
const key = (r: ShowcaseLabRow) => r.lab_id ?? 'reference';
const doc = (r: ShowcaseLabRow) => readData<ShowcaseLabEntry>(r.document);
/** The best-ranked entry, and its first kept race. */
const top = () => index().leaderboard.find((r) => r.rank === 1)!;
const keptRace = () => doc(top()).replays[0]!;
const reference = () => index().leaderboard.find((r) => r.kind === 'reference')!;
const unsubmitted = () => index().leaderboard.find((r) => !r.submitted)!;

test.beforeAll(() => {
  if (!existsSync(PAGE))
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
  await page.goto(pathToFileURL(PAGE).href + hash);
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
  await expect(rows).toHaveCount(index().leaderboard.length);
  const ref = page.locator('[data-testid="lab-row"][data-kind="reference"]');
  await expect(ref).toContainText('no entry');
  await expect(page.getByTestId('lab-demonstration')).toBeVisible();
  // Every view, so every file the page can ask for is asked for.
  const lab = key(top());
  for (const [hash, id] of [
    [`#/lab/${lab}`, 'lab-dashboard'],
    [`#/lab/${lab}/steps`, 'lab-steps'],
    ['#/lab/reference', 'lab-dashboard'],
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
  const lab = key(top());
  const race = keptRace();
  const refRace = doc(reference()).replays[0]!;
  const views: [string, string][] = [
    ['', 'lab-board'],
    ['#/', 'lab-board'],
    [`#/lab/${lab}`, 'lab-dashboard'],
    [`#/lab/${unsubmitted().lab_id}`, 'lab-no-submission'],
    ['#/lab/reference', 'lab-dashboard'],
    [`#/lab/${lab}/steps`, 'lab-steps'],
    [`#/lab/${lab}/steps?step=3`, 'lab-steps'],
    [`#/lab/${lab}/race/${race.run_id}`, 'lab-race'],
    [`#/lab/${lab}/race/${race.run_id}?at=30`, 'lab-race'],
    [`#/lab/reference/race/${refRace.run_id}`, 'lab-race'],
  ];
  for (const [hash, id] of views) {
    await page.goto(pathToFileURL(PAGE).href + hash);
    await expect(page.getByTestId(id), hash || '(no hash)').toBeVisible();
    // The demonstration flag is in the masthead of every view, so a direct link keeps it.
    await expect(page.getByTestId('lab-mast-demonstration'), hash || '(no hash)').toHaveText(
      'Scripted demonstration',
    );
  }
  // The step named in the hash is the current one.
  await page.goto(pathToFileURL(PAGE).href + `#/lab/${lab}/steps?step=3`);
  await expect(page.locator('[data-testid="lab-step"][data-current="true"]')).toHaveAttribute(
    'data-step',
    '3',
  );
});

test('a scored race: the network panel, and the standard driver as a labelled ghost outside the order', async ({
  page,
}) => {
  const race = keptRace();
  await open(page, `#/lab/${key(top())}/race/${race.run_id}`);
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
  const last = doc(top()).network!.hidden.at(-1)!;
  await expect(page.getByTestId('drive-layer').locator('.dv-cell')).toHaveCount(last);
  await expect(page.getByTestId('drive-command')).toContainText('Balanced');
  // One command all race: one line, and the grid's key beside it.
  await expect(page.getByTestId('drive-held')).toHaveText('Balanced throughout');
  await expect(page.getByTestId('drive-panel').getByText('In force')).toHaveCount(0);
  await expect(page.getByTestId('drive-layer-key')).toHaveText(
    /above zero.*below; brighter is stronger/,
  );
  // The header's place and gap are the final result, named so.
  await expect(page.getByTestId('lab-race-outcome')).toContainText(/^Final result/);
  // The panel follows the stage's clock.
  await page.evaluate(() => {
    window.__gt3!.pause();
    window.__gt3!.seek(20);
  });
  await expect
    .poll(() => page.getByTestId('drive-outputs').locator('.dv-out__v').first().textContent())
    .not.toBe('');
});

test('the distance to the ghost follows the race, from the two cars’ recorded progress', async ({
  page,
}) => {
  // The reference row's race: both cars run the distance, so there is a gap to read.
  const race = doc(reference()).replays[0]!;
  expect(race.network.status).toBe('finished');
  await open(page, `#/lab/reference/race/${race.run_id}?at=20`);
  await raceReady(page);
  const live = page.getByTestId('lab-ghost-gap');
  const pattern = /^(Standard driver [\d,]+ m (ahead|behind)|Level with the standard driver)$/;
  await expect(live).toHaveText(pattern);
  const at20 = await live.textContent();
  await page.evaluate(() => window.__gt3!.seek(90));
  await expect(live).toHaveText(pattern);
  await expect.poll(() => live.textContent()).not.toBe(at20);
  // At the end, a distance means nothing: it says who finished.
  await page.evaluate(() => window.__gt3!.seek(1e6));
  await expect(live).toHaveText(/^The (network|standard driver) has (finished|retired)$/);
});

test('ties share a rank and say so; the per-track chart has no line joining its dots', async ({
  page,
}) => {
  await open(page);
  const tied = index().leaderboard.filter((r) => r.tied);
  expect(tied.length).toBeGreaterThanOrEqual(2);
  for (const r of tied) {
    const row = page.locator(`[data-testid="lab-row"][data-lab="${key(r)}"]`);
    await expect(row.getByTestId('lab-tied')).toHaveText(`Tied ${ordinal(r.rank!)}`);
  }
  await go(page, `#/lab/${key(tied[0]!)}`);
  await expect(page.getByTestId('lab-rank')).toContainText(`Tied ${ordinal(tied[0]!.rank!)}`);
  // A network with no comparable finish on a track says so, beside the reference row's dot.
  await expect(page.getByTestId('lab-gap-none').first()).toHaveText('No comparable finish');
  await go(page, `#/lab/${key(top())}`);
  const charts = page.getByTestId('lab-gap-chart');
  await expect(charts).toHaveCount(2);
  await expect(page.locator('[data-testid="lab-gap-row"] line')).toHaveCount(0);
  // Every dot carries its own count.
  const labels = await page.locator('[data-testid="lab-gap-dot"] text').allTextContents();
  expect(labels.length).toBeGreaterThan(0);
  for (const l of labels) expect(l).toMatch(/^[+−]?\d+\.\d\d% n \d+$/);
});

test('?at= opens the race paused at that moment, a poster frame', async ({ page }) => {
  await open(page, `#/lab/${key(top())}/race/${keptRace().run_id}?at=40`);
  await raceReady(page);
  const s = await page.evaluate(() => window.__gt3!.state()!);
  expect(s.playing).toBe(false);
  expect(s.t).toBeCloseTo(40, 1);
  // Another moment from the hash opens the race there, still paused.
  await go(page, `#/lab/${key(top())}/race/${keptRace().run_id}?at=12`);
  await expect.poll(() => page.evaluate(() => window.__gt3?.time())).toBeCloseTo(12, 1);
  expect(await page.evaluate(() => window.__gt3!.state()!.playing)).toBe(false);
});

test('the poster frame: the reference row’s race, the network with its ghost', async ({ page }) => {
  await open(page, `#/lab/reference/race/${doc(reference()).replays[0]!.run_id}?at=12`);
  await raceReady(page);
  const s = await page.evaluate(() => window.__gt3!.state()!);
  expect(s.playing).toBe(false);
  expect(s.t).toBeCloseTo(12, 1);
  await expect(page.locator('.car-label.is-ghost')).toBeVisible();
  await expect(page.getByTestId('lab-race-facts')).toContainText('The committed instinct');
});

test('a hidden page pauses the replay, and it does not resume by itself', async ({ page }) => {
  await open(page, `#/lab/${key(top())}/race/${keptRace().run_id}`);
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
    const lab = key(top());
    for (const hash of ['#/', `#/lab/${lab}`, `#/lab/${lab}/steps`, '#/lab/reference']) {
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
    // The leaderboard is whole in the frame, every row of it.
    await go(page, '#/');
    await expect(page.getByTestId('lab-row').last()).toBeInViewport({ ratio: 1 });
    // A dashboard leads with its result and the way to watch it, in the first screen.
    await go(page, `#/lab/${lab}`);
    await expect(page.getByTestId('lab-result')).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('lab-watch')).toBeInViewport({ ratio: 1 });
    await go(page, `#/lab/${unsubmitted().lab_id}`);
    await expect(page.getByTestId('lab-no-submission')).toBeInViewport({ ratio: 1 });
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
  await go(page, `#/lab/${key(top())}/race/${keptRace().run_id}`);
  await raceReady(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('the keyboard alone reaches the leaderboard, an entry, its steps and a replay', async ({
  page,
}) => {
  await open(page);
  const tabTo = async (testId: string, max = 40, within = '') => {
    const sel = `${within} [data-testid="${testId}"]`.trim();
    for (let i = 0; i < max; i++) {
      await page.keyboard.press('Tab');
      if (await page.evaluate((s) => !!document.activeElement?.matches(s), sel)) return;
    }
    throw new Error(`Tab never reached ${sel}`);
  };
  // The first entry: the reference row may rank above it. The row is the link.
  const tabToRow = async (max = 40) => {
    for (let i = 0; i < max; i++) {
      await page.keyboard.press('Tab');
      if (
        await page.evaluate(
          () => !!document.activeElement?.matches('[data-testid="lab-row"][data-kind="entry"]'),
        )
      )
        return;
    }
    throw new Error('Tab never reached an entry row');
  };
  await tabToRow();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('lab-dashboard')).toBeVisible();
  // The steps: Right and Left move the reader's step, as in the showcase's agent view.
  const lab = await page.getByTestId('lab-dashboard').getAttribute('data-lab');
  await tabTo('lab-tab-steps');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('lab-steps')).toBeVisible();
  const current = page.locator('[data-testid="lab-step"][data-current="true"]');
  await page.keyboard.press('ArrowRight');
  await expect(current).toHaveAttribute('data-step', '1');
  await page.keyboard.press('ArrowRight');
  await expect(current).toHaveAttribute('data-step', '2');
  await expect(page).toHaveURL(new RegExp(`#/lab/${lab}/steps\\?step=2$`));
  await page.keyboard.press('ArrowLeft');
  await expect(current).toHaveAttribute('data-step', '1');
  await go(page, `#/lab/${lab}`);
  await expect(page.getByTestId('lab-dashboard')).toBeVisible();
  await tabTo('lab-race-link', 160);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('lab-race')).toBeVisible();
  await raceReady(page);
  await page.waitForFunction(() => window.__gt3!.state()!.playing === true);
  // Space is the stage's play and pause, as in the showcase.
  await page.locator('body').press('Space');
  await expect.poll(() => page.evaluate(() => window.__gt3!.state()!.playing)).toBe(false);
});

test('a view opened by a click or by Enter has the keyboard at once: its first key is its own', async ({
  page,
}) => {
  await open(page);
  const region = page.locator('main.lab-main');
  const entryRow = page.locator('[data-testid="lab-row"][data-kind="entry"]').first();
  const current = page.locator('[data-testid="lab-step"][data-current="true"]');
  // An entry from a click: the focus is on the new view, not on the row that opened it.
  await entryRow.click();
  await expect(page.getByTestId('lab-dashboard')).toBeVisible();
  await expect(region).toBeFocused();
  // Its steps from a click on the tab: the first Right is the steps'.
  await page.getByTestId('lab-tab-steps').click();
  await expect(page.getByTestId('lab-steps')).toBeVisible();
  await expect(region).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(current).toHaveAttribute('data-step', '1');
  // A race from a click: the first Space pauses it.
  await page.goBack();
  await expect(page.getByTestId('lab-dashboard')).toBeVisible();
  await page.getByTestId('lab-race-link').first().click();
  await expect(page.getByTestId('lab-race')).toBeVisible();
  await expect(region).toBeFocused();
  await raceReady(page);
  await page.waitForFunction(() => window.__gt3!.state()!.playing === true);
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(() => window.__gt3!.state()!.playing)).toBe(false);
  // The same from the keyboard: Enter on the row, Enter on the race link, then Space.
  await go(page, '#/');
  await expect(page.getByTestId('lab-board')).toBeVisible();
  await entryRow.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('lab-dashboard')).toBeVisible();
  await expect(region).toBeFocused();
  await page.getByTestId('lab-race-link').first().focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('lab-race')).toBeVisible();
  await expect(region).toBeFocused();
  await raceReady(page);
  await page.waitForFunction(() => window.__gt3!.state()!.playing === true);
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(() => window.__gt3!.state()!.playing)).toBe(false);
});

for (const [w, h] of [
  [1600, 1000],
  [1280, 800],
] as const)
  test(`stills at ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await open(page);
    const lab = key(top());
    const sz = `${w}x${h}`;
    await still(page, join(shots, `lab-board-${sz}.png`), {
      surface: 'lab-leaderboard',
      row: 'Race gap',
    });
    await go(page, `#/lab/${lab}`);
    await still(page, join(shots, `lab-entry-${sz}.png`), {
      surface: 'lab-result',
      row: 'Watch scored race',
    });
    const tied = index().leaderboard.find((r) => r.tied)!;
    await go(page, `#/lab/${key(tied)}`);
    await still(page, join(shots, `lab-entry-tied-${sz}.png`), {
      surface: 'lab-result',
      row: /^Tied /,
    });
    const several = index().leaderboard.find((r) => r.submitted && r.jobs > 1)!;
    await go(page, `#/lab/${key(several)}`);
    await page.getByTestId('lab-training').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await still(page, join(shots, `lab-entry-two-jobs-${sz}.png`), {
      surface: 'lab-training',
      row: 'Job 2',
    });
    await go(page, `#/lab/${unsubmitted().lab_id}`);
    await still(page, join(shots, `lab-entry-not-submitted-${sz}.png`), {
      surface: 'lab-result',
      row: /Nothing was submitted/,
    });
    await go(page, '#/lab/reference');
    await still(page, join(shots, `lab-entry-reference-${sz}.png`), {
      surface: 'lab-result',
      row: 'no entry, measured the same way',
    });
    await go(page, `#/lab/${lab}/steps?step=3`);
    await still(page, join(shots, `lab-steps-${sz}.png`), {
      surface: 'lab-steps',
      row: 'join_lab',
    });
    await go(page, `#/lab/${lab}`);
    await page.getByTestId('lab-tracks').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await still(page, join(shots, `lab-entry-tracks-${sz}.png`), {
      surface: 'lab-tracks',
      row: 'Race gap by track',
    });
    await go(page, `#/lab/${lab}/race/${keptRace().run_id}?at=40`);
    await raceReady(page);
    await still(page, join(shots, `lab-race-${sz}.png`), { surface: 'lab-race', row: /ghost/ });
    await go(page, `#/lab/reference/race/${doc(reference()).replays[0]!.run_id}?at=12`);
    await raceReady(page);
    await expect.poll(() => page.evaluate(() => window.__gt3?.time())).toBeCloseTo(12, 1);
    await still(page, join(shots, `lab-race-poster-${sz}.png`), {
      surface: 'lab-race',
      row: /ghost/,
    });
  });
