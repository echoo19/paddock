/**
 * The showcase bundle made for embedding (SPEC "Embedding", BUILD Phase 11), from disk with the
 * network off: no request outside the bundle's folder; the leaderboard first and every view from its
 * hash; a hidden page pauses the replay and it stays paused; on a 16:10 frame (1600x1000, 1280x800,
 * and 1440x900) the race stage is whole in the first screen with no sideways scroll; a phone still
 * works; the keyboard alone reaches the leaderboard, a team and its drive.
 *
 * Reads the format 3 bundle with the five entries' labels (`pnpm showcase:fixture`). Stills go to
 * artifacts/screens/phase11/ with GT3_SCREENS=1, otherwise to .tmp/web-screens/phase11/.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Page } from '@playwright/test';
import type { Showcase, ShowcaseTeam } from '@gt3/shared';
import type {} from '../src/race/test-api';
import { shotsDir } from '../e2e/shots';
import { still } from '../e2e/capture';

const repo = join(import.meta.dirname, '..', '..', '..');
const B = join(repo, '.tmp', 'showcase-fixture-five');
const shots = shotsDir('phase11');
/** The hero's poster frame: the whole field strung through the first corner after the start. */
const HERO_POSTER_AT = 9;

function readData<T>(file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(B, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}
const index = () => readData<Showcase>('data/index.js');
function driven() {
  for (const row of index().teams) {
    const doc = readData<ShowcaseTeam>(row.document);
    if (doc.driving?.state === 'finished') return row;
  }
  throw new Error('no finished drive in the bundle');
}

test.beforeAll(() => {
  if (!existsSync(join(B, 'index.html')))
    throw new Error(`No bundle at ${B}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
});

async function open(page: Page, hash = ''): Promise<{ outside: string[]; errors: string[] }> {
  const root = pathToFileURL(B).href + '/';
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
  await page.goto(pathToFileURL(join(B, 'index.html')).href + hash);
  await expect(page.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
  return { outside, errors };
}

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    window.location.hash = h;
  }, hash);

async function stageReady(page: Page) {
  await expect(page.getByTestId('race-stage').first()).toHaveAttribute('data-ready', 'true', {
    timeout: 30_000,
  });
  await page.waitForFunction(() => window.__gt3?.ready === true);
}

test('nothing is asked for outside the folder, on every kind of view', async ({ page }) => {
  const { outside, errors } = await open(page);
  await stageReady(page);
  const team = driven().session_id;
  for (const [hash, id] of [
    [`#/team/${team}`, 'team-view'],
    [`#/team/${team}/drive`, 'drive-view'],
    [`#/team/${team}/inquiry`, 'team-view'],
    ['#/analysis', 'showcase'],
  ] as const) {
    await go(page, hash);
    await expect(page.getByTestId(id).first()).toBeVisible();
  }
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});

test('the leaderboard is the first view, and every view opens from its hash', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('hero')).toBeVisible();
  await expect(page.getByTestId('leaderboard')).toBeVisible();
  const team = driven().session_id;
  for (const [hash, id] of [
    ['#/', 'leaderboard'],
    [`#/team/${team}`, 'team-view'],
    [`#/team/${team}/drive`, 'drive-view'],
    [`#/team/${team}/agent/aero`, 'agent-public'],
    ['#/analysis', 'showcase'],
  ] as const) {
    await page.goto(pathToFileURL(join(B, 'index.html')).href + hash);
    await expect(page.getByTestId(id).first(), hash).toBeVisible();
  }
});

test('#/?at= opens the hero race paused at that moment, a poster frame', async ({ page }) => {
  await open(page, `#/?at=${HERO_POSTER_AT}`);
  await stageReady(page);
  await expect(page.getByTestId('leaderboard')).toBeVisible();
  const s = await page.evaluate(() => window.__gt3!.state()!);
  expect(s.playing).toBe(false);
  expect(s.t).toBeCloseTo(HERO_POSTER_AT, 1);
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__gt3!.time())).toBeCloseTo(HERO_POSTER_AT, 3);
  // Another moment from the hash opens the race there, still paused.
  await go(page, '#/?at=12');
  await expect.poll(() => page.evaluate(() => window.__gt3?.time())).toBeCloseTo(12, 1);
  expect(await page.evaluate(() => window.__gt3!.state()!.playing)).toBe(false);
  // The plain hash plays it.
  await page.goto(pathToFileURL(join(B, 'index.html')).href + '#/');
  await stageReady(page);
  await page.waitForFunction(() => window.__gt3!.state()!.playing === true);
});

test('a hidden page pauses the replay, and it does not resume by itself', async ({ page }) => {
  await open(page);
  await stageReady(page);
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
  await setVisibility('visible');
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.__gt3!.state()!.playing)).toBe(false);
});

for (const [w, h] of [
  [1600, 1000],
  [1280, 800],
  [1440, 900],
] as const)
  test(`${w}x${h}: the race is whole in the first screen, the leaderboard beside it`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: w, height: h });
    await open(page);
    await stageReady(page);
    const box = (await page.getByTestId('race-stage').boundingBox())!;
    // Full bleed: the race panel starts at the frame's top, with no masthead over it.
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, 'the stage ends inside the frame').toBeLessThanOrEqual(h);
    expect(box.x + box.width).toBeLessThanOrEqual(w);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page.getByTestId('leaderboard-row').first()).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(w);
    // The drive: its stage whole once the view has placed itself.
    await go(page, `#/team/${driven().session_id}/drive`);
    await stageReady(page);
    await page.waitForTimeout(200);
    const d = (await page.getByTestId('race-stage').boundingBox())!;
    expect(d.y).toBeGreaterThanOrEqual(0);
    expect(d.y + d.height, 'the drive stage ends inside the frame').toBeLessThanOrEqual(h);
    await expect(page.getByTestId('drive-panel')).toBeInViewport();
  });

for (const [w, h] of [
  [992, 620],
  [736, 460],
  [327, 204],
] as const)
  test(`${w}x${h}, the post's stages: the race plays with no input, the leaderboard beside it, nothing scrolls`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: w, height: h });
    await open(page);
    await stageReady(page);
    // The top embed takes no focus and no input: the race is already playing.
    await page.waitForFunction(() => window.__gt3!.state()!.playing === true);
    const t0 = await page.evaluate(() => window.__gt3!.time());
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => window.__gt3!.time())).toBeGreaterThan(t0);
    const m = await page.evaluate(() => ({
      sh: document.documentElement.scrollHeight,
      sw: document.documentElement.scrollWidth,
    }));
    expect(m.sh).toBeLessThanOrEqual(h);
    expect(m.sw).toBeLessThanOrEqual(w);
    const stage = (await page.getByTestId('race-stage').boundingBox())!;
    expect(stage.y + stage.height).toBeLessThanOrEqual(h);
    expect(stage.x + stage.width).toBeLessThanOrEqual(w);
    // Every racing row whole on the two stages; the top rows on the phone's.
    const rows = page.getByTestId('leaderboard-row');
    const whole = w < 400 ? 4 : await rows.count();
    for (let i = 0; i < whole; i++) await expect(rows.nth(i)).toBeInViewport({ ratio: 1 });
    // No car, no code and no number on a row.
    await expect(page.locator('.sc-row__car, .sc-row__code, .sc-row__num')).toHaveCount(0);
  });

test('a phone still works: no sideways page scroll, the race and its leaderboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await stageReady(page);
  await expect(page.getByTestId('race-stage')).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.getByTestId('leaderboard-row').first()).toBeAttached();
});

test('the keyboard alone reaches the leaderboard, a team and its drive', async ({ page }) => {
  await open(page);
  const team = driven().session_id;
  const tabTo = async (pred: string, max = 80) => {
    for (let i = 0; i < max; i++) {
      await page.keyboard.press('Tab');
      if (await page.evaluate((sel) => !!document.activeElement?.matches(sel), pred)) return;
    }
    throw new Error(`Tab never reached ${pred}`);
  };
  await tabTo(`[data-testid="leaderboard-row"][data-team="${team}"]`);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('team-view')).toBeAttached();
  // A row to start with opens the replay at its moment; Escape closes it, back on the dashboard.
  if (await page.getByTestId('build-player').count()) await page.keyboard.press('Escape');
  await expect(page.getByTestId('team-view')).toBeVisible();
  await tabTo('[data-testid="drive-link"]', 200);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('drive-view')).toBeVisible();
  await stageReady(page);
});

for (const [w, h] of [
  [1600, 1000],
  [1280, 800],
] as const)
  test(`stills at ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await open(page);
    await stageReady(page);
    const sz = `${w}x${h}`;
    await still(page, join(shots, `showcase-leaderboard-${sz}.png`), {
      surface: 'leaderboard',
      row: 'Best lap',
    });
    await go(page, `#/?at=${HERO_POSTER_AT}`);
    await expect
      .poll(() => page.evaluate(() => window.__gt3?.time()))
      .toBeCloseTo(HERO_POSTER_AT, 1);
    await still(page, join(shots, `showcase-hero-poster-${sz}.png`), {
      surface: 'hero',
      row: 'Best lap',
    });
    await go(page, `#/team/${driven().session_id}/drive`);
    await stageReady(page);
    await still(page, join(shots, `showcase-drive-${sz}.png`), {
      surface: 'drive-panel',
      row: 'The instinct',
    });
  });
