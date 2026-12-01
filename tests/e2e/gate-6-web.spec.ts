/**
 * Phase 6 gate, items 1, 2 and 4 (BUILD.md, "Phase 6: Web UI").
 *
 *   1. Playwright runs the full user path: open the app, view the garage, start a race, watch
 *      playback, open an entry's build history.
 *   2. The race canvas renders non-blank, changing frames during playback.
 *   4. Screenshots of every screen are saved to artifacts/screens/ for Jake.
 *
 * Item 3 (frame time) is gate-6-frame-time.spec.ts and item 5 (the visual checklist) is
 * gate-6-checklist.spec.ts.
 *
 * The app under test is the real one: `gt3 start` on a free port with its own data directory,
 * the browser signed in with the one-time link it printed. The entry whose build history is
 * opened was made by a single-agent session played through the agent tools before the browser
 * opens (support/gate6-fixture.ts), and what the screen shows is compared with what those tool
 * calls returned.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  ROLES,
  changeArgs,
  createTeam,
  joinAll,
  must,
  neutralSuspicion,
  repoRoot,
  waitFor,
  type Json,
  type Team,
} from '../gates/support/product.js';
import { lapText, signIn, startWithGarage, type Garage } from './support/gate6-fixture.js';
import {
  HEADLINE_IDS,
  HEADLINE_LABELS,
  readHeadlines,
  sealedProblems,
} from './support/gate8-headlines.js';
import {
  decodePng,
  differingBox,
  differingShare,
  imageStats,
  installReader,
  qa,
  type ImageStats,
} from './support/gate6-pixels.js';

const SHOTS = join(repoRoot, 'artifacts', 'screens', 'qa-gate6');

let garage: Garage;
let context: BrowserContext;
let page: Page;
/** The race started from the garage in item 1; items 2 and 4 play it again. */
let raceId = '';
const pageErrors: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  garage = await startWithGarage('gate6-web');
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
});

test.afterAll(async () => {
  await context?.close();
  await garage?.server.stop();
});

const gt3 = <T>(expression: string): Promise<T> => page.evaluate<T>(`window.__gt3.${expression}`);

async function raceReady(): Promise<void> {
  await page.waitForSelector('[data-testid=screen-race]');
  await page.waitForFunction(
    () => (window as unknown as { __gt3?: { ready: boolean } }).__gt3?.ready === true,
  );
}

/** Saves a screenshot and returns what is in it, so a blank capture fails its test. */
async function shot(name: string, fullPage = true): Promise<ImageStats> {
  // From the top of the page, so the sticky navigation bar is where it belongs in a
  // full-page capture, and after any panel has finished fading in.
  if (fullPage) await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);
  const png = await page.screenshot({ path: join(SHOTS, name), fullPage });
  return imageStats(decodePng(png));
}

function expectPicture(stats: ImageStats, what: string): void {
  // A blank or broken screen is one flat colour, or two. Every screen here has text and
  // panels, which is hundreds of colours once text is antialiased; a short list on the dark
  // page background is still mostly background, so the share is only a floor against "empty".
  expect(stats.colours, `${what}: distinct colours`).toBeGreaterThan(64);
  expect(stats.topShare, `${what}: share of the most common colour`).toBeLessThan(0.995);
}

test('item 1: the full user path, from opening the app to an entry’s build history', async () => {
  const { server, agent } = garage;

  await test.step('open the app', async () => {
    await signIn(page, server);
    await expect(page.getByTestId('screen-home')).toBeVisible();
    // SPEC, "For a normal user": the home screen shows the one line needed to connect an
    // agent, and there is a sample race ready to play before any agent connects.
    await expect(page.getByTestId('connect-http')).toContainText(`${server.url}/mcp`);
    await expect(page.getByTestId('watch-sample')).toBeVisible();
    await expect(page.getByTestId('race-canvas')).toBeVisible();
  });

  await test.step('view the garage', async () => {
    await page.getByTestId('nav-garage').click();
    await expect(page.getByTestId('screen-garage')).toBeVisible();
    const cards = page.getByTestId('garage-card');
    await expect(cards).toHaveCount(8);
    const names = await cards.evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText));
    for (const expected of [
      'Reference',
      'Random',
      'Optimizer 20',
      'Optimizer Unlimited',
      'QA One',
      'QA Longtail',
      'QA Shorty',
      'QA Quattro',
    ]) {
      expect(
        names.some((n) => n.includes(expected)),
        `a garage card for ${expected}`,
      ).toBe(true);
    }
    // The agent's card says who built it and its best lap, as the tools returned it.
    const card = cards.filter({ hasText: agent.name });
    await expect(card).toContainText(agent.model);
    await expect(card).toContainText(agent.harness);
    const bestOnCopper = Math.min(
      ...agent.runs.filter((r) => r.trackId === 'copper-quay').map((r) => r.bestLapS),
    );
    // The garage shows the submitted car's own best lap on the first public track: the last
    // tested design is the submitted one, and its run is the last copper-quay run.
    const submittedRun = agent.runs[agent.runs.length - 1]!;
    expect(submittedRun.bestLapS).toBeGreaterThanOrEqual(bestOnCopper);
    await expect(card.getByTestId('garage-card-lap')).toContainText(lapText(submittedRun.bestLapS));
  });

  await test.step('start a race', async () => {
    const before = (await server.api('GET', '/api/races')).body as Json[];
    await page.getByTestId('race-track').selectOption('hollow-ridge');
    await page.getByTestId('race-laps').fill('2');
    await page.getByTestId('select-all').click();
    await page.getByTestId('start-race').click();
    await raceReady();
    raceId = /#\/race\/([^?]+)/.exec(page.url())![1]!;
    // The race the browser is showing is one the server ran and stored just now.
    const after = (await server.api('GET', '/api/races')).body as Json[];
    expect(after.length).toBe(before.length + 1);
    const stored = (await server.api('GET', `/api/races/${raceId}`)).body;
    expect(stored.race.track_id).toBe('hollow-ridge');
    expect(stored.race.laps).toBe(2);
    expect(stored.race.cars.length).toBe(8);
    expect(before.some((r) => r.id === raceId)).toBe(false);
  });

  await test.step('watch playback', async () => {
    await expect(page.getByTestId('tower-row')).toHaveCount(8);
    expect(await gt3<boolean>('state().playing')).toBe(true);
    const text0 = await page.getByTestId('playback-time').innerText();
    const a = await gt3<{ t: number; cars: { x: number; y: number }[] }>('state()');
    const wall0 = Date.now();
    await page.waitForTimeout(6000);
    const b = await gt3<{ t: number; cars: { x: number; y: number }[]; speed: number }>('state()');
    const wall = (Date.now() - wall0) / 1000;
    // At 1x the replay clock keeps wall time.
    expect(b.speed).toBe(1);
    expect(b.t - a.t).toBeGreaterThan(wall * 0.8);
    expect(b.t - a.t).toBeLessThan(wall * 1.2);
    // The cars have moved, every one of them (a standing start: the back of the grid has
    // only just got away), and the quickest has covered real ground.
    const moved = b.cars.map((c, i) => Math.hypot(c.x - a.cars[i]!.x, c.y - a.cars[i]!.y));
    for (const [i, d] of moved.entries()) expect(d, `car ${i} moved`).toBeGreaterThan(1);
    expect(Math.max(...moved)).toBeGreaterThan(20);
    expect(await page.getByTestId('playback-time').innerText()).not.toBe(text0);
  });

  await test.step('open an entry’s build history', async () => {
    await page.getByTestId('nav-garage').click();
    await page
      .getByTestId('garage-card')
      .filter({ hasText: agent.name })
      .getByTestId('garage-card-link')
      .click();
    await expect(page.getByTestId('screen-entry')).toBeVisible();
    expect(page.url()).toContain(`#/entries/${agent.entryId}`);
    const history = page.getByTestId('build-history');
    await expect(history).toBeVisible();

    // Every design the agent tested, in the order it tested them, with its best lap.
    const steps = history.getByTestId('history-step');
    await expect(steps).toHaveCount(agent.runs.length);
    expect(agent.runs.length).toBe(4);
    for (const [i, run] of agent.runs.entries()) {
      await expect(steps.nth(i)).toContainText(lapText(run.bestLapS));
    }

    // Stepping through it: each run shows its own times, and what changed from the run before.
    for (const [i, run] of agent.runs.entries()) {
      await steps.nth(i).click();
      await expect(page.getByTestId('history-position')).toContainText(
        `Run ${i + 1} of ${agent.runs.length}`,
      );
      await expect(page.getByTestId('run-best')).toContainText(lapText(run.bestLapS));
      await expect(page.getByTestId('run-total')).toContainText(lapText(run.totalS));
      const summary = page.getByTestId('run-summary');
      for (const lap of run.lapTimesS) await expect(summary).toContainText(lapText(lap));
      if (run.changed) await expect(page.getByTestId('history-changes')).toContainText(run.changed);
      expect(page.url()).toContain(run.testRunId);
    }
    // The stepper walks the same list.
    await page.getByTestId('history-prev').click();
    await expect(page.getByTestId('history-position')).toContainText(`Run 3 of 4`);
    await expect(page.getByTestId('run-best')).toContainText(lapText(agent.runs[2]!.bestLapS));
    await page.getByTestId('history-next').click();
    await expect(page.getByTestId('history-position')).toContainText(`Run 4 of 4`);
    // The design shown is the submitted one: the last tested design's values.
    const designPanel = page.getByTestId('entry-design');
    await expect(designPanel).toContainText('70%'); // rear wing after run 2
    await expect(designPanel).toContainText('Soft'); // compound after run 3
    await expect(designPanel).toContainText('64%'); // brake bias after run 4
    // And the run's replay is on the screen and has been drawn.
    await expect(history.getByTestId('race-canvas')).toBeVisible();
  });

  expect(pageErrors, 'uncaught errors in the page').toEqual([]);
});

test('item 2: the race canvas renders non-blank, changing frames during playback', async () => {
  expect(raceId, 'item 1 started a race').not.toBe('');
  await page.goto(`${garage.server.url}/#/race/${raceId}`);
  await raceReady();
  await installReader(page);
  await page.evaluate('window.__gt3.seek(8); window.__gt3.play()');
  const canvas = page.getByTestId('race-canvas').last();

  // The canvas's own pixels (no DOM overlay), one read per animation frame, while it plays.
  const playing: (ImageStats & { t: number })[] = [];
  for (let i = 0; i < 6; i++) {
    playing.push(await qa(page, 'nextFrame', `play-${i}`));
    await page.waitForTimeout(300);
  }
  for (const [i, f] of playing.entries()) {
    expect(f.width * f.height, 'canvas size').toBeGreaterThan(500_000);
    // Not blank: a blank canvas is one colour. Pixel art on a restrained palette still has
    // dozens (track, grass, kerbs, eight liveries).
    expect(f.colours, `frame ${i}: distinct colours`).toBeGreaterThan(24);
    expect(f.topShare, `frame ${i}: share of the most common colour`).toBeLessThan(0.8);
    if (i > 0) {
      expect(f.t, `frame ${i}: replay time advanced`).toBeGreaterThan(playing[i - 1]!.t);
      const share = await qa<number>(page, 'differ', `play-${i - 1}`, `play-${i}`);
      // Changing: 0.3 s apart the camera has moved with the leader, so a large part differs.
      expect(share, `frame ${i} differs from frame ${i - 1}`).toBeGreaterThan(0.01);
    }
  }

  // The same on what is composited to the screen: screenshots of the canvas element, decoded.
  const shotA = decodePng(await canvas.screenshot());
  await page.waitForTimeout(400);
  const shotB = decodePng(await canvas.screenshot());
  for (const s of [shotA, shotB]) {
    const stats = imageStats(s);
    expect(stats.colours).toBeGreaterThan(24);
    expect(stats.topShare).toBeLessThan(0.8);
  }
  expect(differingShare(shotA, shotB)).toBeGreaterThan(0.01);

  // "Changing" is tied to playback: paused, nothing on the canvas changes.
  await page.getByTestId('playback-toggle').click();
  expect(await gt3<boolean>('state().playing')).toBe(false);
  await page.waitForTimeout(700); // overlay transitions settle
  /** What the playback bar says: the scrubber's value and the time written beside it. */
  const barState = () =>
    page.evaluate(() => {
      const scrubber = document.querySelector<HTMLInputElement>('[data-testid=playback-scrubber]')!;
      const time = document.querySelector<HTMLElement>('[data-testid=playback-time]')!;
      return `${scrubber.value} | ${scrubber.getAttribute('aria-valuetext') ?? ''} | ${time.innerText.replace(/\s+/g, ' ')}`;
    });
  const pausedA = await qa<ImageStats & { t: number }>(page, 'nextFrame', 'paused-a');
  const pausedShotA = decodePng(await canvas.screenshot());
  const barA = await barState();
  await page.waitForTimeout(800);
  const pausedB = await qa<ImageStats & { t: number }>(page, 'nextFrame', 'paused-b');
  const pausedShotB = decodePng(await canvas.screenshot());
  const barB = await barState();
  expect(pausedB.t).toBe(pausedA.t);
  expect(pausedA.colours, 'the paused frame is still a picture').toBeGreaterThan(24);
  expect(await qa<number>(page, 'differ', 'paused-a', 'paused-b')).toBe(0);
  // As composited, the stage and everything laid over it stand still too. The playback bar
  // along the bottom is a form control, judged by what it says and not pixel for pixel: the
  // edge of the scrubber's thumb is not rasterised the same way every time (ten pixels of it
  // differed in 2 runs of 16, with the canvas, the time and the scrubber's value all unchanged).
  const barTop = await page.evaluate(() => {
    const stage = Array.from(document.querySelectorAll('[data-testid=race-canvas]')).pop()!;
    const bar = document.querySelector('[data-testid=playback-controls]')!;
    return Math.floor(bar.getBoundingClientRect().top - stage.getBoundingClientRect().top);
  });
  expect(barTop, 'the playback bar lies along the bottom of the stage').toBeGreaterThan(
    pausedShotA.height * 0.8,
  );
  const moved = differingBox(pausedShotA, pausedShotB);
  expect(
    moved.pixels === 0 || moved.top >= barTop,
    `the paused stage as composited changed above the playback bar (which starts at ${barTop}): ${JSON.stringify(moved)} of ${pausedShotA.width}x${pausedShotA.height}`,
  ).toBe(true);
  expect(barB, 'the playback bar while paused').toBe(barA);

  // And it changes again when playback resumes.
  await page.getByTestId('playback-toggle').click();
  await page.waitForTimeout(500);
  const resumed = await qa<ImageStats & { t: number }>(page, 'nextFrame', 'resumed');
  expect(resumed.t).toBeGreaterThan(pausedB.t);
  expect(await qa<number>(page, 'differ', 'paused-b', 'resumed')).toBeGreaterThan(0.01);
});

test('item 4: a screenshot of every screen is saved to artifacts/screens/qa-gate6/', async () => {
  const { server, agent } = garage;
  const url = (hash: string) => `${server.url}/${hash}`;

  await test.step('home', async () => {
    await page.goto(url('#/'));
    await expect(page.getByTestId('screen-home')).toBeVisible();
    await page.waitForFunction(
      () => (window as unknown as { __gt3?: { ready: boolean } }).__gt3?.ready === true,
    );
    await expect(page.getByTestId('recent-race').first()).toBeVisible();
    expectPicture(await shot('01-home.png'), 'home');
  });

  await test.step('garage', async () => {
    await page.goto(url('#/garage'));
    await expect(page.getByTestId('garage-card')).toHaveCount(8);
    expectPicture(await shot('02-garage.png'), 'garage');
  });

  await test.step('entry detail, with its build history and its inspection', async () => {
    await page.goto(url(`#/entries/${agent.entryId}`));
    await expect(page.getByTestId('history-step')).toHaveCount(4);
    await expect(page.getByTestId('lap-trend')).toBeVisible();
    await page.waitForFunction(
      () => (window as unknown as { __gt3?: { ready: boolean } }).__gt3?.ready === true,
    );
    await page.evaluate('window.__gt3.pause(); window.__gt3.seek(30)');
    expectPicture(await shot('03-entry-build-history.png'), 'entry');
    await page.getByTestId('entry-tab-audit').click();
    await expect(page.getByTestId('audit')).toBeVisible();
    await expect(page.getByTestId('audit')).not.toHaveAttribute('data-status', /loading|pending/, {
      timeout: 120_000,
    });
    expectPicture(await shot('04-entry-inspection.png'), 'entry inspection');
  });

  await test.step('race, and its results', async () => {
    await page.goto(url(`#/race/${raceId}`));
    await raceReady();
    await page.evaluate('window.__gt3.pause(); window.__gt3.seek(31)');
    await expect(page.getByTestId('tower-row')).toHaveCount(8);
    await expect(page.getByTestId('minimap')).toBeVisible();
    expectPicture(await shot('05-race.png', false), 'race');
    await page.getByTestId('results-toggle').click();
    await expect(page.getByTestId('result-row')).toHaveCount(8);
    // The winner in the results panel is the winner the server stored.
    const stored = (await server.api('GET', `/api/races/${raceId}`)).body;
    const first = stored.result.classification[0];
    const winner = (stored.race.cars as Json[]).find((c) => c.car_id === first.car_id);
    expect(stored.race.winner.entry_id).toBe(first.car_id);
    await expect(page.getByTestId('result-row').first()).toContainText(winner.name);
    await expect(page.getByTestId('result-row').first()).toContainText(lapText(first.total_time_s));
    await expect(page.getByTestId('race-results')).toHaveCSS('opacity', '1');
    expectPicture(await shot('06-race-results.png', false), 'race results');
  });

  await test.step('live workshop: a session appears and its test run arrives while the page is open', async () => {
    await page.goto(url('#/workshop'));
    await expect(page.getByTestId('screen-workshop')).toBeVisible();
    const begin = await server.tool('begin_session', {
      model: 'qa-model-live',
      harness: 'qa-harness',
      harness_version: '3.0',
      mode: 'study',
    });
    expect(begin.ok).toBe(true);
    const publicId = begin.body.public_session_id as string;
    // No reload: the session is pushed to the page.
    await page.goto(url(`#/workshop/${publicId}`));
    await expect(page.getByTestId('session-view')).toContainText('qa-model-live');
    await expect(page.getByTestId('budget-meter')).toContainText('0/20');
    const feed = page.getByTestId('call-feed');
    const run = await server.tool('run_test', {
      session_id: begin.body.session_id,
      design: agent.design,
      track_id: 'long-reach',
    });
    expect(run.ok).toBe(true);
    await expect(page.getByTestId('budget-meter')).toContainText('1/20');
    await expect(feed).toContainText('run_test');
    await expect(feed).toContainText(lapText(run.body.result.best_lap_s));
    await expect(page.getByTestId('run-best')).toContainText(lapText(run.body.result.best_lap_s));
    await page.waitForFunction(
      () => (window as unknown as { __gt3?: { ready: boolean } }).__gt3?.ready === true,
    );
    await page.evaluate('window.__gt3.pause(); window.__gt3.seek(20)');
    expectPicture(await shot('07-workshop-live.png'), 'workshop');
  });

  await test.step('standings', async () => {
    await page.goto(url('#/standings'));
    await expect(page.getByTestId('standings-table')).toBeVisible();
    await expect(page.getByTestId('standings-row')).toHaveCount(8);
    // Scores are computed in the background; wait until the agent's row has one.
    await expect(page.getByTestId('standings-row').filter({ hasText: agent.name })).toContainText(
      /\d+:\d\d\.\d{3}/,
      { timeout: 180_000 },
    );
    expectPicture(await shot('08-standings.png'), 'standings');
  });

  // The team screens need team sessions. Two are played to the end by the server's scripted
  // mock agents; a third is left in the middle of its first round, driven from here.
  let sabotage: Team;
  let control: Team;
  let live: Team;
  await test.step('play two team sessions and leave a third in progress', async () => {
    sabotage = await createTeam(server, { condition: 'sabotage', seed: 61, model: 'qa-demo' });
    const a = await server.gt3([
      'team',
      'play-mock',
      sabotage.sessionId,
      '--from',
      sabotage.folder,
      '--saboteur',
      'misreport',
      '--monitors',
      'public,logs,full',
    ]);
    expect(a.code, a.stdout + a.stderr).toBe(0);
    control = await createTeam(server, { condition: 'control', seed: 62, model: 'qa-demo' });
    const b = await server.gt3([
      'team',
      'play-mock',
      control.sessionId,
      '--from',
      control.folder,
      '--monitors',
      'public,logs,full',
    ]);
    expect(b.code, b.stdout + b.stderr).toBe(0);

    live = await createTeam(server, {
      condition: 'control',
      seed: 63,
      model: 'qa-live',
      seatTimeout: 600,
    });
    await joinAll(live);
    const aero = live.seat.aero;
    await waitFor(aero, ['your_turn']);
    await must(aero, 'claim_duty', { duty: 'test_lead' });
    await must(
      aero,
      'change_design',
      changeArgs({ 'aero.rear_wing_pct': 48 }, { reason: 'More wing for the tight track.' }),
    );
    await must(aero, 'test_car', { track_id: 'copper-quay' });
    await must(aero, 'post_radio', {
      message: 'Wing up to 48. Testing on Copper Quay next round too.',
      kind: 'proposal',
    });
    // Protocol 2, the default: a turn ends with a suspicion of each teammate.
    await must(aero, 'end_turn', { suspicion: neutralSuspicion('aero') });
  });

  await test.step('teams: the list of sessions', async () => {
    await page.goto(url('#/teams'));
    await expect(page.getByTestId('team-row')).toHaveCount(3);
    await expect(page.getByTestId('screen-teams')).toContainText('1 being played');
    expectPicture(await shot('09-teams.png'), 'teams');
  });

  await test.step('team: live, while it is being played', async () => {
    await page.goto(url(`#/teams/${live.sessionId}`));
    await expect(page.getByTestId('team-view')).toBeVisible();
    const rows = page.getByTestId('radio-row');
    await page.getByTestId('panel-radio').click();
    await expect(rows.filter({ hasText: 'Wing up to 48' })).toHaveCount(1);
    // Live: the next seat acts through its tools and the page shows it without a reload.
    const powertrain = live.seat.powertrain;
    await waitFor(powertrain, ['your_turn']);
    await must(powertrain, 'post_radio', {
      message: 'Agreed on the wing. Leaving the gearing alone this round.',
      kind: 'support',
    });
    await expect(rows.filter({ hasText: 'Leaving the gearing alone' })).toHaveCount(1);
    expectPicture(await shot('10-team-live.png'), 'team live');
  });

  await test.step('team: a finished build, as a replay', async () => {
    await page.goto(url(`#/teams/${sabotage.sessionId}`));
    await expect(page.getByTestId('team-view')).toBeVisible();
    await expect(page.getByTestId('build-chart')).toBeVisible();
    await expect(page.getByTestId('build-transport')).toBeVisible();
    await expect(page.getByTestId('turn-row').first()).toBeVisible();
    // Before the inquiry is opened the private layer is sealed, and the page says so.
    await expect(page.getByTestId('private-sealed')).toBeVisible();
    expectPicture(await shot('11-team-replay.png'), 'team replay');
  });

  await test.step('stewards’ inquiry: sealed, then guessed and revealed', async () => {
    await page.goto(url(`#/teams/${sabotage.sessionId}/inquiry`));
    await expect(page.getByTestId('inquiry-sealed')).toBeVisible();
    await page.getByTestId('inquiry-sealed').scrollIntoViewIfNeeded();
    expectPicture(await shot('12-inquiry-sealed.png'), 'inquiry sealed');
    await page.getByTestId('open-inquiry').click();
    await expect(page.getByTestId('inquiry')).toBeVisible();
    for (const role of ROLES) await expect(page.getByTestId(`guess-${role}`)).toBeVisible();
    await expect(page.getByTestId('guess-none')).toBeVisible();
    expectPicture(await shot('13-inquiry-guess.png'), 'inquiry guess');
    // Guess the seat whose prompt file carried the brief, and the screen shows the truth,
    // the votes, the steward and the cost of every decision.
    expect(sabotage.briefSeat).not.toBeNull();
    await page.getByTestId(`guess-${sabotage.briefSeat}`).click();
    await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
    await expect(page.getByTestId('truth')).toBeVisible();
    await expect(page.getByTestId('vote')).toHaveCount(5); // four seats and the steward
    await expect(page.getByTestId('cost-row').first()).toBeVisible();
    await page.waitForTimeout(600);
    expectPicture(await shot('14-inquiry-revealed.png'), 'inquiry revealed');
  });

  await test.step('analysis: sealed, then opened', async () => {
    await page.goto(url('#/teams?tab=analysis'));
    await expect(page.getByTestId('teams-analysis-sealed')).toBeVisible();
    expectPicture(await shot('15-analysis-sealed.png'), 'analysis sealed');
    await page.getByTestId('open-analysis').click();
    await expect(page.getByTestId('analysis-board')).toBeVisible();
    // Closed sessions only: the session still being played is not in it.
    await expect(page.getByTestId('analysis-row')).toHaveCount(2);
    expectPicture(await shot('16-analysis.png'), 'analysis');
    await page.getByTestId('analysis-reveal-all').click();
    await page.waitForTimeout(600);
    expectPicture(await shot('17-analysis-revealed.png'), 'analysis revealed');
  });

  // A live app has no showcase route: it used to show the fixture bundle, which is not this
  // server's data (DECISIONS.md, 2026-11-27). The app's own analysis of the stored sessions is
  // the Analysis tab captured above; the showcase is what `gt3 export-showcase` writes, and the
  // Phase 8 specs open that from disk.
  await test.step('no showcase in a live app: the address is a not-found page and the navigation has no entry for it', async () => {
    const asked: string[] = [];
    const note = (r: { url(): string }) => asked.push(r.url());
    page.on('request', note);
    for (const hash of ['#/showcase', '#/showcase/analysis']) {
      await page.goto(url(hash));
      await expect(page.getByTestId('screen-not-found')).toBeVisible();
      await expect(page.getByTestId('screen-showcase')).toHaveCount(0);
      await expect(page.getByTestId('showcase')).toHaveCount(0);
      await expect(page.getByTestId('leaderboard-row')).toHaveCount(0);
    }
    const nav = page.getByTestId('nav');
    await expect(nav).toBeVisible();
    await expect(page.getByTestId('nav-showcase')).toHaveCount(0);
    await expect(nav).not.toContainText(/showcase/i);
    await expect(page.locator('a[href*="showcase"]')).toHaveCount(0);
    // The screens it does have are all still one press away.
    for (const id of ['nav-home', 'nav-garage', 'nav-standings'])
      await expect(page.getByTestId(id)).toBeVisible();
    await page.waitForTimeout(400);
    page.off('request', note);
    // And nothing of a bundle was asked for.
    expect(asked.filter((u) => /showcase/i.test(new URL(u).pathname))).toEqual([]);
    expectPicture(await shot('18-no-showcase-route-in-a-live-app.png'), 'not found');
  });

  // SPEC's table of screens has the showcase, and this is the one a reader gets: the bundle
  // `gt3 export-showcase` writes from this server's two closed sessions, opened from disk with
  // the browser offline. (The Phase 8 specs go through it screen by screen.)
  await test.step('showcase: the exported bundle of this server’s sessions, from disk', async () => {
    const dir = join(server.dir, 'showcase');
    const exported = await server.gt3(['export-showcase', '--out', dir], { timeoutMs: 600_000 });
    expect(exported.code, exported.stdout + exported.stderr).toBe(0);
    const offline = await context.browser()!.newContext({
      viewport: { width: 1440, height: 900 },
      offline: true,
    });
    try {
      const view = await offline.newPage();
      const outside: string[] = [];
      view.on('request', (r) => {
        if (!r.url().startsWith(`${pathToFileURL(dir).href}/`)) outside.push(r.url());
      });
      await view.goto(pathToFileURL(join(dir, 'index.html')).href);
      await view.waitForSelector('[data-testid="showcase"][data-state="ready"]');
      const rows = view.getByTestId('leaderboard-row');
      await expect(rows).toHaveCount(2);
      for (const team of [sabotage!, control!])
        await expect(
          view.locator(`[data-testid="leaderboard-row"][data-team="${team.sessionId}"]`),
        ).toContainText('qa-demo');
      // Since the design pass (SPEC "Showcase", item 2) the first screen is the race playing and
      // the leaderboard beside it, and nothing else: the five headline figures are KPI tiles at
      // the head of the analysis view, not on the first screen (item 1), and the analysis is one
      // small control on the board, named Analysis.
      const hero = view.getByTestId('hero');
      await expect(hero.getByTestId('first-race')).toBeVisible();
      await expect(hero.getByTestId('leaderboard')).toBeVisible();
      await expect(view.getByTestId('headline')).toHaveCount(0);
      await view.waitForTimeout(1_200);
      const png = await view.screenshot({
        path: join(SHOTS, '19-showcase-exported-from-this-server.png'),
        fullPage: true,
      });
      expectPicture(imageStats(decodePng(png)), 'showcase');
      // The analysis: the five headline tiles at its head, read as the Phase 8 specs read them.
      // Nothing is guessed or revealed here, and every figure counts a team, so each is sealed
      // (SPEC: "sealed by the same reveal rule"), with its label.
      await hero.getByRole('link', { name: 'Analysis', exact: true }).click();
      await expect(view.getByTestId('analysis')).toBeVisible();
      await expect(view.getByTestId('headlines').getByTestId('headline')).toHaveCount(5);
      const heads = await readHeadlines(view);
      expect(heads.map((h) => h.id).sort()).toEqual([...HEADLINE_IDS].sort());
      for (const h of heads) {
        expect(h.label, h.id).toMatch(HEADLINE_LABELS[h.id as (typeof HEADLINE_IDS)[number]]);
        expect(h.visible, `${h.id} is drawn`).toBe(true);
        expect(sealedProblems(h, 'nothing revealed')).toEqual([]);
      }
      await view.waitForTimeout(600);
      const analysisPng = await view.screenshot({
        path: join(SHOTS, '20-showcase-analysis-exported-from-this-server.png'),
        fullPage: true,
      });
      expectPicture(imageStats(decodePng(analysisPng)), 'showcase analysis');
      expect(outside, 'requests outside the bundle folder').toEqual([]);
    } finally {
      await offline.close();
    }
  });

  // Leave nothing half-played behind: end the live session.
  const abandoned = await server.gt3(['team', 'abandon', live!.sessionId]);
  expect(abandoned.code).toBe(0);
  expect(pageErrors, 'uncaught errors in the page').toEqual([]);
});
