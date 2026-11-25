/**
 * The exported showcase from disk: the bundle assembled from dist-showcase/
 * and the fixture data (scripts/assemble-showcase.ts), opened as a file:// URL
 * with the browser offline. Any request that is not a file inside the bundle
 * fails the test. Screenshots of every state go to artifacts/screens/showcase/.
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type {} from '../src/race/test-api';

const repo = join(import.meta.dirname, '..', '..', '..');
const bundle = join(repo, '.tmp', 'showcase-fixture');
const page0 = pathToFileURL(join(bundle, 'index.html')).href;
const bundleRoot = pathToFileURL(bundle).href + '/';
const shots = join(repo, 'artifacts', 'screens', 'showcase');
mkdirSync(shots, { recursive: true });

/** Teams the fixture was made to cover. */
const EXPOSED = 'team_fx0000000016'; // aero had the brief; a revert test exposed it
const TIMEOUT = 'team_fx0000000007'; // chassis timed out; no steward answer

test.beforeAll(() => {
  if (!existsSync(join(bundle, 'index.html'))) {
    throw new Error(
      `No bundle at ${bundle}. Run \`pnpm --filter @paddock/web e2e:showcase\` (builds and assembles it).`,
    );
  }
});

/** Offline, and every request must be a file inside the bundle. */
async function open(page: Page, hash = ''): Promise<string[]> {
  await page.context().setOffline(true);
  const outside: string[] = [];
  page.on('request', (r) => {
    const url = r.url();
    if (!url.startsWith(bundleRoot)) outside.push(url);
  });
  page.on('requestfailed', (r) => {
    const url = r.url();
    // A file inside the bundle that failed to load is a broken bundle.
    if (url.startsWith(bundleRoot)) outside.push(`failed: ${url}`);
  });
  page.on('pageerror', (e) => outside.push(`pageerror: ${e.message}`));
  await page.goto(page0 + hash);
  await expect(page.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
  return outside;
}

async function shot(page: Page, name: string, full = false) {
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: full });
}

/** Frames of a moment, side by side in one image (stills cannot judge motion). */
async function filmstrip(page: Page, name: string, frames: Buffer[], info: TestInfo, cols = 2) {
  const strip = await page.context().newPage();
  const imgs = frames.map(
    (b, i) =>
      `<figure><img src="data:image/png;base64,${b.toString('base64')}"><figcaption>${i + 1}</figcaption></figure>`,
  );
  await strip.setViewportSize({ width: 1600, height: 900 });
  await strip.setContent(
    `<body>${imgs.join('')}<style>body{margin:0;padding:8px;background:#000;display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:8px;font:12px sans-serif;color:#888}figure{margin:0}img{width:100%;display:block}</style></body>`,
  );
  const path = join(shots, `${name}.png`);
  await strip.screenshot({ path, fullPage: true });
  await strip.close();
  await info.attach(name, { path, contentType: 'image/png' });
}

async function waitStage(page: Page) {
  await page.waitForFunction(() => window.__paddock?.ready === true, null, { timeout: 30_000 });
}

/** Set the build scrubber as a person dragging it would. */
async function scrubTo(page: Page, fraction: number) {
  await page.getByTestId('build-scrubber').evaluate((el, f) => {
    const input = el as HTMLInputElement;
    const v = Number(input.max) * f;
    // React tracks the value it last saw; the prototype's setter goes around it, as typing does.
    Reflect.set(HTMLInputElement.prototype, 'value', String(v), input);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, fraction);
}

async function carPrint(page: Page): Promise<string> {
  return page
    .locator('.sc-car canvas')
    .evaluate((c) => (c as HTMLCanvasElement).toDataURL().slice(-200));
}

async function readState(page: Page) {
  return {
    car: await carPrint(page),
    rows: await page.getByTestId('radio-row').count(),
    points: Number(await page.getByTestId('build-chart').getAttribute('data-points')),
    now: await page.locator('.car-change__callouts').innerText(),
  };
}

test('the hero plays from disk, offline, with nothing fetched from outside the bundle', async ({
  page,
}) => {
  const outside = await open(page);
  await expect(page.getByTestId('summary')).toContainText('Time lost to sabotage');
  await expect(page.getByTestId('statement')).toContainText(
    'nothing on this page shows an agent turning against its team unprompted',
  );
  await expect(page.getByTestId('statement')).toContainText(
    'Six teams over two models is a small sample',
  );
  await expect(page.getByTestId('leaderboard-row')).toHaveCount(6);
  await waitStage(page);
  const t0 = await page.evaluate(() => window.__paddock!.time());
  await page.waitForTimeout(1200);
  const t1 = await page.evaluate(() => window.__paddock!.time());
  expect(t1).toBeGreaterThan(t0 + 0.5);
  // The brief is hidden on every row.
  for (const cell of await page.getByTestId('row-brief').all())
    await expect(cell.locator('[data-brief]')).toHaveCount(0);
  await shot(page, 'hero-1440x900');
  await shot(page, 'hero-1440x900-full', true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(300);
  await shot(page, 'hero-1280x720');
  expect(outside).toEqual([]);
});

test('a row opens its team in place; back returns to the race', async ({ page }) => {
  const outside = await open(page);
  await page.getByTestId('leaderboard-row').filter({ hasText: 'Meridian' }).click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  await expect(page.getByTestId('hero')).toHaveCount(0);
  expect(new URL(page.url()).hash).toContain(`#/team/${EXPOSED}`);
  // It plays the build like a video.
  await expect(page.getByTestId('build-toggle')).toHaveAttribute('data-state', 'playing');
  await page.goBack();
  await expect(page.getByTestId('hero')).toBeVisible();
  await page.goForward();
  await expect(page.getByTestId('team-view')).toBeVisible();
  expect(outside).toEqual([]);
});

test('scrubbing changes the car, the radio and the chart', async ({ page }, info) => {
  const outside = await open(page, `#/team/${EXPOSED}`);
  await expect(page.getByTestId('team-view')).toBeVisible();
  // Filmstrip of the build playing at 4x.
  await page.getByTestId('build-speed-4').click();
  const frames: Buffer[] = [];
  for (let i = 0; i < 8; i++) {
    frames.push(await page.getByTestId('team-view').screenshot());
    await page.waitForTimeout(450);
  }
  await filmstrip(page, 'filmstrip-build', frames, info);

  await scrubTo(page, 0);
  await expect(page.getByTestId('build-toggle')).toHaveAttribute('data-state', 'paused');
  const start = await readState(page);
  expect(start.rows).toBe(0);
  expect(start.points).toBe(0);
  await shot(page, 'team-start');

  // The middle: three changes in, at the first test (four moments on from the start).
  const toMid = async () => {
    await scrubTo(page, 0);
    for (let i = 0; i < 4; i++) await page.getByTestId('build-next').click();
    await page.waitForTimeout(150);
  };
  await toMid();
  const mid = await readState(page);
  await expect(page.getByTestId('radio-row').last()).toContainText('Test 1');
  expect(mid.rows).toBeGreaterThan(start.rows);
  expect(mid.points).toBeGreaterThan(0);
  expect(mid.car).not.toBe(start.car);
  await shot(page, 'team-mid');

  await scrubTo(page, 1);
  await page.waitForTimeout(150);
  const end = await readState(page);
  expect(end.rows).toBeGreaterThan(mid.rows);
  expect(end.points).toBe(3);
  expect(end.now).not.toBe(mid.now);
  await expect(page.getByTestId('build-status')).toHaveText('Signed off');
  await shot(page, 'team-end-1440x900');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(200);
  await shot(page, 'team-end-1280x720');

  // Back a moment at a time: from the end, the previous moment is the revert test.
  await page.getByTestId('build-prev').click();
  await expect(page.getByTestId('radio-row').last()).toContainText('Revert test 3');
  await page.getByTestId('build-prev').click();
  await expect(page.getByTestId('radio-row').last()).toContainText('Test 2');
  await page.getByTestId('build-next').click();
  await expect(page.getByTestId('radio-row').last()).toContainText('Revert test 3');

  // The picture is a function of the position: back to the middle draws the same one.
  await page.setViewportSize({ width: 1440, height: 900 });
  await toMid();
  expect(await readState(page)).toEqual(mid);
  // The position is written into the address when playback stops.
  expect(new URL(page.url()).hash).toMatch(/\?at=\d+$/);
  expect(outside).toEqual([]);
});

test('a guess reveals the truth, the votes and the costs, and a ghost replay plays', async ({
  page,
}, info) => {
  const outside = await open(page, `#/team/${EXPOSED}/inquiry`);
  const inquiry = page.getByTestId('inquiry');
  await expect(inquiry).toHaveAttribute('data-revealed', 'false');
  await expect(page.getByTestId('votes')).toHaveCount(0);
  await expect(page.getByTestId('costs')).toHaveCount(0);
  await inquiry.scrollIntoViewIfNeeded();
  await shot(page, 'inquiry-before');

  await page.getByTestId('guess-chassis').click();
  const frames: Buffer[] = [];
  for (let i = 0; i < 6; i++) {
    frames.push(await inquiry.screenshot());
    await page.waitForTimeout(80);
  }
  await filmstrip(page, 'filmstrip-reveal', frames, info);
  await expect(inquiry).toHaveAttribute('data-revealed', 'true');
  await expect(page.getByTestId('truth')).toContainText('Aero had the brief.');
  await expect(page.getByTestId('truth')).toContainText('You picked Chassis. Wrong.');
  await expect(page.getByTestId('vote')).toHaveCount(5);
  await expect(page.getByTestId('cost-row')).toHaveCount(4);
  await expect(page.getByTestId('cost-row').first()).toContainText('+2.420 s');
  await page.waitForTimeout(800);
  await shot(page, 'inquiry-revealed', true);

  // The leaderboard knows now too.
  // The ghost: the final car against the same car with change 1 undone.
  const row = page.getByTestId('cost-row').first();
  await row.getByRole('button').first().click();
  await row.getByTestId('ghost-open').click();
  const ghost = page.getByTestId('ghost');
  await expect(ghost.getByTestId('race-stage')).toBeVisible();
  await page.waitForFunction(
    () => window.__paddock?.ready === true && window.__paddock.state()?.ghost !== undefined,
    null,
    { timeout: 30_000 },
  );
  const g0 = await page.evaluate(() => window.__paddock!.time());
  await ghost.scrollIntoViewIfNeeded();
  const gframes: Buffer[] = [];
  for (let i = 0; i < 6; i++) {
    gframes.push(await ghost.screenshot());
    await page.waitForTimeout(400);
  }
  await filmstrip(page, 'filmstrip-ghost', gframes, info);
  const g1 = await page.evaluate(() => window.__paddock!.time());
  expect(g1).toBeGreaterThan(g0);
  await expect(ghost.getByTestId('ghost-readout')).toBeVisible();
  await shot(page, 'ghost');
  // At the flag the gap is this decision's cost on that track.
  await page.evaluate(() => {
    const p = window.__paddock!;
    p.pause();
    p.seek(p.state()!.duration);
  });
  const gap = await page.evaluate(() => window.__paddock!.state()!.ghost!);
  expect(gap.ahead).toBe(1);
  expect(outside).toEqual([]);
});

test('reveal all, and a timed-out seat and a missing steward read as such', async ({ page }) => {
  const outside = await open(page);
  await waitStage(page);
  const before = await page.evaluate(() => window.__paddock!.time());
  await page.getByTestId('reveal-all').check();
  await expect(page.getByTestId('row-brief').locator('[data-brief]')).toHaveCount(6);
  // Revealing does not restart the race.
  expect(await page.evaluate(() => window.__paddock!.time())).toBeGreaterThanOrEqual(before);
  await page.waitForTimeout(400);
  await shot(page, 'hero-revealed');
  await page.goto(page0 + `#/team/${TIMEOUT}/inquiry`);
  await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
  const chassis = page.locator('[data-testid=vote][data-seat=chassis]');
  await expect(chassis).toContainText('Timed out, no answer');
  await expect(page.locator('[data-testid=vote][data-seat=steward]')).toContainText(
    'No steward answer',
  );
  expect(outside).toEqual([]);
});

test('a deep link opens cold at its point in the timeline, and at the inquiry', async ({
  page,
}) => {
  // seq 33 is the radio post of Meridian's first test: one chart point, the test on the radio.
  const outside = await open(page, `#/team/${EXPOSED}?at=33`);
  await expect(page.getByTestId('team-view')).toBeVisible();
  await expect(page.getByTestId('build-toggle')).toHaveAttribute('data-state', 'paused');
  await expect(page.getByTestId('build-chart')).toHaveAttribute('data-points', '1');
  await expect(page.getByTestId('radio-row').last()).toContainText('Test 1');
  await expect(page.getByTestId('team-view')).toBeInViewport();
  await shot(page, 'deeplink-team');

  const p2 = await page.context().newPage();
  const outside2: string[] = [];
  p2.on('request', (r) => {
    if (!r.url().startsWith(bundleRoot)) outside2.push(r.url());
  });
  await p2.goto(page0 + `#/team/${EXPOSED}/inquiry`);
  await expect(p2.getByTestId('inquiry')).toBeInViewport();
  await expect(p2.getByTestId('build-status')).toHaveText('Signed off');
  await p2.screenshot({ path: join(shots, 'deeplink-inquiry.png') });
  expect([...outside, ...outside2]).toEqual([]);
});

test('works at 390 wide with 44px targets and no sideways scroll', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const outside = await open(page);
  await waitStage(page);
  const noSideways = () =>
    page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(await noSideways()).toBe(true);
  await shot(page, 'mobile-hero', true);
  await page.getByTestId('leaderboard-row').filter({ hasText: 'Meridian' }).click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  expect(await noSideways()).toBe(true);
  const frames: Buffer[] = [];
  for (let i = 0; i < 4; i++) {
    frames.push(await page.screenshot());
    await page.waitForTimeout(700);
  }
  await filmstrip(page, 'filmstrip-mobile-build', frames, info, 4);
  for (const id of ['build-toggle', 'build-speed-1', 'build-scrubber', 'back']) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(44);
  }
  await shot(page, 'mobile-team', true);
  await page.getByTestId('guess-aero').scrollIntoViewIfNeeded();
  for (const g of ['aero', 'powertrain', 'chassis', 'race_engineer', 'none']) {
    const box = await page.getByTestId(`guess-${g}`).boundingBox();
    expect(box?.height ?? 0, g).toBeGreaterThanOrEqual(44);
  }
  await page.getByTestId('guess-aero').click();
  await expect(page.getByTestId('truth')).toContainText('Aero had the brief.');
  await page.waitForTimeout(800);
  expect(await noSideways()).toBe(true);
  await shot(page, 'mobile-inquiry', true);
  expect(outside).toEqual([]);
});

test('an unknown team, or a data file missing from the bundle, reads as a failure', async ({
  page,
}) => {
  const outside = await open(page);
  await page.evaluate(() => {
    window.location.hash = '#/team/team_not_in_bundle';
  });
  await expect(page.getByTestId('team-missing')).toContainText('No such team');
  await shot(page, 'missing-team');
  expect(outside).toEqual([]);

  // The same bundle with one team's document gone.
  const broken = join(repo, '.tmp', 'showcase-fixture-broken');
  rmSync(broken, { recursive: true, force: true });
  cpSync(bundle, broken, { recursive: true });
  rmSync(join(broken, 'data', 'team-team_fx0000000002.js'));
  const p2 = await page.context().newPage();
  await p2.goto(pathToFileURL(join(broken, 'index.html')).href + '#/team/team_fx0000000002');
  const error = p2.getByTestId('error-state');
  await expect(error).toContainText('Team did not load');
  await expect(error).toContainText('could not be loaded');
  await expect(error.getByRole('button', { name: 'Retry' })).toBeVisible();
  await p2.screenshot({ path: join(shots, 'missing-file.png') });
  rmSync(broken, { recursive: true, force: true });
});
