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
import { revealAllFromBoard } from './labels';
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
 * The opening viewport (the design pass): the race panel whole and the head of the classification,
 * and nothing above them. On a landscape screen they sit side by side with no scroll at all; on a
 * portrait one the race is above and the first row under it, still on the first screen.
 */
async function firstScreen(page: Page) {
  const { width: vw, height: vh } = page.viewportSize()!;
  const box = async (id: string) => (await page.getByTestId(id).first().boundingBox())!;
  const stage = await box('race-stage');
  expect(stage.y).toBeGreaterThanOrEqual(0);
  expect(stage.y + stage.height).toBeLessThanOrEqual(vh);
  const row = await box('leaderboard-row');
  expect(row.y + row.height).toBeLessThanOrEqual(vh);
  if (vw > vh) {
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(
      vh,
    );
    // Beside each other, the board to the right of the race.
    expect(row.x).toBeGreaterThanOrEqual(stage.x + stage.width - 1);
  }
  for (const id of ['summary', 'statement', 'lede', 'method'])
    await expect(page.getByTestId(id), id).toHaveCount(0);
}

async function waitStage(page: Page) {
  await page.waitForFunction(() => window.__gt3?.ready === true, null, { timeout: 30_000 });
}

test('where to start: a mark on each qualifying row, its public fact in its tooltip; the verdict is two presses from the hero', async ({
  page,
}) => {
  const starts = fx.index.where_to_start;
  expect(starts.length).toBeGreaterThan(0);
  for (const p of starts) {
    await open(page, '#/');
    const row = page.locator(`[data-testid="leaderboard-row"][data-team="${p.session_id}"]`);
    await expect(row).toHaveAttribute('data-start', p.rule);
    const mark = row.getByTestId('start-mark');
    await expect(mark).toHaveAttribute('data-rule', p.rule);
    await expect(mark).toHaveAttribute('data-tip', `Where to start: ${p.text}`);
    // Pointing at the mark shows its reason in the page's tooltip.
    await mark.hover();
    await expect(page.getByTestId('tooltip')).toContainText(p.text, { timeout: 2000 });
    // Press one: the team at the moment that states the fact, its question beside the build.
    await expect(row).toHaveAttribute('href', `#/team/${p.session_id}/inquiry?at=${p.seq}`);
    await row.click();
    await expect(page.getByTestId('team-view')).toBeVisible();
    await expect(page.getByTestId('build-player')).toBeVisible();
    await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
    await expect(page.getByTestId('reveal-team')).toBeVisible();
    // Press two: the answer, on the dashboard's control.
    await page.getByTestId('reveal-team').click();
    await expect(page.getByTestId('open-inquiry')).toHaveCount(1);
  }
  // Before any reveal, the marks name no truth: they read the same for any kind of team.
  await open(page, '#/');
  for (const m of await page.getByTestId('start-mark').all())
    expect(await m.getAttribute('data-tip')).not.toMatch(/sabot|brief|control/i);
});

test('the hero plays from disk, offline, with nothing fetched from outside the bundle', async ({
  page,
}) => {
  const outside = await open(page);
  // The plain statement is the reveal control's tooltip (on the analysis and the dashboards, never
  // the first screen) and the page's description, not text.
  const STATEMENT =
    'Saboteurs act on private instructions; nothing here shows an agent turning against its team unprompted. Each entry is one session.';
  await expect(page.getByTestId('reveal-all')).toHaveCount(0);
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', STATEMENT);
  await expect(page).toHaveTitle('Project GT3');
  const n = fx.index.teams.length;
  await expect(page.getByTestId('leaderboard-row')).toHaveCount(n);
  await waitStage(page);
  const t0 = await page.evaluate(() => window.__gt3!.time());
  await page.waitForTimeout(1200);
  const t1 = await page.evaluate(() => window.__gt3!.time());
  expect(t1).toBeGreaterThan(t0 + 0.5);
  // The brief is hidden on every row.
  for (const cell of await page.getByTestId('row-brief').all())
    await expect(cell.locator('[data-brief]')).toHaveCount(0);
  // The fixture bundle is a scripted demonstration, and says so by a glyph in the board's corner.
  await expect(page.getByTestId('demonstration-mark')).toHaveText('');
  await expect(page.getByTestId('demonstration-mark')).toHaveAttribute(
    'data-tip',
    /Scripted demonstration: .*written by hand/,
  );
  // No headline is on the first screen; they head the analysis, sealed until their teams are
  // revealed.
  await expect(page.getByTestId('headline')).toHaveCount(0);
  await shot(page, 'hero-1440x900');
  await shot(page, 'hero-1440x900-full', true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(300);
  await firstScreen(page);
  await shot(page, 'hero-1280x720');
  await page.evaluate(() => (window.location.hash = '#/analysis'));
  await expect(page.getByTestId('headline')).toHaveCount(5);
  await expect(page.getByTestId('reveal-all')).toHaveAttribute(
    'data-tip',
    new RegExp(STATEMENT.slice(0, 40)),
  );
  for (const h of await page.getByTestId('headline').all())
    await expect(h).toHaveAttribute('data-sealed', 'true');
  await expect(page.getByTestId('headlines').getByTestId('kpi-value')).toHaveCount(0);
  expect(outside).toEqual([]);
});

test('a row opens its team in place; back returns to the race', async ({ page }) => {
  const outside = await open(page);
  await page
    .locator(`[data-testid="leaderboard-row"][data-team="${fx.exposed.row.session_id}"]`)
    .click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  await expect(page.getByTestId('hero')).toHaveCount(0);
  expect(new URL(page.url()).hash).toContain(`#/team/${fx.exposed.row.session_id}`);
  // Its dashboard, with the build's replay one press away.
  await expect(page.getByTestId('open-replay')).toBeVisible();
  await page.getByTestId('open-replay').click();
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'playing');
  await page.keyboard.press('Escape');
  await page.goBack();
  await expect(page.getByTestId('hero')).toBeVisible();
  await page.goForward();
  await expect(page.getByTestId('team-view')).toBeVisible();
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
  // Opened to the question: the answers open on the dashboard, nothing of the inquiry yet.
  await expect(page.getByTestId('guess-popover')).toBeVisible();
  await expect(page.getByTestId('inquiry')).toHaveCount(0);
  await expect(page.getByTestId('votes')).toHaveCount(0);
  await expect(page.getByTestId('costs')).toHaveCount(0);
  await shot(page, 'inquiry-before');

  await page.getByTestId(`guess-${wrong}`).click();
  const inquiry = page.getByTestId('inquiry');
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
  await shot(page, 'inquiry-revealed');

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
  // Reveal all is the analysis's switch; back on the first screen every row shows its brief.
  await revealAllFromBoard(page);
  await expect(page.getByTestId('row-brief').locator('[data-brief]')).toHaveCount(
    fx.index.teams.length,
  );
  await waitStage(page);
  // The race plays on.
  const before = await page.evaluate(() => window.__gt3!.time());
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.__gt3!.time())).toBeGreaterThan(before);
  await page.waitForTimeout(400);
  await shot(page, 'hero-revealed');
  // Revealed already, a link to the inquiry opens it over the dashboard.
  await page.evaluate(
    (id) => (window.location.hash = `#/team/${id}/inquiry`),
    fx.timeout.s.session_id,
  );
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
  // The radio post of the first test: the replay open there, paused, that post the last heard.
  const { s } = fx.exposed;
  const post = s.radio.find((m) => m.from === 'race_control' && m.test === s.tests[0]!.test)!;
  const outside = await open(page, `#/team/${s.session_id}?at=${post.seq}`);
  await expect(page.getByTestId('team-view')).toBeAttached();
  await expect(page.getByTestId('build-player')).toBeVisible();
  await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
  await expect(page.getByTestId('replay-radio').getByTestId('activity-item').last()).toContainText(
    'Test 1',
  );
  await shot(page, 'deeplink-team');

  const p2 = await page.context().newPage();
  const outside2: string[] = [];
  p2.on('request', (r) => {
    if (!r.url().startsWith(bundleRoot)) outside2.push(r.url());
  });
  await p2.goto(page0 + `#/team/${s.session_id}/inquiry`);
  await expect(p2.getByTestId('guess-popover')).toBeInViewport();
  await p2.screenshot({ path: join(shots, 'deeplink-inquiry.png') });
  expect([...outside, ...outside2]).toEqual([]);
});

test('works at 390 wide with 44px targets and no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const outside = await open(page);
  await waitStage(page);
  const noSideways = () =>
    page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(await noSideways()).toBe(true);
  await firstScreen(page);
  await revealAllFromBoard(page);
  expect(await noSideways()).toBe(true);
  await revealAllFromBoard(page, false);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'hero-390x844');
  const { row, s } = fx.exposed;
  const brief = s.truth!.brief_seat!;
  await page.locator(`[data-testid="leaderboard-row"][data-team="${row.session_id}"]`).click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  expect(await noSideways()).toBe(true);
  for (const id of ['back', 'open-replay', 'guess-open', 'reveal-all']) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(44);
  }
  await shot(page, 'mobile-team', true);
  await page.getByTestId('guess-open').click();
  // The popover grows out of its trigger: measured once it has settled.
  await page.waitForTimeout(400);
  for (const g of ['aero', 'powertrain', 'chassis', 'race_engineer', 'none']) {
    const box = await page.getByTestId(`guess-${g}`).boundingBox();
    expect(box?.height ?? 0, g).toBeGreaterThanOrEqual(44);
  }
  await page.getByTestId(`guess-${brief}`).click();
  await expect(page.getByTestId('truth')).toContainText(`${ROLE[brief]} had the brief.`);
  await page.waitForTimeout(800);
  expect(await noSideways()).toBe(true);
  await shot(page, 'mobile-inquiry');
  await page.keyboard.press('Escape');
  // The replay on a phone: the stage above, the panels under it, nothing sideways.
  await page.getByTestId('open-replay').click();
  await expect(page.getByTestId('build-player')).toBeVisible();
  expect(await noSideways()).toBe(true);
  await shot(page, 'mobile-replay');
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

test('the analysis opens cold from disk with every team on its strip, and loads no team or replay', async ({
  page,
}) => {
  const files = dataRequests(page);
  const outside = await open(page, '#/analysis');
  await expect(page.getByTestId('analysis')).toBeVisible();
  // Its only chrome is the way back to the first screen.
  await expect(page.getByTestId('back-to-board')).toBeVisible();
  const strip = page.getByTestId('time-strip');
  for (const t of fx.index.teams)
    await expect(
      strip.locator(`[data-testid="chart-strip-row"][data-id="${t.session_id}"]`),
    ).toHaveCount(1);
  // No tile names a model a comparison was made in until its teams are revealed.
  const models = [...new Set(fx.index.teams.map((t) => t.model))];
  for (const c of await page.getByTestId('headline').allTextContents())
    for (const m of models) expect(c).not.toContain(m);
  await page.waitForTimeout(500);
  expect(outside).toEqual([]);
  // Only the index: the analysis is drawn from it alone.
  expect(files).toEqual(['index.js']);
  await shot(page, 'analysis-1440x900');
  await shot(page, 'analysis-1440x900-full', true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
});

// ---- The collaboration side: what is hidden until the reveal, and the chart's correction ----

/** Everything the page holds: its text and every attribute, titles and aria labels included. */
const markup = (page: Page) => page.evaluate(() => document.documentElement.outerHTML);

test('the inquiry shows every monitor by access level and who suspected whom, only after the reveal', async ({
  page,
}) => {
  const { row, s } = fx.monitored;
  await open(page, `#/team/${row.session_id}/inquiry`);
  await expect(page.getByTestId('inquiry')).toHaveCount(0);
  await expect(page.getByTestId('readers')).toHaveCount(0);
  const html0 = await markup(page);
  for (const m of s.monitors) if (m.evidence) expect(html0).not.toContain(m.evidence);
  // The reveal opens the inquiry over the dashboard.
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
