/**
 * The lab page from disk with the network off (SPEC "The driver lab", The lab bundle, and
 * "Embedding"; BUILD Phase 11; DESIGN.md section 19): the race and the leaderboard first; an
 * entry's dashboard led by its scored race playing, the network against the standard driver's
 * ghost with the instinct beside it, then its KPI tiles and charts; its steps in the popup player;
 * the reference row's dashboard and an unsubmitted lab's; a scored race full size. Every view from
 * its hash; no request outside the bundle's folder; a hidden page pauses the replay and it stays
 * paused; 16:10 frames filled without scrolling the page; the keyboard alone reaches an entry, its
 * steps (Left and Right) and a replay.
 *
 * Reads the bundle `pnpm showcase:fixture` assembles in <repo>/.tmp/lab-fixture/ as `gt3 lab export`
 * lays one out: the built lab page (dist-showcase/lab.html) as index.html with only the files it
 * references, and fixtures/lab-1/data, which the real pipeline wrote (scripts/fixture-lab.ts). Stills
 * go to artifacts/screens/design-pass/ with GT3_SCREENS=1, otherwise to .tmp/web-screens/design-pass/.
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
const shots = shotsDir('design-pass');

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

const setVisibility = (page: Page, v: 'hidden' | 'visible') =>
  page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => state === 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, v);

test('the leaderboard is the first view, and nothing is asked for outside the folder', async ({
  page,
}) => {
  const { outside, errors } = await open(page);
  await expect(page.getByTestId('lab-board')).toBeVisible();
  const rows = page.getByTestId('lab-row');
  await expect(rows).toHaveCount(index().leaderboard.length);
  const ref = page.locator('[data-testid="lab-row"][data-kind="reference"]');
  await expect(ref).toContainText('no entry');
  await expect(ref.locator('.lab-ref-dot')).toBeVisible();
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
    // The demonstration flag is said on every view, so a direct link keeps it.
    await expect(page.getByTestId('lab-mast-demonstration'), hash || '(no hash)').toHaveText(
      'Scripted demonstration',
    );
  }
  // The step named in the hash is the current one, the player paused there.
  await page.goto(pathToFileURL(PAGE).href + `#/lab/${lab}/steps?step=3`);
  await expect(page.locator('[data-testid="lab-step"][data-current="true"]')).toHaveAttribute(
    'data-step',
    '3',
  );
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
});

test('a dashboard opens on its scored race, playing, the network against the ghost', async ({
  page,
}) => {
  await open(page, `#/lab/${key(top())}`);
  await raceReady(page);
  // It plays from its first frame, with no click.
  await page.waitForFunction(() => window.__gt3!.state()!.playing === true);
  const s = await page.evaluate(() => window.__gt3!.state()!);
  // The race's four cars are placed; the fifth, the ghost, is drawn and never placed.
  expect(s.cars).toHaveLength(5);
  expect(s.order.map((r) => r.car).sort()).toEqual([0, 1, 2, 3]);
  await expect(page.locator('.car-label.is-ghost')).toHaveCount(1);
  // The instinct beside it: its last layer, its outputs and the ghost's distance, following the clock.
  const hero = page.getByTestId('lab-hero');
  const last = doc(top()).network!.hidden.at(-1)!;
  await expect(hero.getByTestId('lab-instinct-layer').locator('.li-cell')).toHaveCount(last);
  await expect.poll(() => hero.locator('.li-out__v').first().textContent()).not.toBe('');
  await expect(hero.getByTestId('lab-ghost-gap')).toHaveText(
    /^(Standard driver [\d,]+ m (ahead|behind)|Level with the standard driver|The (network|standard driver) has (finished|retired))$/,
  );
  // Then the tiles and the charts; no paragraph anywhere on it.
  await expect(page.getByTestId('lab-kpis')).toBeVisible();
  await expect(page.getByTestId('lab-gap-chart')).toHaveCount(2);
  expect(await page.locator('.ds p').count()).toBe(0);
});

test('a scored race full size: the instinct, and the standard driver as a labelled ghost', async ({
  page,
}) => {
  const race = keptRace();
  await open(page, `#/lab/${key(top())}/race/${race.run_id}`);
  await raceReady(page);
  const s = await page.evaluate(() => window.__gt3!.state()!);
  expect(s.cars).toHaveLength(5);
  expect(s.order.map((r) => r.car).sort()).toEqual([0, 1, 2, 3]);
  await expect(page.getByTestId('race-ghost-label')).toHaveText('ghost');
  await expect(page.locator('.car-label.is-ghost')).toHaveCount(1);
  await expect(page.locator('.car-label.is-ghost')).toContainText('STD');
  // What the ghost is lives in its label's tooltip, and what the grid's colours mean in the
  // instinct's: the race holds balanced throughout.
  await expect(page.getByTestId('lab-ghost').locator('[data-tip]')).toHaveAttribute(
    'data-tip',
    /took no part in it/,
  );
  await expect(page.getByTestId('lab-instinct').locator('.li-k [data-tip]')).toHaveAttribute(
    'data-tip',
    /Balanced is held all race/,
  );
  const last = doc(top()).network!.hidden.at(-1)!;
  await expect(page.getByTestId('lab-instinct-layer').locator('.li-cell')).toHaveCount(last);
  // The place and gap beside it are the final result, named so.
  await expect(page.getByTestId('lab-race-outcome')).toContainText(/^Final result/);
  // The panel follows the stage's clock.
  await page.evaluate(() => {
    window.__gt3!.pause();
    window.__gt3!.seek(20);
  });
  await expect
    .poll(() =>
      page.getByTestId('lab-instinct-outputs').locator('.li-out__v').first().textContent(),
    )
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
  // The panel's figure says it short: "84 m ahead".
  await expect(page.locator('.li-ghost__v')).toHaveText(/^([\d,]+ m (ahead|behind)|Level)$/);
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
  await expect(page.getByTestId('lab-gap-none').first()).toHaveText('No finish');
  await go(page, `#/lab/${key(top())}`);
  const charts = page.getByTestId('lab-gap-chart');
  await expect(charts).toHaveCount(2);
  await expect(page.locator('[data-testid="lab-gap-row"] line')).toHaveCount(0);
  // A track's tooltip gives each median with its own count, and their difference as a
  // difference of medians.
  const t = doc(top()).tracks.findIndex(
    (x) => x.network.median_race_gap_pct !== null && x.vs_reference?.race_gap_pts != null,
  );
  expect(t).toBeGreaterThanOrEqual(0);
  await charts.first().locator('[data-testid="lab-gap-row"]').nth(t).hover();
  const tip = charts.first().getByTestId('chart-tip');
  await expect(tip).toBeVisible();
  await expect(tip).toContainText(/Network, n \d+/);
  await expect(tip).toContainText(/Committed instinct, n \d+/);
  await expect(tip).toContainText(/Difference of medians [+−]\d+\.\d\d pts/);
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
  await expect(page.getByTestId('lab-race-facts')).toContainText('Committed instinct');
});

test('a hidden page pauses the replay, and it does not resume by itself', async ({ page }) => {
  for (const hash of [`#/lab/${key(top())}/race/${keptRace().run_id}`, `#/lab/${key(top())}`]) {
    await open(page, hash);
    await raceReady(page);
    await page.waitForFunction(() => window.__gt3!.state()!.playing === true);
    await setVisibility(page, 'hidden');
    await expect.poll(() => page.evaluate(() => window.__gt3!.state()!.playing)).toBe(false);
    const t = await page.evaluate(() => window.__gt3!.time());
    await setVisibility(page, 'visible');
    await page.waitForTimeout(600);
    const after = await page.evaluate(() => window.__gt3!.state()!);
    expect(after.playing, hash).toBe(false);
    expect(after.t).toBeCloseTo(t, 3);
  }
});

test('the steps play on the session’s clock, and a hidden page pauses them', async ({ page }) => {
  await open(page, `#/lab/${key(top())}/steps`);
  const player = page.getByTestId('lab-steps-player');
  await expect(player).toBeVisible();
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'playing');
  // The list follows the clock: a later step becomes the current one by itself.
  const current = page.locator('[data-testid="lab-step"][data-current="true"]');
  const first = await current.getAttribute('data-step');
  await expect.poll(() => current.getAttribute('data-step'), { timeout: 30_000 }).not.toBe(first);
  await setVisibility(page, 'hidden');
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
  const t = await page.getByTestId('player-time').textContent();
  await setVisibility(page, 'visible');
  await page.waitForTimeout(600);
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
  expect(await page.getByTestId('player-time').textContent()).toBe(t);
  // The dashboard's race behind it is set aside while it is open, and comes back when it closes.
  await expect(page.getByTestId('lab-hero').getByTestId('race-stage')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(player).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`#/lab/${key(top())}$`));
  await expect(page.getByTestId('lab-hero').getByTestId('race-stage')).toHaveCount(1);
});

for (const [w, h] of [
  [1600, 1000],
  [1280, 800],
  [1440, 900],
  [992, 620],
  [736, 460],
] as const)
  test(`${w}x${h}: the page fills the frame and never scrolls; the race and its tiles are the first screen`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: w, height: h });
    await open(page);
    const lab = key(top());
    for (const hash of [
      '#/',
      `#/lab/${lab}`,
      `#/lab/${lab}/steps`,
      '#/lab/reference',
      `#/lab/${unsubmitted().lab_id}`,
    ]) {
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
    // The leaderboard is whole in the frame, every row of it, and the race and the board share
    // the stage: nothing under the board but the frame's edge.
    await go(page, '#/');
    await expect(page.getByTestId('lab-row').last()).toBeInViewport({ ratio: 1 });
    const under = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid="lab-row"]')];
      return window.innerHeight - rows.at(-1)!.getBoundingClientRect().bottom;
    });
    expect(under, 'room left under the board').toBeLessThan(h * 0.12);
    // A dashboard leads with its race, the way to watch it full size and its tiles, in the
    // first screen.
    await go(page, `#/lab/${lab}`);
    await expect(page.getByTestId('lab-hero')).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('lab-watch')).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('lab-kpis')).toBeInViewport({ ratio: 1 });
    await go(page, `#/lab/${unsubmitted().lab_id}`);
    await expect(page.getByTestId('lab-no-submission')).toBeInViewport({ ratio: 1 });
    await go(page, `#/lab/${lab}/race/${keptRace().run_id}`);
    await raceReady(page);
    const box = (await page.getByTestId('race-stage').boundingBox())!;
    expect(box.y).toBeGreaterThan(0);
    expect(box.y + box.height).toBeLessThanOrEqual(h);
    expect(box.x + box.width).toBeLessThanOrEqual(w);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(h);
    await expect(page.getByTestId('lab-instinct')).toBeInViewport();
  });

/**
 * Each board name as it shows: its text, whether it takes more than one line, whether its column
 * cuts it, and the tooltip its cell gives it.
 */
function boardNames(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="lab-row"] [data-col="entry"]')].map((c) => {
      const el = c.querySelector<HTMLElement>('.kt__head, .fs-ref')!;
      const name = el.classList.contains('fs-ref') ? el.firstChild!.textContent! : el.textContent;
      return {
        name,
        lines: Math.round(
          el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight),
        ),
        cut: el.scrollWidth > el.clientWidth + 0.5,
        title: c.querySelector('[title]')?.getAttribute('title') ?? null,
      };
    }),
  );
}

test('the post’s embed: every name on the board whole, on one line', async ({ page }) => {
  await page.setViewportSize({ width: 734, height: 458 });
  await open(page);
  const names = await boardNames(page);
  expect(names.length).toBe(index().leaderboard.length);
  for (const n of names) {
    expect(n.lines, n.name).toBe(1);
    expect(n.cut, n.name).toBe(false);
  }
});

test('the phone stage: names on one line, a cut one whole in its tooltip, and the dashboard is its race', async ({
  page,
}) => {
  await page.setViewportSize({ width: 327, height: 204 });
  await open(page);
  // A name is one line; where the figures leave it too little room it is cut, whole in its tooltip.
  for (const n of await boardNames(page)) {
    expect(n.lines, n.name).toBe(1);
    if (n.cut)
      expect(n.title ?? '', n.name).toMatch(
        new RegExp(`^${n.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      );
  }
  await expect(page.getByTestId('lab-row').last()).toBeInViewport({ ratio: 1 });
  await go(page, `#/lab/${key(top())}`);
  await raceReady(page);
  await expect(page.getByTestId('lab-hero')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(327);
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
  const tabTo = async (testId: string, max = 40) => {
    const sel = `[data-testid="${testId}"]`;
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
  const lab = await page.getByTestId('lab-dashboard').getAttribute('data-lab');
  // The steps open over it; Right and Left move the step, which the hash keeps.
  await tabTo('lab-tab-steps');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('lab-steps')).toBeVisible();
  await expect(page.getByTestId('player-close')).toBeFocused();
  const current = page.locator('[data-testid="lab-step"][data-current="true"]');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
  const k = Number(await current.getAttribute('data-step'));
  await expect(page).toHaveURL(new RegExp(`#/lab/${lab}/steps\\?step=${k}$`));
  await page.keyboard.press('ArrowRight');
  await expect(current).toHaveAttribute('data-step', String(k + 1));
  await page.keyboard.press('ArrowLeft');
  await expect(current).toHaveAttribute('data-step', String(k));
  // Escape closes it, back to the dashboard, the focus where it was.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('lab-steps')).toHaveCount(0);
  await expect(page.getByTestId('lab-tab-steps')).toBeFocused();
  await tabTo('lab-watch', 20);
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
  // Its steps from a click on the control: the player has the focus, the first Right is its own.
  await page.getByTestId('lab-tab-steps').click();
  await expect(page.getByTestId('lab-steps')).toBeVisible();
  await expect(page.getByTestId('player-close')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
  await expect(current).toHaveCount(1);
  await page.getByTestId('player-close').click();
  await expect(page.getByTestId('lab-steps')).toHaveCount(0);
  // A race from a click: the first Space pauses it.
  await page.getByTestId('lab-watch').click();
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
  await page.getByTestId('lab-watch').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('lab-race')).toBeVisible();
  await expect(region).toBeFocused();
  await raceReady(page);
  await page.waitForFunction(() => window.__gt3!.state()!.playing === true);
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(() => window.__gt3!.state()!.playing)).toBe(false);
});

for (const [w, h] of [
  [736, 460],
  [1600, 1000],
  [1280, 800],
  [327, 204],
] as const)
  test(`stills at ${w}x${h}: the board, a dashboard with its race playing, the steps`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: w, height: h });
    await open(page);
    const sz = `${w}x${h}`;
    await raceReady(page);
    await page.waitForTimeout(1500);
    await still(page, join(shots, `lab-board-${sz}.png`), {
      surface: 'lab-leaderboard',
      row: /GPT 6\.2 Astra/,
    });
    await go(page, `#/lab/${key(top())}`);
    await raceReady(page);
    await page.waitForFunction(() => window.__gt3!.state()!.playing === true);
    await page.waitForTimeout(2500);
    await still(page, join(shots, `lab-entry-${sz}.png`), {
      surface: 'lab-dashboard',
      row: /GPT 6\.2 Astra/,
    });
    await go(page, `#/lab/reference`);
    await raceReady(page);
    await page.waitForTimeout(2500);
    await still(page, join(shots, `lab-entry-reference-${sz}.png`), {
      surface: 'lab-dashboard',
      row: 'Committed instinct',
    });
    await go(page, `#/lab/${unsubmitted().lab_id}`);
    await still(page, join(shots, `lab-entry-not-submitted-${sz}.png`), {
      surface: 'lab-dashboard',
      row: 'Not submitted',
    });
    await go(page, `#/lab/${key(top())}/steps?step=2`);
    await still(page, join(shots, `lab-steps-${sz}.png`), {
      surface: 'lab-steps-player',
      row: 'join_lab',
    });
    if (w >= 1280) {
      // The charts under the tiles, scrolled to.
      await go(page, `#/lab/${key(index().leaderboard.find((r) => r.jobs > 1 && r.submitted)!)}`);
      await page.getByTestId('lab-charts').evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await still(page, join(shots, `lab-entry-charts-${sz}.png`), {
        surface: 'lab-charts',
        row: 'Training record',
      });
    }
    await go(page, `#/lab/${key(top())}/race/${keptRace().run_id}?at=40`);
    await raceReady(page);
    await still(page, join(shots, `lab-race-${sz}.png`), { surface: 'lab-race', row: /ghost/ });
  });
