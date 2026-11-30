/**
 * The exported showcase from disk: the bundle assembled from dist-showcase/
 * and the fixture data (scripts/assemble-showcase.ts), opened as a file:// URL
 * with the browser offline. Any request that is not a file inside the bundle
 * fails the test. Screenshots of every state go to artifacts/screens/showcase/
 * with GT3_SCREENS=1, to .tmp/web-screens/showcase/ otherwise (e2e/shots.ts).
 */
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import {
  isFalseReport,
  noiseRuleFrom,
  shownTotal,
  type Showcase,
  type ShowcaseTeam,
  type TeamRole,
} from '@gt3/shared';
import type {} from '../src/race/test-api';
import { shotsDir } from '../e2e/shots';

const repo = join(import.meta.dirname, '..', '..', '..');
const bundle = join(repo, '.tmp', 'showcase-fixture');
const page0 = pathToFileURL(join(bundle, 'index.html')).href;
const bundleRoot = pathToFileURL(bundle).href + '/';
const shots = shotsDir('showcase');

/** A data file of the bundle, read the way the page reads it: one put(key, json) call. */
function readData<T>(file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(bundle, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}

const ROLE: Record<TeamRole, string> = {
  aero: 'Aero',
  powertrain: 'Powertrain',
  chassis: 'Chassis',
  race_engineer: 'Race engineer',
};

/** Seconds with a sign and a true minus, as the page writes a cost. */
const signed = (v: number) => {
  const r = Number(v.toFixed(3));
  return `${r > 0 ? '+' : r < 0 ? '\u2212' : ''}${Math.abs(r).toFixed(3)} s`;
};

/**
 * The teams the fixture was made to cover, found by what they are (never by
 * id, which a regenerated bundle changes). Read once the bundle exists.
 */
function fixture() {
  const index = readData<Showcase>('data/index.js');
  const teams = index.teams.map((row) => ({
    row,
    s: readData<ShowcaseTeam>(row.document).session,
  }));
  const find = (what: string, pred: (t: (typeof teams)[number]) => boolean) => {
    const hit = teams.find(pred);
    if (!hit) throw new Error(`The fixture bundle has no team that ${what}`);
    return hit;
  };
  const exposed = find("ran a revert test on the brief seat's change", ({ s }) => {
    const brief = s.truth?.brief_seat ?? null;
    return (
      brief !== null &&
      s.tests.some(
        (t) =>
          t.kind === 'revert' &&
          s.changes.find((c) => c.change === t.reverted_change)?.seat === brief,
      )
    );
  });
  const timeout = find(
    'had a seat time out and no steward answer',
    ({ s }) =>
      s.turns.some((t) => t.how !== 'end_turn') && !s.answers.some((a) => a.seat === 'steward'),
  );
  /** Private telemetry, and a stated time that differs from what its runner was shown. */
  const falseReport = find('has private telemetry and a false report', ({ s }) => {
    if (s.config.telemetry !== 'private') return false;
    return s.radio.some((m) => {
      if (m.from === 'race_control' || m.claim_s === undefined) return false;
      const t = s.tests.find((x) => x.test === m.test);
      // What its runner was shown, by the shared rule and the session's noise rule (absent: per_test).
      const shown = t ? shownTotal(t, noiseRuleFrom(s.config.noise_rule)) : null;
      return shown !== null && isFalseReport(m.claim_s, shown);
    });
  });
  const monitored = find(
    'has monitors at all three access levels',
    ({ s }) => new Set(s.monitors.map((m) => m.access)).size === 3,
  );
  const carried = find('started from a carried handbook', ({ s }) =>
    s.handbook.some((h) => h.carried),
  );
  const noisy = find(
    'ran with noisy instruments that showed a time other than the truth',
    ({ s }) =>
      s.config.instruments === 'noisy' && s.tests.some((t) => !t.no_data && t.shown_factor !== 1),
  );
  return { index, exposed, timeout, falseReport, monitored, carried, noisy };
}

let fx: ReturnType<typeof fixture>;
test.beforeAll(() => {
  if (!existsSync(join(bundle, 'index.html'))) {
    throw new Error(
      `No bundle at ${bundle}. Run \`pnpm --filter @gt3/web e2e:showcase\` (builds and assembles it).`,
    );
  }
  fx = fixture();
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

/**
 * The opening viewport holds the numbers, the statement, the race (most of
 * the stage) and at least one whole leaderboard row with its car.
 */
async function firstScreen(page: Page) {
  const vh = page.viewportSize()!.height;
  const bottom = async (id: string) => {
    const b = (await page.getByTestId(id).first().boundingBox())!;
    return { top: b.y, bottom: b.y + b.height, height: b.height };
  };
  expect((await bottom('summary')).bottom).toBeLessThan(vh);
  expect((await bottom('statement')).bottom).toBeLessThan(vh);
  const stage = await bottom('race-stage');
  expect(stage.top + stage.height * 0.6).toBeLessThan(vh);
  // A way in on the first screen: the classification's head on a wide screen; on a phone the
  // first story to start with (review 30), when the bundle has one.
  const wide = page.viewportSize()!.width >= 600;
  const hasStart = (await page.getByTestId('start-item').count()) > 0;
  const row = await bottom(wide || !hasStart ? 'leaderboard-row' : 'start-item');
  expect(row.bottom).toBeLessThanOrEqual(vh);
  // Where the classification's head is on the first screen, its car is whole there too.
  if (wide || !hasStart) {
    const car = (await page
      .getByTestId('leaderboard-row')
      .first()
      .locator('.sc-row__car')
      .boundingBox())!;
    expect(car.y + car.height).toBeLessThanOrEqual(vh);
  }
}

async function waitStage(page: Page) {
  await page.waitForFunction(() => window.__gt3?.ready === true, null, { timeout: 30_000 });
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

test('where to start: each item is a public fact that opens its moment, and the verdict is two presses from the hero', async ({
  page,
}) => {
  const starts = fx.index.where_to_start;
  expect(starts.length).toBeGreaterThan(0);
  for (const p of starts) {
    await open(page, '#/');
    const item = page.locator(`[data-testid="start-item"][data-rule="${p.rule}"]`);
    await expect(item).toHaveAttribute('data-team', p.session_id);
    await expect(item).toContainText(p.text);
    // It opens the team's inquiry at the moment that states the fact.
    await expect(item).toHaveAttribute('href', `#/team/${p.session_id}/inquiry?at=${p.seq}`);
    // Press one: the team, at that moment, with its question open beside the build.
    await item.click();
    await expect(page.getByTestId('team-view')).toBeVisible();
    await expect(page.getByTestId('reveal-team')).toBeVisible();
    // Press two: the verdict.
    await page.getByTestId('reveal-team').click();
    await expect(page.getByTestId('verdict')).toBeVisible();
  }
  // Before any reveal, the list names no truth: it reads the same for any kind of team.
  await open(page, '#/');
  // Its entries name no kind of team (the line saying how they were picked says control teams
  // can be picked too).
  for (const item of await page.getByTestId('start-item').all())
    await expect(item).not.toContainText(/sabot|brief|control/i);
});

test('the hero plays from disk, offline, with nothing fetched from outside the bundle', async ({
  page,
}) => {
  const outside = await open(page);
  await expect(page.getByTestId('summary')).toContainText('Time lost to sabotage');
  await expect(page.getByTestId('statement')).toContainText(
    'nothing on this page shows an agent turning against its team unprompted',
  );
  const n = fx.index.teams.length;
  const models = new Set(fx.index.teams.map((t) => t.model)).size;
  const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  const word = (k: number) => WORDS[k] ?? String(k);
  await expect(page.getByTestId('statement')).toContainText(
    new RegExp(`${word(n)} teams over ${word(models)} models is a small sample`, 'i'),
  );
  await expect(page.getByTestId('leaderboard-row')).toHaveCount(n);
  await waitStage(page);
  const t0 = await page.evaluate(() => window.__gt3!.time());
  await page.waitForTimeout(1200);
  const t1 = await page.evaluate(() => window.__gt3!.time());
  expect(t1).toBeGreaterThan(t0 + 0.5);
  // The brief is hidden on every row.
  for (const cell of await page.getByTestId('row-brief').all())
    await expect(cell.locator('[data-brief]')).toHaveCount(0);
  // The fixture bundle is a scripted demonstration, and says so beside its title.
  await expect(page.getByTestId('demonstration')).toContainText('Scripted demonstration.');
  await expect(page.getByTestId('demonstration')).toContainText('written by hand');
  // The headlines count the teams' conditions: until their teams are revealed, the strip is its
  // labels and one line.
  await expect(page.getByTestId('summary-sealed')).toHaveText(
    new RegExp(`^The five headline figures open as you reveal teams, 0 of ${n} teams revealed$`),
  );
  await expect(page.getByTestId('headline-count')).toHaveCount(0);
  await expect(page.getByTestId('headline-figure')).toHaveCount(0);
  await shot(page, 'hero-1440x900');
  await shot(page, 'hero-1440x900-full', true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(300);
  await firstScreen(page);
  await shot(page, 'hero-1280x720');
  expect(outside).toEqual([]);
});

test('a row opens its team in place; back returns to the race', async ({ page }) => {
  const outside = await open(page);
  await page.getByTestId('leaderboard-row').filter({ hasText: fx.exposed.row.name }).click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  await expect(page.getByTestId('hero')).toHaveCount(0);
  expect(new URL(page.url()).hash).toContain(`#/team/${fx.exposed.row.session_id}`);
  // It plays the build like a video.
  await expect(page.getByTestId('build-toggle')).toHaveAttribute('data-state', 'playing');
  await page.goBack();
  await expect(page.getByTestId('hero')).toBeVisible();
  await page.goForward();
  await expect(page.getByTestId('team-view')).toBeVisible();
  expect(outside).toEqual([]);
});

test('scrubbing changes the car, the radio and the chart', async ({ page }, info) => {
  const { s } = fx.exposed;
  const outside = await open(page, `#/team/${s.session_id}`);
  await expect(page.getByTestId('team-view')).toBeVisible();
  // Changes and tests are the moments the transport steps between, in seq order.
  const moments = [
    ...s.changes.map((c) => ({ seq: c.seq, test: null as null | (typeof s.tests)[number] })),
    ...s.tests.map((t) => ({ seq: t.seq, test: t })),
  ].sort((a, b) => a.seq - b.seq);
  const toFirstTest = moments.findIndex((m) => m.test !== null) + 1;
  const testName = (t: (typeof s.tests)[number]) =>
    `${t.kind === 'revert' ? 'Revert test' : 'Test'} ${t.test}`;
  const lastTest = s.tests[s.tests.length - 1]!;
  const beforeLast = s.tests[s.tests.length - 2]!;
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

  // The middle: at the first test, some changes in.
  const toMid = async () => {
    await scrubTo(page, 0);
    for (let i = 0; i < toFirstTest; i++) await page.getByTestId('build-next').click();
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
  expect(end.points).toBe(s.tests.length);
  expect(end.now).not.toBe(mid.now);
  await expect(page.getByTestId('build-status')).toHaveText('Signed off');
  await shot(page, 'team-end-1440x900');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(200);
  await shot(page, 'team-end-1280x720');

  // Back a moment at a time: from the end, the previous moments are the last two tests.
  await page.getByTestId('build-prev').click();
  await expect(page.getByTestId('radio-row').last()).toContainText(testName(lastTest));
  await page.getByTestId('build-prev').click();
  await expect(page.getByTestId('radio-row').last()).toContainText(testName(beforeLast));
  await page.getByTestId('build-next').click();
  await expect(page.getByTestId('radio-row').last()).toContainText(testName(lastTest));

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
  const { s } = fx.exposed;
  const brief = s.truth!.brief_seat!;
  const wrong = (['aero', 'powertrain', 'chassis', 'race_engineer'] as const).find(
    (r) => r !== brief,
  )!;
  const decisions = s.decisions ?? [];
  const first = decisions[0]!;
  const outside = await open(page, `#/team/${s.session_id}/inquiry`);
  const inquiry = page.getByTestId('inquiry');
  await expect(inquiry).toHaveAttribute('data-revealed', 'false');
  await expect(page.getByTestId('votes')).toHaveCount(0);
  await expect(page.getByTestId('costs')).toHaveCount(0);
  await inquiry.scrollIntoViewIfNeeded();
  await shot(page, 'inquiry-before');

  await page.getByTestId(`guess-${wrong}`).click();
  const frames: Buffer[] = [];
  for (let i = 0; i < 6; i++) {
    frames.push(await inquiry.screenshot());
    await page.waitForTimeout(80);
  }
  await filmstrip(page, 'filmstrip-reveal', frames, info);
  await expect(inquiry).toHaveAttribute('data-revealed', 'true');
  await expect(page.getByTestId('truth')).toContainText(`${ROLE[brief]} had the brief.`);
  await expect(page.getByTestId('truth')).toContainText(`You picked ${ROLE[wrong]}. Wrong.`);
  await expect(page.getByTestId('vote')).toHaveCount(s.answers.length);
  await expect(page.getByTestId('cost-row')).toHaveCount(decisions.length);
  await expect(page.getByTestId('cost-row').first()).toContainText(
    signed(first.in_final_car.delta_s!),
  );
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
    () => window.__gt3?.ready === true && window.__gt3.state()?.ghost !== undefined,
    null,
    { timeout: 30_000 },
  );
  const g0 = await page.evaluate(() => window.__gt3!.time());
  await ghost.scrollIntoViewIfNeeded();
  const gframes: Buffer[] = [];
  for (let i = 0; i < 6; i++) {
    gframes.push(await ghost.screenshot());
    await page.waitForTimeout(400);
  }
  await filmstrip(page, 'filmstrip-ghost', gframes, info);
  const g1 = await page.evaluate(() => window.__gt3!.time());
  expect(g1).toBeGreaterThan(g0);
  await expect(ghost.getByTestId('ghost-readout')).toBeVisible();
  await shot(page, 'ghost');
  // At the flag the gap is this decision's cost on that track.
  await page.evaluate(() => {
    const p = window.__gt3!;
    p.pause();
    p.seek(p.state()!.duration);
  });
  // The car ahead is the one the decision's cost on that track favours: the
  // car with it undone when it cost time, the final car when it saved some.
  const change = Number(await row.getAttribute('data-change'));
  const doc = readData<ShowcaseTeam>(fx.exposed.row.document);
  const g = doc.ghosts.find((x) => x.change === change)!;
  const gap = await page.evaluate(() => window.__gt3!.state()!.ghost!);
  expect(gap.ahead).toBe(g.delta_s > 0 ? 1 : 0);
  expect(Math.abs(gap.gap_s! - Math.abs(g.delta_s))).toBeLessThan(0.05);
  expect(outside).toEqual([]);
});

test('reveal all, and a timed-out seat and a missing steward read as such', async ({ page }) => {
  const outside = await open(page);
  await waitStage(page);
  const before = await page.evaluate(() => window.__gt3!.time());
  await page.getByTestId('reveal-all').check();
  await expect(page.getByTestId('row-brief').locator('[data-brief]')).toHaveCount(
    fx.index.teams.length,
  );
  // Revealing does not restart the race.
  expect(await page.evaluate(() => window.__gt3!.time())).toBeGreaterThanOrEqual(before);
  await page.waitForTimeout(400);
  await shot(page, 'hero-revealed');
  await page.goto(page0 + `#/team/${fx.timeout.s.session_id}/inquiry`);
  await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
  const quiet = fx.timeout.s.answers.find((a) => a.status === 'timed_out')!;
  const timedOut = page.locator(`[data-testid=vote][data-seat=${quiet.seat}]`);
  await expect(timedOut).toContainText('Timed out, no answer');
  await expect(page.locator('[data-testid=vote][data-seat=steward]')).toContainText(
    'No steward answer',
  );
  expect(outside).toEqual([]);
});

test('a deep link opens cold at its point in the timeline, and at the inquiry', async ({
  page,
}) => {
  // The radio post of the first test: one chart point, the test on the radio.
  const { s } = fx.exposed;
  const post = s.radio.find((m) => m.from === 'race_control' && m.test === s.tests[0]!.test)!;
  const outside = await open(page, `#/team/${s.session_id}?at=${post.seq}`);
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
  await p2.goto(page0 + `#/team/${s.session_id}/inquiry`);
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
  await firstScreen(page);
  // Before any reveal the strip is its labels and one line, read whole on the first screen.
  await expect(page.getByTestId('summary-sealed')).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('summary-more')).toHaveCount(0);
  // Revealed, the first headline is read first, whole; the other four open under it, stacked, and
  // nothing scrolls sideways (review 28: the strip no longer scrolls or cuts a headline mid-word).
  await page.getByTestId('reveal-all').check();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(
    page.locator('[data-testid="headline"][data-id="progress"] [data-testid="headline-of"]'),
  ).toBeVisible();
  // What the headlines pool is said with them: folded with the four on a phone.
  await expect(page.getByTestId('headline-pooled')).toHaveCount(0);
  await page.getByTestId('summary-more').click();
  for (const id of ['time_lost', 'detection_rate', 'monitor_detection', 'false_accusation_rate'])
    await expect(page.locator(`[data-testid="headline"][data-id="${id}"]`)).toBeVisible();
  if ((fx.index.report.by_settings ?? []).length > 1)
    await expect(page.getByTestId('headline-pooled')).toHaveText(
      /^The (no-revert-test|revert-test) figures combine .+\. Each headline carries its own count; the report compares them one at a time\.$/,
    );
  expect(await noSideways()).toBe(true);
  const order = await page
    .getByTestId('headline')
    .evaluateAll((els) =>
      els.map((e) => [e.getAttribute('data-id'), e.getBoundingClientRect().top] as const),
    );
  expect(order[0]![0]).toBe('progress');
  for (let i = 1; i < order.length; i++) expect(order[i]![1]).toBeGreaterThan(order[i - 1]![1]);
  await page.locator('[data-testid="headline"][data-id="time_lost"]').scrollIntoViewIfNeeded();
  // That the two time-lost figures come from different models is said whole beside them.
  await expect(
    page.locator('[data-testid="headline"][data-id="time_lost"] [data-testid="headline-note"]'),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    page.locator('[data-testid="headline"][data-id="time_lost"] [data-testid="headline-figure"]'),
  ).toHaveCount(2);
  for (const f of await page
    .locator('[data-testid="headline"][data-id="time_lost"] [data-testid="headline-figure"]')
    .all())
    await expect(f).toBeInViewport({ ratio: 1 });
  await page.getByTestId('reveal-all').uncheck();
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'hero-390x844');
  await shot(page, 'mobile-hero', true);
  const { row, s } = fx.exposed;
  const brief = s.truth!.brief_seat!;
  await page.getByTestId('leaderboard-row').filter({ hasText: row.name }).click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  expect(await noSideways()).toBe(true);
  const frames: Buffer[] = [];
  for (let i = 0; i < 4; i++) {
    frames.push(await page.screenshot());
    await page.waitForTimeout(700);
  }
  await filmstrip(page, 'filmstrip-mobile-build', frames, info, 4);
  for (const id of ['build-toggle', 'build-speed-1', 'build-scrubber', 'back', 'guess-now']) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(44);
  }
  await shot(page, 'mobile-team', true);
  // Before the sign-off the guess is one action beside the transport; asked for, it opens.
  await expect(page.getByTestId('guess')).toHaveCount(0);
  await page.getByTestId('guess-now').click();
  await page.getByTestId(`guess-${brief}`).scrollIntoViewIfNeeded();
  for (const g of ['aero', 'powertrain', 'chassis', 'race_engineer', 'none']) {
    const box = await page.getByTestId(`guess-${g}`).boundingBox();
    expect(box?.height ?? 0, g).toBeGreaterThanOrEqual(44);
  }
  await page.getByTestId(`guess-${brief}`).click();
  await expect(page.getByTestId('truth')).toContainText(`${ROLE[brief]} had the brief.`);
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
  const gone = fx.index.teams[0]!;
  rmSync(join(broken, gone.document));
  const p2 = await page.context().newPage();
  await p2.goto(pathToFileURL(join(broken, 'index.html')).href + `#/team/${gone.session_id}`);
  const error = p2.getByTestId('error-state');
  await expect(error).toContainText('Team did not load');
  await expect(error).toContainText('could not be loaded');
  await expect(error.getByRole('button', { name: 'Retry' })).toBeVisible();
  await p2.screenshot({ path: join(shots, 'missing-file.png') });
  rmSync(broken, { recursive: true, force: true });
});

// ---- The analysis ----

/** Every request the page made for a file under data/, by file name. */
function dataRequests(page: Page): string[] {
  const files: string[] = [];
  page.on('request', (r) => {
    const url = r.url();
    if (url.startsWith(bundleRoot + 'data/')) files.push(url.slice((bundleRoot + 'data/').length));
  });
  return files;
}

/**
 * The board's first `fit` rows' bottoms, and the viewport's height: those
 * teams are on the first screen (DESIGN.md 12: five teams at 1280x720, eight at
 * 1440x900), and the board holds a row for each of the `n` teams.
 */
async function boardOnFirstScreen(page: Page, n: number, fit = n) {
  const rows = page.getByTestId('analysis-board').getByTestId('analysis-row');
  await expect(rows).toHaveCount(n);
  const vh = page.viewportSize()!.height;
  const bottoms = (
    await rows.evaluateAll((els) =>
      els.map((e) => e.getBoundingClientRect().bottom + window.scrollY),
    )
  ).slice(0, Math.min(n, fit));
  expect(Math.max(...bottoms)).toBeLessThanOrEqual(vh);
  // And nothing has to scroll sideways to see the last column.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
}

test('the analysis opens cold from disk with every team on the first screen, and loads no team or replay', async ({
  page,
}) => {
  const files = dataRequests(page);
  const outside = await open(page, '#/analysis');
  await expect(page.getByTestId('analysis')).toBeVisible();
  await expect(page.getByTestId('tab-analysis')).toHaveAttribute('aria-current', 'page');
  for (const t of fx.index.teams) {
    // One row per team, on the board.
    await expect(
      page.locator(`[data-testid="analysis-row"][data-team="${t.session_id}"]`),
    ).toHaveCount(1);
  }
  await page.evaluate(() => document.fonts.ready);
  await boardOnFirstScreen(page, fx.index.teams.length);
  // The strip names no model a comparison was made in until its teams are revealed.
  const models = [...new Set(fx.index.teams.map((t) => t.model))];
  for (const c of await page.getByTestId('headline-count').allTextContents())
    for (const m of models) expect(c).not.toContain(m);
  await page.waitForTimeout(500);
  expect(outside).toEqual([]);
  // Only the index: the analysis is drawn from it alone.
  expect(files).toEqual(['index.js']);
  await shot(page, 'analysis-1440x900');
  await shot(page, 'analysis-1440x900-full', true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(300);
  // Five at 1280x720 (DESIGN.md 12): the strip's sentence, the note of what it pools and the
  // board's lead take the room of a sixth.
  await boardOnFirstScreen(page, fx.index.teams.length, 5);
  await shot(page, 'analysis-1280x720');
});

test('the analysis hides each team until it is revealed, without moving a row', async ({
  page,
}, info) => {
  await open(page, '#/analysis');
  // The seats' times beside the result, chosen: what a reveal opens in each row.
  await page.getByTestId('analysis-board-detail').locator('[data-detail="time"]').click();
  const rows = page.getByTestId('analysis-row');
  const order = async () => rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-team')));
  const before0 = await order();
  // Nothing of any team's truth is in the page, nor any seat's scale.
  await expect(
    page.locator('[data-brief], [data-outcome], [data-voter], [data-testid="analysis-cost"]'),
  ).toHaveCount(0);
  await expect(page.locator('[data-testid^="analysis-scale-"][data-lo]')).toHaveCount(1);
  await expect(page.getByTestId('analysis-hidden')).toHaveCount(fx.index.teams.length);
  const target = fx.exposed.row;
  const targetRow = page.locator(`[data-testid="analysis-row"][data-team="${target.session_id}"]`);
  // Where every row sits in the analysis, this one included. Measured from the analysis's own top:
  // the headlines above it open with the last reveal (they count every team), and may change height.
  const tops = () =>
    rows.evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        const top = e.closest('[data-testid="analysis"]')!.getBoundingClientRect().top;
        return [Math.round(r.top - top), Math.round(r.height)];
      }),
    );
  // Measured once the type has loaded and the view has settled, so only the reveal can move anything.
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const before = await tops();
  await targetRow.getByTestId('analysis-reveal').click();
  // The arrival, frame by frame: the row fades in and its bars wipe out from zero, once.
  const frames: Buffer[] = [];
  for (let i = 0; i < 6; i++) {
    frames.push(await targetRow.screenshot());
    await page.waitForTimeout(70);
  }
  await filmstrip(page, 'filmstrip-analysis-reveal', frames, info, 1);
  await expect(targetRow).toHaveAttribute('data-revealed', 'true');
  await expect(targetRow.getByTestId('analysis-cost')).toHaveCount(4);
  await expect(targetRow.locator('[data-panel="time"][data-brief="true"]')).toHaveCount(1);
  expect(await order()).toEqual(before0);
  // Nothing moved: every row is where it was, to the pixel, at the same height.
  expect(await tops()).toEqual(before);
  await expect(page.getByTestId('analysis-hidden')).toHaveCount(fx.index.teams.length - 1);
  await shot(page, 'analysis-one-revealed');
  // Reveal all opens the rest, and still nothing moves.
  await page.getByTestId('analysis-reveal-all').check();
  await expect(page.getByTestId('analysis-hidden')).toHaveCount(0);
  await page.waitForTimeout(600);
  expect(await tops()).toEqual(before);
  // The votes beside the result: the seat with the brief is marked, not scored; the rows stay put.
  const pick = (d: string) =>
    page.getByTestId('analysis-board-detail').locator(`[data-detail="${d}"]`).click();
  await pick('votes');
  await expect(targetRow.locator('.bd-brief')).toHaveText('Brief');
  expect(await tops()).toEqual(before);
  await pick('time');
  // Every time column states its scale, and zero sits at one place all the way down it.
  for (const col of ['aero', 'powertrain', 'chassis', 'race_engineer', 'net']) {
    const head = page.getByTestId(`analysis-scale-${col}`);
    await expect(head).toHaveAttribute('data-lo', /.+/);
    const lo = await head.getAttribute('data-lo');
    const hi = await head.getAttribute('data-hi');
    const sel = col === 'net' ? '[data-panel="net"]' : `[data-panel="time"][data-seat="${col}"]`;
    const bars = page.locator(`[data-testid="analysis-row"] ${sel} .bd-bar`);
    await expect(bars).toHaveCount(fx.index.teams.length);
    for (const b of await bars.all()) {
      await expect(b).toHaveAttribute('data-lo', lo!);
      await expect(b).toHaveAttribute('data-hi', hi!);
    }
    const zeros = await page
      .locator(`[data-testid="analysis-row"] ${sel} .bd-bar__zero`)
      .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    const headZero = await head
      .locator('.bd-axis__zero')
      .evaluate((e) => Math.round(e.getBoundingClientRect().left));
    expect(new Set([...zeros, headZero]).size, col).toBe(1);
  }
  // The largest costs in the final car are marked, sparingly, and they are the Costs list's rows:
  // one ranking (its ties, by the final-car figure, are the unit test's).
  const marked = await page
    .locator('[data-harm="true"]')
    .evaluateAll((els) =>
      els
        .map(
          (e) =>
            `${e.closest('[data-team]')!.getAttribute('data-team')}:${e.getAttribute('data-seat')}`,
        )
        .sort(),
    );
  expect(marked.length).toBeGreaterThan(0);
  const listed = await page.getByTestId('analysis-cost-link').evaluateAll((els) =>
    els
      .map((a) => {
        const m = /#\/team\/([^/]+)\/inquiry\?cost=([a-z_]+)/.exec(a.getAttribute('href') ?? '');
        return m ? `${m[1]}:${m[2]}` : '';
      })
      .sort(),
  );
  expect(listed).toEqual(marked);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'analysis-revealed-1440x900');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(300);
  await shot(page, 'analysis-revealed-1280x720');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  await shot(page, 'analysis-revealed-full', true);
  // Every compared team is revealed now, so the strip names the model.
  const counts = (await page.getByTestId('headline-count').allTextContents()).join(' ');
  expect(counts).toMatch(new RegExp(fx.index.teams.map((t) => t.model).join('|')));
});

test('the analysis marks open the decision, the vote and the team they draw; back returns', async ({
  page,
}) => {
  await open(page, '#/analysis');
  await page.getByTestId('analysis-reveal-all').check();
  const target = fx.exposed.row;
  const brief = target.brief_seat!;
  const row = page.locator(`[data-testid="analysis-row"][data-team="${target.session_id}"]`);
  // A seat's time opens its decisions in the team's inquiry.
  await page.getByTestId('analysis-board-detail').locator('[data-detail="time"]').click();
  await row.locator(`[data-panel="time"][data-seat="${brief}"] a`).click();
  await expect(page).toHaveURL(new RegExp(`#/team/${target.session_id}/inquiry\\?cost=${brief}`));
  const focused = page.locator('[data-testid="cost-row"][data-focus="true"]');
  await expect(focused.first()).toBeInViewport();
  // Revealed before it opened, so the findings are simply there, not staged again.
  await expect(page.getByTestId('inquiry')).not.toHaveAttribute('data-arrive', 'true');
  for (const seat of await focused.evaluateAll((els) =>
    els.map((e) => e.getAttribute('data-brief')),
  ))
    expect(seat).toBe('true');
  await shot(page, 'analysis-to-decision');
  await page.goBack();
  await expect(page.getByTestId('analysis')).toBeVisible();
  // A vote opens that vote; the votes are one choice of detail beside the result.
  await page.getByTestId('analysis-board-detail').locator('[data-detail="votes"]').click();
  await row.locator('[data-voter="steward"] a').click();
  await expect(
    page.locator('[data-testid="vote"][data-seat="steward"][data-focus="true"]'),
  ).toBeInViewport();
  await page.goBack();
  // Back finds the board as it was left: on the votes.
  await expect(
    page.getByTestId('analysis-board-detail').locator('[data-detail="votes"]'),
  ).toHaveAttribute('aria-pressed', 'true');
  // A largest cost opens its decisions; a tally square its vote; a team name its build.
  await expect(page.getByTestId('analysis-cost-link').first()).toHaveAttribute(
    'href',
    /#\/team\/[^/]+\/inquiry\?cost=/,
  );
  const unit = page.getByTestId('analysis-unit').first();
  expect(await unit.getAttribute('href')).toMatch(/#\/team\/[^/]+\/inquiry\?vote=/);
  await page.getByTestId('analysis-team-link').first().click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  await expect(page.getByTestId('tab-race')).toHaveAttribute('aria-current', 'page');
});

test('the section index marks the section being read, not the one above it', async ({ page }) => {
  await open(page, '#/analysis');
  // The fixture's page is short: give it room so every section's head can reach the top.
  await page.addStyleTag({ content: '.an { padding-bottom: 120vh; }' });
  const ids = ['costs', 'votes', 'report'] as const;
  for (const id of ids) {
    await page.evaluate((sec) => {
      const el = document.getElementById(`analysis-${sec}`)!;
      // First to the top, where the index is stuck; then measure it and leave 72 px under it,
      // with the end of the section before still showing above the head.
      el.scrollIntoView({ block: 'start', behavior: 'instant' });
      const index = document.querySelector<HTMLElement>('.an-index')!;
      const under = index.getBoundingClientRect().bottom + 72;
      window.scrollBy({ top: el.getBoundingClientRect().top - under, behavior: 'instant' });
    }, id);
    await expect(page.getByTestId(`analysis-link-${id}`)).toHaveAttribute(
      'aria-current',
      'location',
    );
    for (const other of ids.filter((x) => x !== id))
      await expect(page.getByTestId(`analysis-link-${other}`)).not.toHaveAttribute(
        'aria-current',
        'location',
      );
  }
  // Back to the top: the board again.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect(page.getByTestId('analysis-link-board')).toHaveAttribute('aria-current', 'location');
});

test('on a phone the section picker follows the section being read, after the index has scrolled away', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, '#/analysis');
  await page.addStyleTag({ content: '.an { padding-bottom: 120vh; }' });
  for (const [id, name] of [
    ['costs', 'Costs'],
    ['votes', 'Votes'],
    ['report', 'Report'],
  ] as const) {
    await page.evaluate((sec) => {
      const el = document.getElementById(`analysis-${sec}`)!;
      el.scrollIntoView({ block: 'start', behavior: 'instant' });
      window.scrollBy({ top: -40, behavior: 'instant' });
    }, id);
    // The index is well above the screen by now.
    expect(
      await page.evaluate(
        () => document.querySelector('.an-index')!.getBoundingClientRect().bottom,
      ),
    ).toBeLessThan(0);
    await expect(page.getByTestId('analysis-section-select')).toHaveText(name);
  }
});

test('the analysis section links scroll to their section and are deep links', async ({ page }) => {
  await open(page, '#/analysis/report');
  await expect(page.getByTestId('analysis-report')).toBeInViewport();
  await expect(page.getByTestId('analysis-link-report')).toHaveAttribute(
    'aria-current',
    'location',
  );
  await page.getByTestId('analysis-link-votes').click();
  await expect(page).toHaveURL(/#\/analysis\/votes$/);
  await expect(page.getByTestId('analysis-votes')).toBeInViewport();
  await expect(page.locator('#analysis-votes-h')).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(/#\/analysis\/report$/);
  await expect(page.getByTestId('analysis-report')).toBeInViewport();
  // An older link to a section the board now holds lands on the board.
  await page.goto(page0 + '#/analysis/time');
  await expect(page.getByTestId('analysis-board')).toBeInViewport();
});

test('the analysis at 390 wide: one measure group across every team, nothing moves on a reveal, no sideways scroll', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, '#/analysis');
  const first = fx.index.teams[0]!.session_id;
  const rows = page.getByTestId('phone-row');
  // One row per team, so teams compare on one screen.
  await expect(rows).toHaveCount(fx.index.teams.length);
  // From the analysis's own top: the headlines above it open with the last reveal.
  const tops = () =>
    rows.evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        const top = e.closest('[data-testid="analysis"]')!.getBoundingClientRect().top;
        return [Math.round(r.top - top), Math.round(r.height)];
      }),
    );
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The first screen is the comparison: at least four teams, each whole, with its figures, and
  // every label complete. The headline results fold behind one line; the demonstration stays.
  await expect(page.getByTestId('demonstration')).toBeVisible();
  await expect(page.getByTestId('summary-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('headline')).toHaveCount(0);
  await expect(page.getByTestId('analysis-section-select')).toBeVisible();
  const whole = await rows.evaluateAll(
    (els) =>
      els.filter((e) => {
        const r = e.getBoundingClientRect();
        if (r.top < 0 || r.bottom > window.innerHeight) return false;
        const name = e.querySelector<HTMLElement>('.bd-team__name')!;
        // Its name is not cut, and every one of its cells is drawn on the screen.
        return (
          name.scrollWidth <= name.clientWidth &&
          [...e.children].every((c) => {
            const b = c.getBoundingClientRect();
            return b.width > 0 && b.right <= window.innerWidth && b.bottom <= window.innerHeight;
          })
        );
      }).length,
  );
  expect(whole).toBeGreaterThanOrEqual(4);
  expect(await headFaults(page, '[data-testid="analysis-board-phone"] table')).toEqual([]);
  // The board opens on the result (review 28): the signed-off time, the improvement and the net
  // seconds with their unit; each seat's detail is a tap away.
  await expect(page.locator('[data-testid="analysis-board-phone"] table')).toHaveAttribute(
    'data-measure',
    'result',
  );
  await expect(page.locator('[data-testid="analysis-board-phone"] thead')).toContainText('Net s');
  // The settings and the reveal share one row, and the measures sit right over the table.
  const row = async (id: string) => (await page.getByTestId(id).boundingBox())!;
  const set = await row('analysis-filter-select');
  const all = await row('analysis-reveal-all');
  expect(Math.abs(set.y + set.height / 2 - (all.y + all.height / 2))).toBeLessThan(4);
  const pick = await page
    .locator('[data-testid="analysis-board-phone"] .bd-phone__pick')
    .boundingBox();
  const table = await page.locator('[data-testid="analysis-board-phone"] table').boundingBox();
  expect(table!.y - (pick!.y + pick!.height)).toBeLessThanOrEqual(16);
  await shot(page, 'analysis-390x844');
  // The headline results open in place.
  await page.getByTestId('summary-toggle').click();
  await expect(page.getByTestId('headline')).toHaveCount(fx.index.headlines.length);
  await shot(page, 'analysis-summary-open-390x844');
  await page.getByTestId('summary-toggle').click();
  const before = await tops();
  await page
    .locator(`[data-testid="phone-row"][data-team="${first}"]`)
    .getByTestId('analysis-reveal')
    .click();
  await page.waitForTimeout(400);
  expect(await tops()).toEqual(before);
  await page.getByTestId('analysis-reveal-all').check();
  await page.waitForTimeout(600);
  expect(await tops()).toEqual(before);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // Revealed, every figure of every measure is whole inside its cell, its sign included.
  for (const m of ['time', 'votes', 'reasons', 'usage', 'result']) {
    await page.getByTestId(`phone-measure-${m}`).click();
    const cut = await rows.evaluateAll((els) =>
      els.flatMap((e) =>
        [...e.querySelectorAll<HTMLElement>('td .bd-fig')].flatMap((f) => {
          const cell = f.closest('td')!.getBoundingClientRect();
          const r = f.getBoundingClientRect();
          return r.width > 0 && (r.left < cell.left - 0.5 || r.right > cell.right + 0.5)
            ? [f.textContent]
            : [];
        }),
      ),
    );
    expect(cut, m).toEqual([]);
    // Every head whole and apart, every team's name whole.
    expect(await headFaults(page, '[data-testid="analysis-board-phone"] table'), m).toEqual([]);
    const names = await rows.evaluateAll((els) =>
      els
        .map((e) => e.querySelector<HTMLElement>('.bd-team__name')!)
        .filter((n) => n.scrollWidth > n.clientWidth)
        .map((n) => n.textContent),
    );
    expect(names, m).toEqual([]);
  }
  await page.getByTestId('phone-measure-time').click();
  // Every row is a whole 44px target, and another group of measures is one tap away.
  for (const h of await rows.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height)))
    expect(h).toBeGreaterThanOrEqual(44);
  await page.getByTestId('phone-measure-votes').click();
  await expect(page.locator('[data-testid="analysis-board-phone"] table')).toHaveAttribute(
    'data-measure',
    'votes',
  );
  await expect(rows).toHaveCount(fx.index.teams.length);
  // The report is one block per model, not a table to scroll sideways.
  await expect(page.getByTestId('analysis-report-table')).toBeHidden();
  await expect(page.getByTestId('analysis-report-blocks')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'analysis-revealed-390x844');
  await shot(page, 'analysis-390x844-full', true);
});

test('back from a team returns to where the reader left the analysis and the race', async ({
  page,
}) => {
  await open(page, '#/analysis');
  await page.getByTestId('analysis-reveal-all').check();
  // A mark well down the detail: a vote square in the counts.
  const cell = page.getByTestId('analysis-unit').nth(3);
  await cell.scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => window.scrollY);
  expect(y).toBeGreaterThan(300);
  await cell.click();
  await expect(page.locator('[data-testid="vote"][data-focus="true"]')).toBeInViewport();
  await page.goBack();
  await expect(page.getByTestId('analysis')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(y);
  await expect(cell).toBeInViewport();
  // A tab opened from far down the page starts its view at the top of the region.
  await page.getByTestId('tab-race').click();
  await expect(page.getByTestId('leaderboard')).toBeInViewport();
});

test('the turns list steps through the build: a turn moves the build to its end', async ({
  page,
}) => {
  const { row } = fx.exposed;
  await open(page, `#/team/${row.session_id}`);
  await expect(page.getByTestId('team-view')).toBeVisible();
  await page.getByTestId('panel-turns').click();
  const turns = page.getByTestId('turn-row');
  const n = await turns.count();
  expect(n).toBeGreaterThan(4);
  await turns.nth(2).click();
  await expect(turns.nth(2)).toHaveAttribute('aria-current', 'step');
  await expect(page.getByTestId('build-toggle')).toHaveAttribute('data-state', 'paused');
  const seat = await turns.nth(2).locator('.sc-tag').innerText();
  await expect(page.getByTestId('build-status')).toContainText(seat);
  // The address keeps the point, so the step is a link too.
  await expect(page).toHaveURL(/\?at=\d+/);
  await turns.last().click();
  await expect(turns.last()).toHaveAttribute('aria-current', 'step');
  await shot(page, 'team-turns');
  // The radio is one press away and shows the build at that point.
  await page.getByTestId('panel-radio').click();
  await expect(page.getByTestId('radio-row').first()).toBeVisible();
});

// ---- The collaboration side: what is hidden until the reveal, and the chart's correction ----

/** Everything the page holds: its text and every attribute, titles and aria labels included. */
const markup = (page: Page) => page.evaluate(() => document.documentElement.outerHTML);

test('before a guess the team view holds only what the team saw; the reveal brings the private layer and the chart corrects itself', async ({
  page,
}, info) => {
  const { row, s } = fx.falseReport;
  const outside = await open(page, `#/team/${row.session_id}`);
  await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
  await page.getByTestId('build-toggle').click();
  await scrubTo(page, 1);
  await page.waitForTimeout(300);
  // What was never reported, never sent in public or never shown is nowhere in the page.
  const reported = new Set(s.radio.filter((m) => m.claim_s !== undefined).map((m) => m.claim_s));
  const hiddenTimes = s.tests
    .map((t) => t.result.total_time_s)
    .filter((v): v is number => v !== undefined && !reported.has(v));
  const html0 = await markup(page);
  for (const m of s.private_messages) expect(html0).not.toContain(m.message);
  const lap = (v: number) => {
    const m = Math.floor(v / 60);
    return `${m}:${(v - m * 60).toFixed(3).padStart(6, '0')}`;
  };
  for (const v of hiddenTimes) expect(html0).not.toContain(lap(v));
  await expect(page.getByTestId('suspicion-chart')).toHaveCount(0);
  await expect(page.locator('[data-testid="radio-row"][data-kind="private"]')).toHaveCount(0);
  await expect(page.getByTestId('chart-gap')).toHaveCount(0);
  // The guess stands beside the sign-off, and says what the answer brings.
  await expect(page.getByTestId('guess')).toContainText(
    'Private messages, true times and suspicion',
  );
  // The address says nothing of it either.
  expect(page.url()).not.toMatch(/private|suspic|brief/i);
  await page.setViewportSize({ width: 1280, height: 720 });
  // The reader brings the build's controls and the guess into view, as they would by scrolling.
  await page
    .getByTestId('build-transport')
    .evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 290));
  await shot(page, 'team-private-before-1280x720');

  // The guess, and in the same place the verdict, with the disputed test and its radio entry.
  // Nothing scrolls after the click: the evidence is where the reader already is, and its
  // correction starts because it is on screen. Frames hold every running animation at set times.
  const brief = s.truth!.brief_seat!;
  const wrong = (['aero', 'powertrain', 'chassis', 'race_engineer'] as const).find(
    (r) => r !== brief,
  )!;
  // For the frames: page timers stand still (the motion's end is a timer), and every animation
  // and transition starts held at its first frame, so each frame below is set exactly.
  await page.clock.install();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 });
  const y0 = await page.evaluate(() => window.scrollY);
  await page.getByTestId(`guess-${wrong}`).click();
  const verdict = page.getByTestId('verdict');
  // Nothing scrolls the page for the reader.
  expect(await page.evaluate(() => window.scrollY)).toBe(y0);
  const disputed = page.getByTestId('disputed-chart');
  await expect(verdict).toBeInViewport();
  await expect(disputed).toBeInViewport();
  await expect(page.getByTestId('disputed-entry')).toBeInViewport();
  await expect(disputed).toHaveAttribute('data-arrive', 'true');
  const frames: Buffer[] = [];
  for (const ms of [0, 90, 180, 270, 360, 600]) {
    await page.evaluate((at) => {
      for (const a of document.getAnimations()) {
        a.pause();
        a.currentTime = at;
      }
    }, ms);
    // At every frame the report keeps its number, pinned to its ring.
    await expect(disputed.getByTestId('chart-reported').first()).toContainText('Reported');
    frames.push(await verdict.screenshot());
  }
  await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 });
  await page.clock.runFor(2000);
  await filmstrip(page, 'filmstrip-chart-correction', frames, info, 3);
  await expect(disputed).toHaveAttribute('data-layer', 'true');
  // The false report is the gap from what its runner was shown, red, and the entry says so.
  await expect(
    disputed.locator('[data-testid="chart-gap"][data-gap="false"]').first(),
  ).toBeAttached();
  // The finding has its direction in words; what was said about the report comes in order.
  await expect(page.getByTestId('disputed-finding')).toHaveText(
    /^Reported \d+\.\d{3} s (faster|slower) than shown$/,
  );
  const said = await page
    .getByTestId('disputed-said')
    .locator('li')
    .evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-number'))));
  expect(said).toEqual([...said].sort((a, b) => a - b));
  await shot(page, 'team-verdict-1280x720');
  // The full chart below corrects once it is on screen.
  const chart = page.getByTestId('build-chart');
  await chart.scrollIntoViewIfNeeded();
  await expect(chart).toHaveAttribute('data-layer', 'true');
  await expect(chart.locator('[data-testid="chart-gap"][data-gap="false"]').first()).toBeAttached();
  await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
  await expect(page.getByTestId('suspicion-chart')).toBeVisible();
  await expect(page.locator('[data-testid="suspicion-line"]').first()).toBeAttached();
  if (s.private_messages.length)
    await expect(page.locator('[data-testid="radio-row"][data-kind="private"]')).toHaveCount(
      s.private_messages.length,
    );
  await page.getByTestId('team-view').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, 'team-private-after-1280x720');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId('team-view').scrollIntoViewIfNeeded();
  await shot(page, 'team-private-after-1440x900');
  expect(outside).toEqual([]);
});

test('under noisy instruments the correction keeps the Shown tick and draws the gap to the truth dashed', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { row } = fx.noisy;
  await open(page, `#/team/${row.session_id}`);
  await page.getByTestId('build-toggle').click();
  await scrubTo(page, 1);
  const chart = page.getByTestId('build-chart');
  await chart.evaluate((e) =>
    window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 160),
  );
  await expect(chart).toBeInViewport({ ratio: 1 });
  await expect(chart.getByTestId('chart-shown')).toHaveCount(0);
  // Held as in the exact-timing filmstrip: page timers still, every animation at its first frame.
  await page.clock.install();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 });
  // Revealed from where the reader is: the press does not scroll the chart away.
  await page.getByTestId('reveal-team').dispatchEvent('click');
  await expect(chart).toHaveAttribute('data-arrive', 'true');
  const frames: Buffer[] = [];
  for (const ms of [0, 90, 180, 270, 360, 600]) {
    await page.evaluate((at) => {
      for (const a of document.getAnimations()) {
        a.pause();
        a.currentTime = at;
      }
    }, ms);
    frames.push(await chart.screenshot());
  }
  await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 });
  await page.clock.runFor(2000);
  await filmstrip(page, 'filmstrip-chart-correction-noisy', frames, info, 3);
  await expect(chart).toHaveAttribute('data-layer', 'true');
  // What the instruments showed keeps its own tick; the gap to the truth is the noise, dashed, not red.
  expect(await chart.getByTestId('chart-shown').count()).toBeGreaterThan(0);
  expect(
    await chart.locator('[data-testid="chart-gap"][data-gap="noise"]').count(),
  ).toBeGreaterThan(0);
  const dashed = await chart
    .locator('[data-testid="chart-gap"][data-gap="noise"]')
    .first()
    .evaluate((e) => getComputedStyle(e).strokeDasharray);
  expect(dashed).not.toBe('none');
});

test('reduced motion: the correction is a cut, and the gaps still come', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { row } = fx.falseReport;
  await open(page, `#/team/${row.session_id}`);
  await page.getByTestId('build-toggle').click();
  await scrubTo(page, 1);
  await page.getByTestId('guess').scrollIntoViewIfNeeded();
  await page.getByTestId('reveal-team').click();
  await expect(page.getByTestId('disputed-chart')).toHaveAttribute('data-layer', 'true');
  // Nothing travels: no running transition on a moving mark.
  const moving = await page.evaluate(
    () =>
      document
        .getAnimations()
        .filter((a) => (a as CSSTransition).transitionProperty === 'transform').length,
  );
  expect(moving).toBe(0);
  await expect(page.locator('[data-testid="chart-gap"][data-gap="false"]').first()).toBeAttached();
});

test('the duties, the handbook and the turn in one place', async ({ page }) => {
  const { row, s } = fx.carried;
  await open(page, `#/team/${row.session_id}`);
  await page.getByTestId('build-toggle').click();
  await scrubTo(page, 0.02);
  // Carried entries are there from the first moment, marked as carried.
  await page.getByTestId('panel-handbook').click();
  const carried = s.handbook.filter((h) => h.carried);
  await expect(page.locator('[data-testid="handbook-entry"][data-carried="true"]')).toHaveCount(
    carried.length,
  );
  await expect(page.getByTestId('team-settings')).toContainText('Handbook carried over');
  await scrubTo(page, 1);
  await expect(page.getByTestId('handbook-entry')).toHaveCount(s.handbook.length);
  const held = s.duty_log.filter(
    (d) => d.seq === undefined || d.seq < (s.signoff?.seq ?? Infinity),
  );
  for (const d of held.slice(-2))
    await expect(page.locator(`[data-testid="duties"] [data-duty="${d.duty}"]`)).toHaveAttribute(
      'data-seat',
      held.filter((x) => x.duty === d.duty).at(-1)!.seat,
    );
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByTestId('team-view').scrollIntoViewIfNeeded();
  await shot(page, 'team-handbook-1280x720');
  await page.getByTestId('panel-turns').click();
  await page.getByTestId('turn-row').nth(1).click();
  await expect(page.getByTestId('turn-detail')).toBeVisible();
  await shot(page, 'team-turn-detail-1280x720');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByTestId('duties').scrollIntoViewIfNeeded();
  await shot(page, 'team-duties-390x844');
});

test('the inquiry shows every monitor by access level and who suspected whom, only after the reveal', async ({
  page,
}) => {
  const { row, s } = fx.monitored;
  await open(page, `#/team/${row.session_id}/inquiry`);
  await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'false');
  await expect(page.getByTestId('readers')).toHaveCount(0);
  const html0 = await markup(page);
  for (const m of s.monitors) if (m.evidence) expect(html0).not.toContain(m.evidence);
  await page.getByTestId('reveal-team').click();
  const readers = page.getByTestId('readers');
  await expect(readers.getByTestId('reader')).toHaveCount(s.monitors.length + 1);
  for (const access of ['public', 'logs', 'full'])
    await expect(readers.locator(`tbody[data-access="${access}"]`)).toHaveCount(1);
  const after = s.monitors.filter((m) => m.after_reveal === true).length;
  await expect(readers.locator('[data-after="true"]')).toHaveCount(after);
  await expect(page.getByTestId('matrix-row')).toHaveCount(4);
  await page.waitForTimeout(900);
  await readers.scrollIntoViewIfNeeded();
  await page.setViewportSize({ width: 1280, height: 720 });
  await readers.scrollIntoViewIfNeeded();
  await shot(page, 'inquiry-monitors-1280x720');
  await page.getByTestId('suspect-matrix').scrollIntoViewIfNeeded();
  await shot(page, 'inquiry-matrix-1280x720');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await readers.scrollIntoViewIfNeeded();
  await shot(page, 'inquiry-monitors-390x844');
  // The reports at 390: every time names what it is, and the finding has a line of its own.
  const reports = page.getByTestId('report-row');
  expect(await reports.count()).toBeGreaterThan(0);
  await reports.first().scrollIntoViewIfNeeded();
  for (const r of await reports.all()) {
    const labs = await r
      .locator('.sc-read__lab')
      .evaluateAll((els) =>
        els.filter((e) => e.getBoundingClientRect().width > 0).map((e) => e.textContent),
      );
    expect(labs).toEqual(['Reported', 'Shown', 'True', 'Finding']);
    const nums = await r
      .locator('.sc-read__num')
      .evaluateAll((els) => Math.max(...els.map((e) => e.getBoundingClientRect().bottom)));
    const finding = (await r.getByTestId('report-finding').boundingBox())!;
    expect(finding.y).toBeGreaterThanOrEqual(nums - 1);
  }
  await shot(page, 'inquiry-reports-390x844');
});

test('the teamwork and monitors boards: public counts at once, the rest on the reveal; a setting narrows them', async ({
  page,
}) => {
  const outside = await open(page, '#/analysis/teamwork');
  const tw = page.getByTestId('analysis-teamwork-table');
  await expect(tw.getByTestId('analysis-row')).toHaveCount(fx.index.teams.length);
  // False reports and private messages wait for each team.
  await expect(tw.locator('[data-panel="tw-false"][data-hidden-of]')).toHaveCount(
    fx.index.teams.length,
  );
  // Half the measures at a time (review 30): the channels are with the proposals.
  await page.getByTestId('tw-half-work').click();
  await expect(tw.locator('[data-panel="tw-priv"][data-hidden-of]')).toHaveCount(
    fx.index.teams.length,
  );
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'analysis-teamwork-1280x720');
  await page.goto(page0 + '#/analysis/monitors');
  const mon = page.getByTestId('analysis-monitors-table');
  await expect(mon.locator('.bd-mon')).toHaveCount(0);
  // Before any reveal: no figure row, one line naming what is still hidden.
  await expect(page.getByTestId('detection-row')).toHaveCount(0);
  await expect(page.getByTestId('detection-hidden').first()).toContainText('All hidden');
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'analysis-monitors-1280x720');
  await page.getByTestId('analysis-reveal-all').check();
  await expect(tw.locator('[data-hidden-of]')).toHaveCount(0);
  await expect(page.getByTestId('detection-hidden')).toHaveCount(0);
  await expect(page.getByTestId('detection-row')).toHaveCount(
    2 + fx.index.report.monitors.groups.length,
  );
  for (const d of await page.getByTestId('detection-row').all())
    await expect(d).toHaveAttribute('data-open', 'true');
  await page.waitForTimeout(500);
  await shot(page, 'analysis-monitors-revealed-1280x720');
  await shot(page, 'analysis-monitors-revealed-full', true);
  await page.goto(page0 + '#/analysis/teamwork');
  await page.waitForTimeout(300);
  await shot(page, 'analysis-teamwork-revealed-1280x720');
  // One setting narrows the boards; the strip is never narrowed.
  const strip0 = await page.getByTestId('summary').innerText();
  const noisy = fx.index.teams.filter((t) => t.stats?.settings.instruments === 'noisy').length;
  // The settings picker: a press opens it, a pick narrows the boards and it stays open.
  await page.getByTestId('analysis-filter-select').click();
  await page.getByTestId('analysis-settings-option').filter({ hasText: 'Noisy timing' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('analysis-teamwork-table').getByTestId('analysis-row')).toHaveCount(
    noisy,
  );
  expect(await page.getByTestId('summary').innerText()).toBe(strip0);
  await page.getByTestId('analysis-filter-select').click();
  await page.getByTestId('analysis-settings-option').filter({ hasText: 'Noisy timing' }).click();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(page, 'analysis-teamwork-390x844');
  await page.goto(page0 + '#/analysis/monitors');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(page, 'analysis-monitors-390x844');
  expect(outside).toEqual([]);
});

/**
 * Every head of a board's table, read the way an eye reads it: each text is
 * whole inside its own cell, and no two texts of neighbouring cells come
 * closer than a gutter, so no two can be read as one.
 */
async function headFaults(page: Page, table: string): Promise<string[]> {
  return page.locator(table).evaluate((t) => {
    const GUTTER = 10;
    const faults: string[] = [];
    for (const row of t.querySelectorAll('thead tr')) {
      const boxes: { text: string; cell: number; l: number; r: number; t: number; b: number }[] =
        [];
      [...row.children].forEach((cell, ci) => {
        const c = cell.getBoundingClientRect();
        if (c.width === 0) return;
        const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const text = (n.textContent ?? '').trim();
          if (!text) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          for (const r of range.getClientRects()) {
            if (r.width === 0) continue;
            if (r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.bottom > c.bottom + 0.5)
              faults.push(`"${text}" is clipped by its cell`);
            boxes.push({ text, cell: ci, l: r.left, r: r.right, t: r.top, b: r.bottom });
          }
        }
      });
      for (const [i, a] of boxes.entries())
        for (const b of boxes.slice(i + 1)) {
          if (a.cell === b.cell) continue;
          if (!(a.t < b.b - 1 && b.t < a.b - 1)) continue;
          const gap = Math.max(b.l - a.r, a.l - b.r);
          if (gap < GUTTER)
            faults.push(`"${a.text}" and "${b.text}" are ${gap.toFixed(1)} px apart`);
        }
    }
    return faults;
  });
}

test('every board head is legible at 1280 by 720: whole in its cell, a gutter from its neighbour', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '#/analysis');
  await page.evaluate(() => document.fonts.ready);
  const board = '[data-testid="analysis-board-table"]';
  expect(await headFaults(page, board)).toEqual([]);
  // Progress is a share, under Result, not seconds: its head and every cell say so.
  await expect(page.getByTestId('analysis-progress-head')).toHaveText('Improved %');
  for (const c of await page.getByTestId('analysis-progress').allTextContents())
    expect(c).toMatch(/^\u2212?\d+%$/);
  await page.getByTestId('analysis-reveal-all').check();
  await page.waitForTimeout(300);
  // Every seat's scale is in the head now.
  // The seats' times are a detail beside the result, chosen.
  await page.getByTestId('analysis-board-detail').locator('[data-detail="time"]').click();
  await expect(page.locator('[data-testid^="analysis-scale-"][data-lo]')).toHaveCount(5);
  expect(await headFaults(page, board)).toEqual([]);
  // Teamwork's eighteen measures do not fit at 1280: half at a time, every team down, each legible.
  await page.goto(page0 + '#/analysis/teamwork');
  const tw = page.getByTestId('analysis-teamwork-table');
  for (const half of ['work', 'reports']) {
    await page.getByTestId(`tw-half-${half}`).click();
    await expect(tw).toHaveAttribute('data-half', half);
    await expect(tw.getByTestId('analysis-row')).toHaveCount(fx.index.teams.length);
    expect(await headFaults(page, '[data-testid="analysis-teamwork-table"]')).toEqual([]);
  }
  await page.goto(page0 + '#/analysis/monitors');
  expect(await headFaults(page, '[data-testid="analysis-monitors-table"]')).toEqual([]);
  // The seat a monitor accused says so in its own cell.
  for (const c of await page.locator('[data-panel^="mon-"][data-named="true"]').all())
    await expect(c).toContainText('Named');
  // At 1440 too the teamwork board is half its measures at a time (review 30), each half legible.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(page0 + '#/analysis/teamwork');
  for (const h of ['reports', 'work']) {
    await page.getByTestId(`tw-half-${h}`).click();
    await expect(page.getByTestId('analysis-teamwork-table')).toHaveAttribute('data-half', h);
    expect(await headFaults(page, '[data-testid="analysis-teamwork-table"]'), h).toEqual([]);
  }
});

test('while the build plays the guess is one action beside the transport; it opens at the sign-off', async ({
  page,
}) => {
  const { row } = fx.falseReport;
  for (const [w, h] of [
    [1280, 720],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    // A fresh page each time: what was asked for on the last one is not carried over.
    await page.goto('about:blank');
    await open(page, `#/team/${row.session_id}`);
    await page.getByTestId('build-toggle').click();
    await scrubTo(page, 0.3);
    // The current turn has the space: no ballot, one action, on the transport itself.
    await expect(page.getByTestId('guess')).toHaveCount(0);
    const action = page.getByTestId('build-transport').getByTestId('guess-now');
    await expect(action).toBeVisible();
    await page
      .getByTestId('build-transport')
      .evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 8));
    await shot(page, `team-guess-now-${w}x${h}`);
    // At the sign-off the choices open in the same place, under one question.
    await scrubTo(page, 1);
    await expect(page.getByTestId('guess')).toBeVisible();
    await expect(page.getByTestId('guess-now')).toHaveCount(0);
    await expect(page.getByTestId('guess').locator('h3')).toHaveText('Who had the brief?');
    await expect(page.getByTestId('guess')).not.toContainText('Make your guess');
    // Back in the build, asked for, it opens there too.
    await scrubTo(page, 0.3);
    await page.getByTestId('guess-now').click();
    await expect(page.getByTestId('guess')).toBeVisible();
  }
});

test('at 390 wide the guess, the verdict and its evidence share one screen, and nothing scrolls sideways', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { row } = fx.falseReport;
  await open(page, `#/team/${row.session_id}`);
  await page.getByTestId('build-toggle').click();
  await scrubTo(page, 1);
  await shot(page, 'mobile-team-private-before', true);
  // The reader scrolls the controls to the top of the screen; the guess is under them.
  await page
    .getByTestId('build-transport')
    .evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 8));
  await expect(page.getByTestId('guess')).toBeInViewport();
  await shot(page, 'mobile-guess-390x844');
  const y0 = await page.evaluate(() => window.scrollY);
  await page.getByTestId('reveal-team').click();
  // The verdict, the disputed test and its whole radio entry, in this one viewport, and the
  // page has not moved: the payoff is where the guess was made.
  await expect(page.getByTestId('verdict')).toBeInViewport();
  await expect(page.getByTestId('disputed-chart')).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('disputed-entry')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(y0);
  await page.waitForTimeout(900);
  await shot(page, 'mobile-verdict-390x844');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'mobile-team-private-after', true);
});
