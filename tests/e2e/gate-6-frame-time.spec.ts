/**
 * Phase 6 gate, item 3: render time per frame is under 16 ms at the 95th percentile with 8
 * cars (BUILD.md, "Phase 6: Web UI").
 *
 * What is measured, in headless Chromium at 1440x900, during playback of a stored 8-car race
 * at 1x:
 *
 * A. QA's own figure. Before the app loads, `requestAnimationFrame` is wrapped so that the
 *    time spent inside every animation-frame callback is summed per frame. That is all the
 *    script work the page does to produce a frame (the scene update, the render call, the
 *    overlay writes, and anything else the app hangs on the frame), whoever wrote it.
 * B. The renderer's own figure, `window.__gt3.frameTimes()`: per frame, the time around the
 *    scene update, `app.render()` and the per-frame DOM overlay writes (packages/web/README.md).
 * C. For the record, not against the 16 ms bar: the interval between delivered frames. With
 *    vsync at 60 Hz it cannot be under 16.7 ms, so it is reported with the share of frames
 *    that took more than one and a half display periods (a dropped frame).
 *
 * The gate's bar, 16 ms at the 95th percentile, is applied to A and to B, over at least 600
 * consecutive frames, in two views: the leader camera from the start of the race (the whole
 * grid in view, the launch, the first corners) and the pack camera (every car in view).
 *
 * The numbers and the machine's load average are written to
 * artifacts/screens/qa-gate6/frame-time.json. The bar is wall time: on a machine that is busy
 * with other suites the figures rise, and the file says how busy it was.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadavg, cpus } from 'node:os';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { repoRoot } from '../gates/support/product.js';
import {
  percentile,
  signIn,
  startRace,
  startWithGarage,
  type Garage,
  type StoredRace,
} from './support/gate6-fixture.js';

const SHOTS = join(repoRoot, 'artifacts', 'screens', 'qa-gate6');
const FRAMES = 700; // at least 600, with room
const BAR_MS = 16;

let garage: Garage;
let race: StoredRace;
let context: BrowserContext;
let page: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  garage = await startWithGarage('gate6-frames');
  race = await startRace(garage.server, garage.entryIds, 'copper-quay', 3, 3);
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    const record = { work: [] as number[], stamps: [] as number[], on: false };
    (window as unknown as { __qaFrames: typeof record }).__qaFrames = record;
    const raf = window.requestAnimationFrame.bind(window);
    let stamp = -1;
    let work = 0;
    window.requestAnimationFrame = (callback: FrameRequestCallback): number =>
      raf((ts) => {
        // Every callback of one frame gets the same timestamp: a new one starts a new frame.
        if (ts !== stamp) {
          if (stamp >= 0 && record.on) {
            record.work.push(work);
            record.stamps.push(stamp);
          }
          stamp = ts;
          work = 0;
        }
        const t0 = performance.now();
        try {
          callback(ts);
        } finally {
          work += performance.now() - t0;
        }
      });
  });
  page = await context.newPage();
});

test.afterAll(async () => {
  await context?.close();
  await garage?.server.stop();
});

interface Window1 {
  label: string;
  frames: number;
  /** A: script time inside animation-frame callbacks, per frame, ms. */
  work: { p50: number; p95: number; max: number };
  /** B: the renderer's own per-frame render time, ms. */
  render: { p50: number; p95: number; max: number };
  /** C: time between delivered frames, ms. */
  interval: { p50: number; p95: number; max: number; over_25ms_share: number };
  replay_seconds: number;
  wall_seconds: number;
}

const summary = (values: number[]) => ({
  p50: +percentile(values, 50).toFixed(3),
  p95: +percentile(values, 95).toFixed(3),
  max: +Math.max(...values).toFixed(3),
});

async function measure(label: string): Promise<Window1> {
  const t0 = await page.evaluate<number>('window.__gt3.time()');
  const wall0 = Date.now();
  await page.evaluate(() => {
    const r = (
      window as unknown as { __qaFrames: { work: number[]; stamps: number[]; on: boolean } }
    ).__qaFrames;
    r.work.length = 0;
    r.stamps.length = 0;
    r.on = true;
  });
  await page.waitForFunction(
    (n) => (window as unknown as { __qaFrames: { work: number[] } }).__qaFrames.work.length >= n,
    FRAMES,
    { timeout: 120_000, polling: 250 },
  );
  const got = await page.evaluate((n) => {
    const r = (
      window as unknown as { __qaFrames: { work: number[]; stamps: number[]; on: boolean } }
    ).__qaFrames;
    r.on = false;
    const g = (
      window as unknown as {
        __gt3: {
          frameTimes(): number[];
          time(): number;
          state(): { playing: boolean; speed: number; cars: unknown[] };
        };
      }
    ).__gt3;
    return {
      work: r.work.slice(0, n),
      stamps: r.stamps.slice(0, n),
      // The renderer keeps its last 1200 frames; the last n are this window's.
      render: g.frameTimes().slice(-n),
      t: g.time(),
      state: g.state(),
    };
  }, FRAMES);
  const wall = (Date.now() - wall0) / 1000;
  // It was playing an 8-car race at 1x for the whole window.
  expect(got.state.playing, `${label}: still playing`).toBe(true);
  expect(got.state.speed).toBe(1);
  expect(got.state.cars.length).toBe(8);
  expect(got.work.length).toBe(FRAMES);
  expect(got.render.length).toBe(FRAMES);
  expect(got.t - t0, `${label}: replay time advanced with wall time`).toBeGreaterThan(wall * 0.8);
  const intervals = got.stamps.slice(1).map((s, i) => s - got.stamps[i]!);
  return {
    label,
    frames: FRAMES,
    work: summary(got.work),
    render: summary(got.render),
    interval: {
      ...summary(intervals),
      over_25ms_share: +(intervals.filter((d) => d > 25).length / intervals.length).toFixed(4),
    },
    replay_seconds: +(got.t - t0).toFixed(2),
    wall_seconds: +wall.toFixed(2),
  };
}

test('item 3: render time per frame is under 16 ms at the 95th percentile with 8 cars', async () => {
  expect(race.replay.cars.length).toBe(8);
  const loadBefore = loadavg();

  await signIn(page, garage.server);
  await page.goto(`${garage.server.url}/#/race/${race.raceId}`);
  await page.waitForSelector('[data-testid=screen-race]');
  await page.waitForFunction(
    () => (window as unknown as { __gt3?: { ready: boolean } }).__gt3?.ready === true,
  );
  await expect(page.getByTestId('tower-row')).toHaveCount(8);

  // View 1: the leader camera, from the start of the race.
  await page.getByTestId('camera-leader').click();
  await page.getByTestId('playback-speed-1').click();
  await page.getByTestId('playback-restart').click();
  await page.waitForTimeout(300);
  const leader = await measure('leader camera, from the start');

  // View 2: the pack camera, which keeps every running car in view.
  await page.getByTestId('camera-pack').click();
  await page.waitForTimeout(1500); // the camera's own ease from one mode to the other
  const pack = await measure('pack camera');

  const loadAfter = loadavg();
  const report = {
    measured_at: new Date().toISOString(),
    browser: 'Chromium, headless (Playwright)',
    viewport: '1440x900, device pixel ratio 1',
    race: {
      id: race.raceId,
      track: race.trackId,
      laps: 3,
      seed: race.seed,
      cars: race.replay.cars.length,
    },
    bar_ms: BAR_MS,
    what: {
      work: 'script time inside requestAnimationFrame callbacks, summed per frame (QA wrapper)',
      render: 'window.__gt3.frameTimes(): scene update, app.render() and overlay writes',
      interval: 'time between delivered animation frames (vsync at 60 Hz gives 16.7 ms)',
    },
    cores: cpus().length,
    load_average_before: loadBefore.map((v) => +v.toFixed(2)),
    load_average_after: loadAfter.map((v) => +v.toFixed(2)),
    windows: [leader, pack],
  };
  writeFileSync(join(SHOTS, 'frame-time.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));

  for (const w of [leader, pack]) {
    expect(w.work.p95, `${w.label}: p95 of the script time per frame (A)`).toBeLessThan(BAR_MS);
    expect(w.render.p95, `${w.label}: p95 of the renderer's own frame time (B)`).toBeLessThan(
      BAR_MS,
    );
  }
});
