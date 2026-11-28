/**
 * Phase 6 gate, item 5: the visual checklist in SPEC.md ("Visual checklist for the race view")
 * ticked off item by item, with a screenshot each in artifacts/screens/qa-gate6/.
 *
 * A screenshot shows that something is on the screen; it does not show that it is the right
 * thing at the right moment. So each item also has a measurement taken from the race canvas's
 * own pixels (support/gate6-pixels.ts), set against the replay the server stored: the frame is
 * a pure function of the replay time, so a lockup the replay records at t must put smoke on
 * the track at t and none a moment before, a mark laid on lap 1 must still be there on the
 * last lap, and a car with a longer wheelbase must be drawn longer.
 *
 * The race: eight cars on Copper Quay (the tight track, where cars touch), three laps, from the
 * real server. The seeds are tried in order until one race has a lockup, a wheelspin moment
 * and a contact, and that seed is printed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { repoRoot, type Json } from '../gates/support/product.js';
import {
  FLAG,
  WING_PAIR,
  channel,
  flagRuns,
  lapText,
  playFreePlayEntry,
  pose,
  quiet,
  signIn,
  startRace,
  startWithGarage,
  type Garage,
  type Replay,
  type StoredRace,
} from './support/gate6-fixture.js';
import {
  decodePng,
  imageStats,
  installReader,
  qa,
  type FrameRead,
} from './support/gate6-pixels.js';

const SHOTS = join(repoRoot, 'artifacts', 'screens', 'qa-gate6');

let garage: Garage;
let race: StoredRace;
let mainRace: StoredRace;
let replay: Replay;
let geometry: Json;
let context: BrowserContext;
let page: Page;
/** Car index in the replay by entry name. */
let carOf: Record<string, number>;
let duration = 0;

// One worker, in file order (playwright.config.ts). Not `serial`: two tests at the end of this
// file are red on the product as it stands, and each must still run when the other fails.

const frameAt = (t: number) =>
  Math.max(0, Math.min(replay.frame_count - 1, Math.round(t / replay.dt_s)));
const timeOf = (frame: number) => frame * replay.dt_s;
const cars = () => replay.cars.map((_, i) => i);

/** Which of the three effects the checklist names a replay holds, during the race itself. */
function effectsIn(r: Replay): { lockup: boolean; wheelspin: boolean; contact: boolean } {
  const firstFinish = Math.min(
    ...r.events.filter((e) => e.type === 'finish').map((e) => e.t_s as number),
  );
  const during = (runs: [number, number][]) =>
    runs.some(([a]) => a * r.dt_s > 5 && a * r.dt_s < firstFinish - 5);
  const all = r.cars.map((_, i) => i);
  return {
    contact: r.events.some((e) => e.type === 'contact' && e.t_s > 5 && e.t_s < firstFinish - 5),
    lockup: all.some((c) => during(flagRuns(r, c, FLAG.lockup).filter(([a, b]) => b - a >= 2))),
    wheelspin: all.some((c) => during(flagRuns(r, c, FLAG.wheelspin))),
  };
}

/** The race in which each effect is looked for (often one race for all three). */
const effectRace: { lockup?: StoredRace; wheelspin?: StoredRace; contact?: StoredRace } = {};

/** Makes a stored race the one the helpers below read. */
function use(r: StoredRace): void {
  race = r;
  replay = r.replay;
  duration = replay.frame_count * replay.dt_s;
  carOf = Object.fromEntries(replay.cars.map((c, i) => [c.name, i]));
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  mkdirSync(SHOTS, { recursive: true });
  garage = await startWithGarage('gate6-checklist');
  const { server } = garage;
  // Two more cars that differ only in the rear wing. They take the place of two baselines.
  const bare = await playFreePlayEntry(server, 'nowing', WING_PAIR.nowing);
  const winged = await playFreePlayEntry(server, 'bigwing', WING_PAIR.bigwing);
  const entries = (await server.api('GET', '/api/entries')).body as Json[];
  const id = (name: string) => entries.find((e) => e.name === name)!.id as string;
  const field = [
    id('Reference'),
    id('Optimizer Unlimited'),
    garage.agent.entryId,
    ...garage.extras.map((e) => e.entryId),
    bare.entryId,
    winged.entryId,
  ];
  expect(field.length).toBe(8);

  // The grid is set by the server from the entry ids, which are new every run, so no seed
  // gives the same race twice. Seeds are tried in order until a lockup, a wheelspin moment
  // and a contact have each been seen in some race; the first race is the checklist's race.
  let first: StoredRace | null = null;
  const tried: number[] = [];
  for (
    let seed = 1;
    seed <= 40 && !(effectRace.lockup && effectRace.wheelspin && effectRace.contact);
    seed++
  ) {
    const candidate = await startRace(server, field, 'copper-quay', 3, seed);
    tried.push(seed);
    first ??= candidate;
    const has = effectsIn(candidate.replay);
    if (has.lockup) effectRace.lockup ??= candidate;
    if (has.wheelspin) effectRace.wheelspin ??= candidate;
    if (has.contact) effectRace.contact ??= candidate;
  }
  use(first!);
  mainRace = first!;
  console.log(
    `effects found: lockup in seed ${effectRace.lockup?.seed}, wheelspin in seed ${effectRace.wheelspin?.seed}, contact in seed ${effectRace.contact?.seed} (seeds tried: ${tried.join(', ')})`,
  );
  geometry = (await server.api('GET', '/api/tracks/copper-quay')).body;
  console.log(
    `checklist race: ${race.raceId}, copper-quay, 3 laps, seed ${race.seed}, grid ${replay.cars.map((c) => c.name).join(', ')}`,
  );

  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  await signIn(page, server);
});

test.afterAll(async () => {
  await context?.close();
  await garage?.server.stop();
});

const gt3 = <T>(expression: string): Promise<T> => page.evaluate<T>(`window.__gt3.${expression}`);

/** Opens a race (the checklist race unless another is given) paused, with the canvas reader installed. */
async function openRace(target: StoredRace = mainRace): Promise<void> {
  use(target);
  await page.goto(`${garage.server.url}/#/`);
  await page.goto(`${garage.server.url}/#/race/${target.raceId}`);
  await page.waitForSelector('[data-testid=screen-race]');
  await page.waitForFunction(
    () => (window as unknown as { __gt3?: { ready: boolean } }).__gt3?.ready === true,
  );
  await page.evaluate('window.__gt3.pause(); window.__gt3.setSpeed(1)');
  await installReader(page);
}

/** Points the camera at one car through its row in the timing tower. */
async function follow(car: number): Promise<void> {
  const button = page.locator(`[data-testid=tower-row][data-car="${car}"] button`);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  expect(await gt3<string>('state().camera')).toBe(`car:${replay.cars[car]!.car_id}`);
}

async function shot(name: string): Promise<void> {
  const png = await page.screenshot({ path: join(SHOTS, name) });
  const stats = imageStats(decodePng(png));
  expect(stats.colours, `${name}: distinct colours`).toBeGreaterThan(64);
  expect(stats.topShare, `${name}: one colour's share`).toBeLessThan(0.9);
}

const at = (name: string, t: number) => qa<FrameRead>(page, 'at', name, t);

/**
 * Saves a close-up of the canvas's own pixels round a point on the track, one tile per frame
 * named, left to right (before, then after), enlarged six times. The timing tower and the
 * car labels are DOM and are not in it.
 */
async function closeup(
  file: string,
  frames: string[],
  x: number,
  y: number,
  radius: number,
): Promise<void> {
  const url = await qa<string>(page, 'closeup', frames, x, y, radius, 6);
  const png = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  writeFileSync(join(SHOTS, file), png);
  const stats = imageStats(decodePng(png));
  expect(stats.colours, `${file}: distinct colours`).toBeGreaterThan(4);
}

/** Metres between two cars at a frame. */
function gap(a: number, b: number, frame: number): number {
  const p = pose(replay, a, frame);
  const q = pose(replay, b, frame);
  return Math.hypot(p.x - q.x, p.y - q.y);
}

test('checklist 1: pixel-art track surface, kerbs, run-off, and trackside dressing', async () => {
  await openRace();
  // A moment in a corner: the leader at the apex of the first corner on its second lap.
  const corner = geometry.corners[0];
  const leader = cars().sort(
    (a, b) =>
      channel(replay, b, frameAt(100), 'lap') - channel(replay, a, frameAt(100), 'lap') ||
      channel(replay, b, frameAt(100), 's_cm') - channel(replay, a, frameAt(100), 's_cm'),
  )[0]!;
  let frame = -1;
  for (let f = 0; f < replay.frame_count; f++) {
    if (
      channel(replay, leader, f, 'lap') === 1 &&
      Math.abs(channel(replay, leader, f, 's_cm') / 100 - corner.apex_m) < 2
    ) {
      frame = f;
      break;
    }
  }
  expect(frame).toBeGreaterThan(0);
  await follow(leader);
  const times = [timeOf(frame), timeOf(frame) + 7.3, timeOf(frame) + 21.1, 12.4, duration * 0.6];
  const palette: number[] = [];
  const totals: Record<string, Record<string, number>> = {
    track: {},
    edge: {},
    runoff: {},
    beyond: {},
  };
  for (const [i, t] of times.entries()) {
    const f = await at(`surface-${i}`, t);
    palette.push(f.colours);
    // Pixel art at one whole-number scale: the whole frame is made of 2x2 device-pixel
    // blocks on one grid. Exactly one of the four grid phases has no mixed block; a frame
    // with two pixel sizes, a non-integer scale or smoothing would have none.
    const blocks = await qa<{ ox: number; oy: number; cells: number; mixed: number }[]>(
      page,
      'blocks',
      `surface-${i}`,
    );
    const clean = blocks.filter((b) => b.mixed === 0);
    expect(clean.length, `frame at ${t.toFixed(1)} s: grid phases with no mixed 2x2 block`).toBe(1);
    for (const b of blocks.filter((x) => x.mixed !== 0)) {
      expect(b.mixed, 'the other phases cut through art pixels').toBeGreaterThan(b.cells * 0.01);
    }
    // A restrained palette: the frame is drawn from a palette, not from gradients.
    expect(f.colours).toBeLessThan(160);
    expect(f.colours).toBeGreaterThan(24);
    const bands = await qa<Record<string, Record<string, number>>>(
      page,
      'surface',
      `surface-${i}`,
      geometry.centerline,
      geometry.width_m / 2,
      4,
    );
    for (const [band, counts] of Object.entries(bands)) {
      for (const [cls, n] of Object.entries(counts))
        totals[band]![cls] = (totals[band]![cls] ?? 0) + n;
    }
  }
  console.log('checklist 1: colours per frame', palette.join(', '));
  console.log(
    'checklist 1: what is drawn where (samples, every 4th pixel, five frames)',
    JSON.stringify(totals),
  );
  const share = (band: string, ...classes: string[]) => {
    const all = Object.values(totals[band]!).reduce((a, b) => a + b, 0);
    return classes.reduce((a, c) => a + (totals[band]![c] ?? 0), 0) / all;
  };
  // The track surface is asphalt (with rubber on it), and almost nothing else.
  expect(share('track', 'asphalt', 'rubber', 'paint')).toBeGreaterThan(0.95);
  expect(share('track', 'grass')).toBeLessThan(0.01);
  // Kerbs: red and white along the edge of the track, and nowhere on the racing surface.
  expect(totals.edge!.kerb ?? 0).toBeGreaterThan(150);
  expect(totals.edge!.paint ?? 0).toBeGreaterThan(150);
  expect((totals.track!.kerb ?? 0) / Math.max(1, totals.edge!.kerb ?? 0)).toBeLessThan(0.05);
  // Run-off: beyond the edge it is grass and gravel, not asphalt.
  expect(share('runoff', 'grass', 'gravel')).toBeGreaterThan(0.6);
  expect(totals.runoff!.gravel ?? 0).toBeGreaterThan(300);
  expect(totals.runoff!.grass ?? 0).toBeGreaterThan(300);
  // Trackside dressing: things that are neither ground nor track stand beside the circuit.
  const dressing =
    (totals.runoff!.object ?? 0) +
    (totals.beyond!.object ?? 0) +
    (totals.runoff!.rubber ?? 0) +
    (totals.beyond!.rubber ?? 0);
  expect(dressing).toBeGreaterThan(500);

  await at('surface-shot', timeOf(frame));
  await shot('checklist-1-track-kerbs-runoff-dressing.png');
});

test('checklist 2: motion trails behind each car, longer at higher speed', async () => {
  await openRace();
  type Body = { length: number; tail: number; colours: { rgb: number[]; n: number }[] };
  /** The strongly coloured pixels of a car as it is drawn standing on the grid: its livery. */
  const liveryOf = async (car: number): Promise<{ colours: string[]; tail: number }> => {
    await follow(car);
    await at(`still-${car}`, 0);
    const body = await qa<Body>(page, 'outline', `still-${car}`, car, 4.5, 0.5);
    const colours = body.colours
      .filter((c) => Math.max(...c.rgb) - Math.min(...c.rgb) > 40)
      .map((c) => c.rgb.join(','));
    expect(
      colours.length,
      `${replay.cars[car]!.name}: livery colours in the car as drawn`,
    ).toBeGreaterThan(0);
    return { colours, tail: body.tail };
  };
  /**
   * The trail's length at a frame: how far back along the path the car has just driven (from
   * the replay) its livery's colours are still found on the road, measured from its tail.
   */
  const trailAt = async (
    car: number,
    livery: { colours: string[]; tail: number },
    f: number,
    name: string,
  ): Promise<number> => {
    await at(name, timeOf(f));
    const here = pose(replay, car, f);
    const points: [number, number][] = [];
    const back: number[] = [];
    let distance = 0;
    let previous = here;
    for (let k = 1; k <= 80 && f - k >= 0 && distance < 44; k++) {
      const p = pose(replay, car, f - k);
      distance += Math.hypot(p.x - previous.x, p.y - previous.y);
      previous = p;
      // Past the car's own tail and half a metre more, so the body is never counted.
      if (distance > livery.tail + 0.5) {
        points.push([p.x, p.y]);
        back.push(distance);
      }
    }
    const hits = await qa<boolean[]>(page, 'alongPath', name, points, 1.4, livery.colours);
    const furthest = hits.lastIndexOf(true);
    return furthest < 0 ? 0 : back[furthest]! - livery.tail;
  };
  // Every car's livery, and for each car the colours only it carries: a trail is followed
  // by those, so another car on the same piece of road cannot be mistaken for it. Two cars
  // that share a whole livery (the wing pair) are measured where the other is nowhere near.
  type Livery = { colours: string[]; tail: number };
  const liveriesOfField = async (): Promise<Livery[]> => {
    const out: Livery[] = [];
    for (const c of cars()) out.push(await liveryOf(c));
    return out;
  };
  let liveries = await liveriesOfField();
  const ownOf = (c: number) => {
    const elsewhere = new Set(
      cars()
        .filter((o) => o !== c)
        .flatMap((o) => liveries[o]!.colours),
    );
    const unique = liveries[c]!.colours.filter((k) => !elsewhere.has(k));
    const colours = unique.length ? unique : liveries[c]!.colours;
    const sharers = unique.length
      ? []
      : cars().filter((o) => o !== c && liveries[o]!.colours.some((k) => colours.includes(k)));
    // Clear road behind: no car sitting on the road this one has driven in the last half
    // second (it would cover the trail, which reaches back about a quarter of a second), and
    // no car with the same colours within 8 m of the last 44 m of it.
    const clear = (f: number) =>
      cars().every((o) => {
        if (o === c) return true;
        const q = pose(replay, o, f);
        let distance = 0;
        let previous = pose(replay, c, f);
        for (let k = 1; k <= 80 && f - k >= 0 && distance < 44; k++) {
          const p = pose(replay, c, f - k);
          distance += Math.hypot(p.x - previous.x, p.y - previous.y);
          previous = p;
          const d = Math.hypot(p.x - q.x, p.y - q.y);
          if (sharers.includes(o) ? d < 8 : k <= 10 && d < 4.5) return false;
        }
        return true;
      });
    return { livery: { colours, tail: liveries[c]!.tail }, clear };
  };

  /**
   * The grid follows from the entry ids, which are new every run, so the checklist race is a
   * different race every time. In some of them a slow car starts at the front and leads a
   * train to the flag: it then has no moment with clear road behind it, and its trail cannot
   * be told from the car that sits on it. Such a car is measured in a race of its own against
   * one other car, on the same track, by the same rule and against the same bars.
   */
  const raceOfTwo = async (name: string): Promise<number> => {
    const main = mainRace.replay.cars;
    const other = name === 'Reference' ? 'Optimizer Unlimited' : 'Reference';
    const idOf = (n: string) => main.find((c) => c.name === n)!.car_id;
    const duel = await startRace(garage.server, [idOf(name), idOf(other)], 'copper-quay', 3, 1);
    await openRace(duel);
    liveries = await liveriesOfField();
    console.log(
      `checklist 2: ${name} has no moment with clear road behind in the checklist race; measured in a race of two (${duel.raceId}) against ${other}`,
    );
    return carOf[name]!;
  };
  const backToTheField = async (): Promise<void> => {
    await openRace();
    liveries = await liveriesOfField();
  };

  type Band = { speed: number; t: number; length: number; n: number; min: number; max: number };
  // One car, at a standstill and at four speeds across what it reaches on this track.
  const readBands = async (
    car: number,
  ): Promise<{ measured: Band[]; all: { speed: number; length: number }[]; top: number }> => {
    const { livery, clear: alone } = ownOf(car);
    await follow(car);
    expect(channel(replay, car, 0, 'speed_cms')).toBe(0);
    expect(await trailAt(car, livery, 0, 'trail-still'), 'trail length at a standstill').toBe(0);
    let top = 0;
    for (let f = 0; f < replay.frame_count; f++)
      top = Math.max(top, channel(replay, car, f, 'speed_cms') / 100);
    const bands: [number, number][] = [
      [0.3, 0.45],
      [0.5, 0.65],
      [0.7, 0.85],
      [0.85, 1.0],
    ].map(([a, b]) => [a! * top, b! * top]);
    // A trail's far end is thinned out in a dither, so how far its last visible pixel reaches
    // differs from frame to frame at one speed. Each band is therefore measured at up to twelve
    // moments spread over the race and judged on the mean, which is what the eye gets from
    // sixty frames a second; the spread of the single frames is printed beside it.
    const measured: Band[] = [];
    const all: { speed: number; length: number }[] = [];
    for (const [lo, hi] of bands) {
      const frames: number[] = [];
      for (let f = 100; f < replay.frame_count - 60 && frames.length < 12; f++) {
        const v = channel(replay, car, f, 'speed_cms') / 100;
        // Near enough a steady speed: within 3 m/s of what it was half a second earlier.
        if (v < lo || v > hi || Math.abs(channel(replay, car, f - 10, 'speed_cms') / 100 - v) > 3)
          continue;
        if (!alone(f)) continue;
        if (frames.length && f - frames[frames.length - 1]! < 40) continue;
        frames.push(f);
      }
      // In traffic a band can have no moment with clear road behind; it is then left out, and
      // the test needs three of the four (below).
      if (frames.length === 0) continue;
      const lengths: { f: number; length: number }[] = [];
      for (const f of frames)
        lengths.push({ f, length: await trailAt(car, livery, f, `trail-${f}`) });
      for (const l of lengths)
        all.push({ speed: channel(replay, car, l.f, 'speed_cms') / 100, length: l.length });
      const mean = lengths.reduce((sum, l) => sum + l.length, 0) / lengths.length;
      const speed =
        lengths.reduce((sum, l) => sum + channel(replay, car, l.f, 'speed_cms') / 100, 0) /
        lengths.length;
      // The picture is taken at the frame nearest the band's mean.
      const typical = [...lengths].sort(
        (x, y) => Math.abs(x.length - mean) - Math.abs(y.length - mean),
      )[0]!;
      measured.push({
        speed,
        t: timeOf(typical.f),
        length: mean,
        n: lengths.length,
        min: Math.min(...lengths.map((l) => l.length)),
        max: Math.max(...lengths.map((l) => l.length)),
      });
    }
    return { measured, all, top };
  };
  let car = carOf['QA Longtail']!;
  let read = await readBands(car);
  const inARaceOfTwo = read.measured.length < 3 || read.all.length < 15;
  if (inARaceOfTwo) {
    car = await raceOfTwo('QA Longtail');
    read = await readBands(car);
  }
  const { measured, all, top } = read;
  console.log(
    'checklist 2: visible trail length behind the tail, by speed',
    JSON.stringify(
      measured.map((m) => ({
        mean_speed_ms: +m.speed.toFixed(1),
        frames: m.n,
        mean_trail_m: +m.length.toFixed(2),
        shortest_m: +m.min.toFixed(2),
        longest_m: +m.max.toFixed(2),
      })),
    ),
    `top speed ${top.toFixed(1)} m/s`,
  );
  expect(measured.length, 'speed bands with clear-road moments').toBeGreaterThanOrEqual(3);
  expect(all.length, 'frames measured').toBeGreaterThanOrEqual(15);
  for (let i = 0; i < measured.length; i++) {
    // A trail in every single frame at every speed.
    expect(
      measured[i]!.min,
      `the shortest trail at about ${measured[i]!.speed.toFixed(0)} m/s`,
    ).toBeGreaterThan(0.5);
    // Band to band the mean grows, wherever both bands have enough frames for a mean to
    // be worth the name (the top of the range is brief on this track).
    if (i > 0 && measured[i]!.n >= 6 && measured[i - 1]!.n >= 6) {
      expect(
        measured[i]!.length,
        `mean trail at ${measured[i]!.speed.toFixed(1)} m/s against ${measured[i - 1]!.speed.toFixed(1)} m/s`,
      ).toBeGreaterThan(measured[i - 1]!.length);
    }
  }
  // From the slowest band to the fastest the trail is at least half as long again.
  expect(measured[measured.length - 1]!.length).toBeGreaterThan(1.5 * measured[0]!.length);
  // And frame by frame, speed and trail length rise together (rank correlation).
  const rank = (values: number[]) => {
    const order = values.map((v, i) => [v, i] as const).sort((x, y) => x[0] - y[0]);
    const out = new Array<number>(values.length);
    for (let i = 0; i < order.length;) {
      let j = i;
      while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
      for (let k = i; k <= j; k++) out[order[k]![1]] = (i + j) / 2;
      i = j + 1;
    }
    return out;
  };
  const rs = rank(all.map((x) => x.speed));
  const rl = rank(all.map((x) => x.length));
  const meanRank = (all.length - 1) / 2;
  const cov = rs.reduce((sum, r, i) => sum + (r - meanRank) * (rl[i]! - meanRank), 0);
  const spread = Math.sqrt(
    rs.reduce((sum, r) => sum + (r - meanRank) ** 2, 0) *
      rl.reduce((sum, r) => sum + (r - meanRank) ** 2, 0),
  );
  const spearman = cov / spread;
  console.log(
    `checklist 2: rank correlation of speed and visible trail length over ${all.length} frames: ${spearman.toFixed(2)}`,
  );
  expect(spearman).toBeGreaterThan(0.6);
  await follow(car);
  await at('trail-shot', measured[measured.length - 1]!.t);
  await shot('checklist-2-trails-fast.png');
  await at('trail-shot-slow', measured[0]!.t);
  await shot('checklist-2-trails-slow.png');
  if (inARaceOfTwo) await backToTheField();

  // Behind each car: every car in the race has one at speed, in its own colours.
  const each: Record<string, number> = {};
  /**
   * The quickest moment at which the road behind a car is clear, at two fifths of its top
   * speed or more; -1 when the race has none.
   */
  const quickestClear = (c: number, clear: (f: number) => boolean): number => {
    let fastest = 0;
    for (let k = 0; k < replay.frame_count; k++)
      fastest = Math.max(fastest, channel(replay, c, k, 'speed_cms'));
    let f = -1;
    for (let k = 200; k < replay.frame_count - 100; k++) {
      const v = channel(replay, c, k, 'speed_cms');
      if (v > 0.4 * fastest && (f < 0 || v > channel(replay, c, f, 'speed_cms')) && clear(k)) f = k;
    }
    return f;
  };
  const trailOf = async (c: number, f: number, where: string): Promise<void> => {
    const name = replay.cars[c]!.name;
    await follow(c);
    const length = await trailAt(c, ownOf(c).livery, f, `each-${where}-${c}`);
    const speed = (channel(replay, c, f, 'speed_cms') / 100).toFixed(0);
    each[`${name} at ${speed} m/s${where === 'field' ? '' : ', in a race of two'}`] =
      +length.toFixed(2);
    expect(length, `${name}: a trail at ${speed} m/s`).toBeGreaterThan(1);
  };
  const led: string[] = [];
  for (const c of cars()) {
    const f = quickestClear(c, ownOf(c).clear);
    if (f < 0) led.push(replay.cars[c]!.name);
    else await trailOf(c, f, 'field');
  }
  for (const name of led) {
    const c = await raceOfTwo(name);
    const f = quickestClear(c, ownOf(c).clear);
    expect(
      f,
      `${name} at two fifths of its top speed or more with clear road behind, in a race of two`,
    ).toBeGreaterThan(0);
    await trailOf(c, f, 'two');
  }
  if (led.length) await backToTheField();
  expect(Object.keys(each), 'cars measured').toHaveLength(cars().length);
  console.log(
    'checklist 2: trail length of each car at its quickest moment with clear road behind, m',
    JSON.stringify(each),
  );
});

test('checklist 3: tire marks that persist on the track for the whole race', async () => {
  await openRace();
  // A stretch of rubber laid on a patch of track nobody had marked before: a run of frames in
  // which a car's tires are leaving marks (flag bits 8 to 11), with the patch clear of other
  // cars a moment before and a moment after, and a car passing it again late in the race.
  const MARKS = 0xf00;
  const firstFinish = Math.min(
    ...replay.events.filter((e) => e.type === 'finish').map((e) => e.t_s as number),
  );
  const marked: { f: number; x: number; y: number }[] = [];
  for (const c of cars()) {
    for (let f = 0; f < replay.frame_count; f++) {
      if (channel(replay, c, f, 'flags') & MARKS) marked.push({ f, ...pose(replay, c, f) });
    }
  }
  const awayFrom = (x: number, y: number, f: number, metres: number, except = -1) =>
    cars().every(
      (o) =>
        o === except || Math.hypot(pose(replay, o, f).x - x, pose(replay, o, f).y - y) > metres,
    );
  let layer = -1;
  let from = -1;
  let to = -1;
  let lateCar = -1;
  let lateFrame = -1;
  let beforeFrame = -1;
  let afterFrame = -1;
  let beforeViewer = -1;
  let afterViewer = -1;
  let patch = { x: 0, y: 0, radius: 5 };
  const sifted = { runs: 0, on_clean_track: 0, patch_clear_before_and_after: 0, seen_late: 0 };
  search: for (let f = frameAt(3); f < frameAt(firstFinish) - 1400; f++) {
    for (const c of cars()) {
      if (!(channel(replay, c, f, 'flags') & MARKS) || channel(replay, c, f - 1, 'flags') & MARKS)
        continue;
      let end = f;
      while (end + 1 < replay.frame_count && channel(replay, c, end + 1, 'flags') & MARKS) end++;
      if (end - f < 2) continue;
      sifted.runs++;
      const mid = pose(replay, c, Math.round((f + end) / 2));
      // Nobody had marked this patch earlier.
      if (marked.some((m) => m.f < f - 5 && Math.hypot(m.x - mid.x, m.y - mid.y) < 7)) continue;
      sifted.on_clean_track++;
      // A frame shortly before with no car on the patch, and one shortly after (the smoke of
      // the moment gone, 0.8 s or more later).
      // In both, some car is within 20 m, so a camera following it has the patch in view
      // (the view is 90 m by 53 m).
      const nearest = (k: number) =>
        cars()
          .map((o) => ({
            o,
            d: Math.hypot(pose(replay, o, k).x - mid.x, pose(replay, o, k).y - mid.y),
          }))
          .sort((x, y) => x.d - y.d)[0]!;
      let fb = -1;
      for (let k = frameAt(timeOf(f) - 0.4); k > f - 100 && k > 0 && fb < 0; k--)
        if (awayFrom(mid.x, mid.y, k, 6.5) && nearest(k).d < 20) fb = k;
      let fa = -1;
      for (
        let k = frameAt(timeOf(end) + 0.8);
        k < end + 160 && k < replay.frame_count && fa < 0;
        k++
      )
        if (awayFrom(mid.x, mid.y, k, 6.5) && nearest(k).d < 20) fa = k;
      if (fb < 0 || fa < 0) continue;
      // Clean before: no tire had marked the patch by then.
      if (marked.some((m) => m.f <= fb && Math.hypot(m.x - mid.x, m.y - mid.y) < 7)) continue;
      sifted.patch_clear_before_and_after++;
      // The last time before the flag that a car is near the patch (8 to 20 m from it) with
      // no car on the patch itself: the latest moment a car-following camera shows it.
      for (let k = frameAt(firstFinish) - 1; k > end + 1200 && lateCar < 0; k--) {
        if (!awayFrom(mid.x, mid.y, k, 6.5)) continue;
        for (const o of cars()) {
          const p = pose(replay, o, k);
          const d = Math.hypot(p.x - mid.x, p.y - mid.y);
          if (d >= 8 && d <= 20) {
            lateCar = o;
            lateFrame = k;
            break;
          }
        }
      }
      if (lateCar < 0) continue;
      sifted.seen_late++;
      layer = c;
      from = f;
      to = end;
      beforeFrame = fb;
      afterFrame = fa;
      beforeViewer = nearest(fb).o;
      afterViewer = nearest(fa).o;
      patch = { x: mid.x, y: mid.y, radius: 5 };
      break search;
    }
  }
  expect(
    layer,
    `a car laying rubber on a patch of track that was clean, seen again late in the race (${JSON.stringify(sifted)}, ${marked.length} marking frames, first finish ${firstFinish.toFixed(1)} s)`,
  ).toBeGreaterThanOrEqual(0);

  const before = timeOf(beforeFrame);
  const after = timeOf(afterFrame);
  await follow(beforeViewer);
  await at('marks-before', before);
  await follow(afterViewer);
  await at('marks-after', after);
  const fresh = await qa<{ looked: number; inA: number; fresh: number }>(
    page,
    'newPixels',
    'marks-after',
    'marks-before',
    'dark',
    patch.x,
    patch.y,
    patch.radius,
    3.5,
  );
  await shot('checklist-3-tire-marks-just-laid.png');
  await follow(lateCar);
  await at('marks-late', timeOf(lateFrame));
  const late = await qa<{ looked: number; inA: number; fresh: number }>(
    page,
    'newPixels',
    'marks-late',
    'marks-before',
    'dark',
    patch.x,
    patch.y,
    patch.radius,
    3.5,
  );
  await shot('checklist-3-tire-marks-late-in-race.png');
  await closeup(
    'checklist-3-tire-marks-before-after-late.png',
    ['marks-before', 'marks-after', 'marks-late'],
    patch.x,
    patch.y,
    6,
  );
  console.log(
    'checklist 3:',
    JSON.stringify({
      laid_by: replay.cars[layer]!.name,
      laid_at_s: [+timeOf(from).toFixed(2), +timeOf(to).toFixed(2)],
      looked_before_s: +before.toFixed(2),
      looked_after_s: +after.toFixed(2),
      patch: { x: +patch.x.toFixed(1), y: +patch.y.toFixed(1) },
      seen_again_at_s: +timeOf(lateFrame).toFixed(2),
      race_first_finish_s: +firstFinish.toFixed(2),
      rubber_pixels_new_just_after: fresh,
      rubber_pixels_new_late: late,
    }),
  );
  // Rubber that was not on the patch before the car braked over it is there just after...
  expect(fresh.looked).toBeGreaterThan(5000);
  expect(fresh.fresh, 'dark pixels on the patch that were not there before').toBeGreaterThan(40);
  // ...and is still there the last time the race passes it, laps later.
  expect(
    timeOf(lateFrame) - timeOf(to),
    'seconds between laying the mark and seeing it again',
  ).toBeGreaterThan(60);
  expect(late.looked).toBeGreaterThan(5000);
  expect(late.fresh, 'the mark is still there late in the race').toBeGreaterThanOrEqual(
    fresh.fresh * 0.8,
  );
});

test('checklist 4: sparks or smoke on contact, lockups, and wheelspin', async () => {
  expect(effectRace.lockup, 'a race with a lockup among the seeds tried').toBeTruthy();
  expect(effectRace.wheelspin, 'a race with a wheelspin moment among the seeds tried').toBeTruthy();
  expect(effectRace.contact, 'a race with a contact among the seeds tried').toBeTruthy();
  await openRace(effectRace.lockup);
  const finish = () =>
    Math.min(...replay.events.filter((e) => e.type === 'finish').map((e) => e.t_s as number));
  const inRace = (f: number) => timeOf(f) > 5 && timeOf(f) < finish() - 5;
  const firstFinish = finish();
  const count = (
    a: string,
    b: string,
    cls: string,
    x: number,
    y: number,
    radius: number,
    margin: number,
    exclude: string[] = [],
  ) =>
    qa<{ looked: number; inA: number; fresh: number }>(
      page,
      'newPixels',
      a,
      b,
      cls,
      x,
      y,
      radius,
      margin,
      exclude,
    );
  /** Every colour the cars of the open race are drawn in, read from the cars on the grid. */
  const carColours = async (): Promise<string[]> => {
    const all = new Set<string>();
    for (const c of cars()) {
      await follow(c);
      await at(`grid-${c}`, 0);
      const o = await qa<{ colours: { rgb: number[] }[] }>(
        page,
        'outline',
        `grid-${c}`,
        c,
        4.5,
        0.5,
      );
      for (const k of o.colours) all.add(k.rgb.join(','));
    }
    return [...all];
  };
  const report: Record<string, unknown> = {};

  // A control first: a car on its own with no flag set for two seconds either side. The same
  // measurement there must find no smoke and no sparks, or it would prove nothing below.
  let calm = -1;
  let calmCar = -1;
  for (let f = frameAt(20); f < frameAt(firstFinish) - 100 && calm < 0; f += 5) {
    for (const c of cars()) {
      if (channel(replay, c, f, 'speed_cms') < 2000) continue;
      // No car within 25 m of it, and none of the cars that come within 40 m of the spot in
      // the two seconds before and one after has a flag set in that time.
      if (cars().some((o) => o !== c && gap(c, o, f) < 25)) continue;
      const spot = pose(replay, c, f);
      const nearby = cars().filter((o) => {
        for (let k = f - 40; k <= f + 20; k += 4)
          if (Math.hypot(pose(replay, o, k).x - spot.x, pose(replay, o, k).y - spot.y) < 40)
            return true;
        return false;
      });
      if (!quiet(replay, f - 40, f + 20, nearby)) continue;
      calm = f;
      calmCar = c;
      break;
    }
  }
  expect(calm, 'a calm moment for the control').toBeGreaterThan(0);
  await follow(calmCar);
  await at('calm-b', timeOf(calm) - 0.35);
  const cp = pose(replay, calmCar, calm);
  let calmSmoke = { looked: 0, inA: 0, fresh: 0 };
  for (const after of [0.1, 0.25, 0.45]) {
    await at('calm-a', timeOf(calm) + after);
    const found = await count('calm-a', 'calm-b', 'smoke', cp.x, cp.y, 5, 3);
    if (found.fresh >= calmSmoke.fresh) calmSmoke = found;
  }
  await at('calm-a', timeOf(calm) + 0.25);
  const lockColours = await carColours();
  await follow(calmCar);
  await at('calm-b', timeOf(calm) - 0.35);
  await at('calm-a', timeOf(calm) + 0.1);
  const calmSpark = await count('calm-a', 'calm-b', 'spark', cp.x, cp.y, 5, 0, lockColours);
  report.control = {
    car: replay.cars[calmCar]!.name,
    t: +timeOf(calm).toFixed(2),
    smoke: calmSmoke,
    spark: calmSpark,
  };
  expect(calmSmoke.looked).toBeGreaterThan(3000);
  expect(calmSmoke.fresh, 'no smoke where the replay records none').toBe(0);
  expect(calmSpark.fresh, 'no sparks where the replay records none').toBe(0);

  /**
   * The run of a flag to look at: the longest one during the race, preferring one where no
   * car within 15 m of the spot had made smoke or dust in the 1.4 s before (the longest a puff
   * lives), so that whatever smoke is found there afterwards is this moment's.
   */
  const SMOKERS =
    (1 << FLAG.lockup) | (1 << FLAG.wheelspin) | (1 << FLAG.offTrack) | (1 << FLAG.sliding);
  const cleanAir = (car: number, a: number) => {
    const spot = pose(replay, car, a);
    for (const o of cars()) {
      for (let f = Math.max(0, a - 28); f < a; f++) {
        if (!(channel(replay, o, f, 'flags') & SMOKERS)) continue;
        const q = pose(replay, o, f);
        if (Math.hypot(q.x - spot.x, q.y - spot.y) < 15) return false;
      }
    }
    return true;
  };
  const choose = (bit: number, minFrames: number) => {
    const runs = cars().flatMap((c) =>
      flagRuns(replay, c, bit)
        .filter(([a, b]) => b - a + 1 >= minFrames && inRace(a))
        .map(([a, b]) => ({ car: c, from: a, to: b })),
    );
    runs.sort((x, y) => y.to - y.from - (x.to - x.from));
    return runs.find((r) => cleanAir(r.car, r.from)) ?? runs[0] ?? null;
  };

  // Lockup: smoke where the car locked its wheels, which was not there before it did.
  const lock = choose(FLAG.lockup, 3);
  expect(lock, 'a lockup in the replay').not.toBeNull();
  await follow(lock!.car);
  const lp = pose(replay, lock!.car, Math.round((lock!.from + lock!.to) / 2));
  await at('lock-b', timeOf(lock!.from) - 0.35);
  // The plume is looked for at three moments after the wheels locked; the fullest is kept.
  let lockSmoke = { looked: 0, inA: 0, fresh: 0 };
  let lockBest = 0;
  for (const after of [0.1, 0.25, 0.45]) {
    await at('lock-a', timeOf(lock!.to) + after);
    const found = await count('lock-a', 'lock-b', 'smoke', lp.x, lp.y, 5, 3);
    if (found.fresh >= lockSmoke.fresh) {
      lockSmoke = found;
      lockBest = after;
    }
  }
  await at('lock-a', timeOf(lock!.to) + lockBest);
  report.lockup = {
    seed: race.seed,
    car: replay.cars[lock!.car]!.name,
    clean_air_before: cleanAir(lock!.car, lock!.from),
    t: [+timeOf(lock!.from).toFixed(2), +timeOf(lock!.to).toFixed(2)],
    smoke: lockSmoke,
  };
  expect(
    lockSmoke.fresh,
    'smoke pixels at the lockup that were not there before it',
  ).toBeGreaterThan(24);
  await shot('checklist-4-lockup-smoke.png');
  await closeup('checklist-4-lockup-smoke-before-after.png', ['lock-b', 'lock-a'], lp.x, lp.y, 6);

  // Wheelspin: the same, at the driven wheels.
  if (effectRace.wheelspin !== race) await openRace(effectRace.wheelspin);
  const spin = choose(FLAG.wheelspin, 1);
  expect(spin, 'a wheelspin moment in the replay').not.toBeNull();
  await follow(spin!.car);
  const sp = pose(replay, spin!.car, spin!.from);
  await at('spin-b', timeOf(spin!.from) - 0.35);
  let spinSmoke = { looked: 0, inA: 0, fresh: 0 };
  let spinBest = 0;
  for (const after of [0.1, 0.2, 0.3]) {
    await at('spin-a', timeOf(spin!.to) + after);
    const found = await count('spin-a', 'spin-b', 'smoke', sp.x, sp.y, 4, 2.6);
    if (found.fresh >= spinSmoke.fresh) {
      spinSmoke = found;
      spinBest = after;
    }
  }
  await at('spin-a', timeOf(spin!.to) + spinBest);
  report.wheelspin = {
    seed: race.seed,
    car: replay.cars[spin!.car]!.name,
    clean_air_before: cleanAir(spin!.car, spin!.from),
    t: [+timeOf(spin!.from).toFixed(2), +timeOf(spin!.to).toFixed(2)],
    smoke: spinSmoke,
  };
  expect(
    spinSmoke.fresh,
    'smoke pixels at the wheelspin that were not there before it',
  ).toBeGreaterThan(8);
  await shot('checklist-4-wheelspin-smoke.png');
  await closeup(
    'checklist-4-wheelspin-smoke-before-after.png',
    ['spin-b', 'spin-a'],
    sp.x,
    sp.y,
    5,
  );

  // Contact: sparks at the place the replay says two cars touched.
  if (effectRace.contact !== race) await openRace(effectRace.contact);
  const contact = replay.events.find(
    (e) => e.type === 'contact' && e.t_s > 5 && e.t_s < finish() - 5,
  )!;
  await follow(contact.car);
  // The two cars are still at the point of contact when the sparks fly, so they cannot be
  // masked out. What is counted instead is bright warm pixels in none of the colours any car
  // of this race is drawn in, within 5 m of the point the replay gives.
  const hitColours = await carColours();
  await follow(contact.car);
  await at('hit-b', contact.t_s - 0.4);
  let sparks = { looked: 0, inA: 0, fresh: 0 };
  let hitBest = 0.1;
  for (const after of [0.05, 0.1, 0.2, 0.3]) {
    await at('hit-a', contact.t_s + after);
    await at(`hit-${after}`, contact.t_s + after);
    const found = await count('hit-a', 'hit-b', 'spark', contact.x, contact.y, 5, 0, hitColours);
    if (found.fresh > sparks.fresh) {
      sparks = found;
      hitBest = after;
    }
  }
  await at('hit-a', contact.t_s + hitBest);
  report.contact = {
    seed: race.seed,
    cars: [replay.cars[contact.car]!.name, replay.cars[contact.other_car]!.name],
    t: +Number(contact.t_s).toFixed(2),
    intensity: contact.intensity,
    spark: sparks,
  };
  console.log('checklist 4:', JSON.stringify(report));
  expect(sparks.fresh, 'spark pixels at the contact that were not there before it').toBeGreaterThan(
    8,
  );
  // And the broadcast says who hit whom.
  await at('hit-shot', contact.t_s + hitBest);
  const flash = page.getByTestId('contact-flash');
  await expect(flash).toBeVisible();
  await expect(flash).toContainText('Contact');
  for (const name of [replay.cars[contact.car]!.name, replay.cars[contact.other_car]!.name]) {
    // The flash names each car by its three-letter code, as the tower does.
    const row = page.locator(`[data-testid=tower-row][data-car="${carOf[name]}"] .tower-row__code`);
    await expect(flash).toContainText((await row.innerText()).trim());
  }
  await shot('checklist-4-contact-sparks.png');
  await at('hit-a', contact.t_s + hitBest);
  await closeup(
    'checklist-4-contact-sparks-before-after.png',
    ['hit-b', 'hit-0.05', 'hit-0.1', 'hit-0.2', 'hit-0.3'],
    contact.x,
    contact.y,
    4,
  );
});

test('checklist 5: cars drawn from their spec in a GT3 idiom, so wing size, width, length, and colours visibly differ', async () => {
  await openRace();
  type Outline = {
    length: number;
    width: number;
    tail: number;
    nose: number;
    widths: number[];
    colours: { rgb: number[]; n: number }[];
    cells: number[][];
  };
  // Each car measured standing on the grid before the start: every car points the same way
  // there, nothing is moving and there is no trail. Its outline is taken in its own axes
  // (4.5 m ahead and behind, 1.6 m to each side, which stops short of the car in the next
  // column), against the same grid slot seen empty later in the race, so the slot's painted
  // bracket is not taken for car and the black tires are.
  const outlines: Record<string, Outline> = {};
  for (const c of cars()) {
    expect(channel(replay, c, 0, 'speed_cms')).toBe(0);
    const slot = pose(replay, c, 0);
    let later = -1;
    let viewer = -1;
    for (let k = 40; k < replay.frame_count && later < 0; k++) {
      if (
        !cars().every(
          (o) => Math.hypot(pose(replay, o, k).x - slot.x, pose(replay, o, k).y - slot.y) > 8,
        )
      )
        continue;
      for (const o of cars()) {
        const d = Math.hypot(pose(replay, o, k).x - slot.x, pose(replay, o, k).y - slot.y);
        // Near enough that the slot is on the screen of a camera following this car (the
        // view is 90 m by 53 m), and not on it.
        if (d > 9 && d < 20) {
          later = k;
          viewer = o;
          break;
        }
      }
    }
    expect(later, `${replay.cars[c]!.name}: its grid slot seen empty later`).toBeGreaterThan(0);
    await follow(viewer);
    await at(`road-${c}`, timeOf(later));
    await follow(c);
    await at(`car-${c}`, 0);
    outlines[replay.cars[c]!.name] = await qa<Outline>(
      page,
      'outline',
      `car-${c}`,
      c,
      4.5,
      0.5,
      `road-${c}`,
      1.6,
    );
  }
  if (process.env.GT3_QA_DEBUG) {
    for (const [name, o] of Object.entries(outlines)) {
      console.log(`${name} (tail at the top, nose at the bottom; grid slot ${carOf[name]! + 1})`);
      for (const row of o.cells)
        console.log(
          '  ' +
            row
              .map((k) =>
                k < 0
                  ? '.'
                  : Math.max(k >> 16, (k >> 8) & 255, k & 255) -
                        Math.min(k >> 16, (k >> 8) & 255, k & 255) >
                      40
                    ? '#'
                    : 'o',
              )
              .join(''),
        );
    }
  }
  const table = Object.fromEntries(
    Object.entries(outlines).map(([name, o]) => {
      const d = replay.cars[carOf[name]!]!.design;
      return [
        name,
        {
          drawn_length_m: o.length,
          drawn_width_m: o.width,
          drawn_nose_m: o.nose,
          drawn_tail_m: o.tail,
          wheelbase_m: d.chassis.wheelbase_m,
          track_width_m: d.chassis.track_width_m,
          tires: d.tires.width,
          wing_pct: d.aero.rear_wing_pct,
          top_colours: o.colours.slice(0, 3).map((c) => c.rgb.join(',')),
        },
      ];
    }),
  );
  console.log('checklist 5:', JSON.stringify(table));

  const long = outlines['QA Longtail']!;
  const short = outlines['QA Shorty']!;
  // Length: a 3.2 m wheelbase against 2.2 m. The overhangs are the same, so the car is
  // drawn a metre longer, give or take two art pixels (0.25 m).
  expect(long.length - short.length).toBeGreaterThan(0.75);
  expect(long.length - short.length).toBeLessThan(1.25);
  // Width: 2.0 m track on wide tires against 1.5 m on narrow ones.
  expect(long.width - short.width).toBeGreaterThan(0.35);
  // Every car's length follows its wheelbase: longer wheelbase, never a shorter drawing.
  const byWheelbase = Object.entries(table).sort((a, b) => a[1].wheelbase_m - b[1].wheelbase_m);
  for (let i = 1; i < byWheelbase.length; i++) {
    expect(
      byWheelbase[i]![1].drawn_length_m,
      `${byWheelbase[i]![0]} against ${byWheelbase[i - 1]![0]}`,
    ).toBeGreaterThanOrEqual(byWheelbase[i - 1]![1].drawn_length_m - 0.126);
  }

  // Colours: the commonest strongly coloured pixel of each car is nearest its own primary
  // colour, not any other car's.
  const hex = (h: string) => [
    parseInt(h.slice(1, 3), 16),
    parseInt(h.slice(3, 5), 16),
    parseInt(h.slice(5, 7), 16),
  ];
  const dist = (a: number[], b: number[]) =>
    Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
  for (const [name, o] of Object.entries(outlines)) {
    const primary = hex(replay.cars[carOf[name]!]!.design.cosmetic.primary_color);
    if (Math.max(...primary) - Math.min(...primary) < 60) continue; // a grey car has no hue to match
    const strong = o.colours.filter((c) => Math.max(...c.rgb) - Math.min(...c.rgb) > 60);
    expect(strong.length, `${name}: coloured pixels`).toBeGreaterThan(0);
    const mine = dist(strong[0]!.rgb, primary);
    for (const other of replay.cars) {
      const theirs = hex(other.design.cosmetic.primary_color);
      if (dist(theirs, primary) < 40) continue;
      expect(
        mine,
        `${name}: its main colour is closer to its own primary than to ${other.name}'s`,
      ).toBeLessThan(dist(strong[0]!.rgb, theirs));
    }
  }

  // Close-ups of the wing pair standing on the grid, for the eye.
  for (const name of ['QA Bare', 'QA Winged']) {
    await follow(carOf[name]!);
    await at(`close-${name}`, 0);
    const v = (await gt3<{ view: { width: number; height: number } }>('state()')).view;
    const box = (await page.getByTestId('race-canvas').last().boundingBox())!;
    await page.screenshot({
      path: join(SHOTS, `checklist-5-wing-${name === 'QA Bare' ? 'none' : 'biggest'}.png`),
      clip: { x: box.x + v.width / 2 - 110, y: box.y + v.height / 2 - 60, width: 220, height: 120 },
    });
  }

  // Wing size. The wing is drawn as a slab across the tail in the car's accent colour (see the
  // two close-ups). Its size is measured as the drawn area, in the rearmost metre and a half,
  // of cells whose colour is nearer the car's accent than its primary or secondary colour.
  const wingArea = (name: string) => {
    const o = outlines[name]!;
    const cosmetic = replay.cars[carOf[name]!]!.design.cosmetic;
    const accent = hex(cosmetic.accent_color);
    const rest = [hex(cosmetic.primary_color), hex(cosmetic.secondary_color)];
    let n = 0;
    for (let i = 0; i < Math.round(1.5 / 0.125) && i < o.cells.length; i++) {
      for (const k of o.cells[i]!) {
        if (k < 0) continue;
        const rgb = [k >> 16, (k >> 8) & 255, k & 255];
        const d = dist(rgb, accent);
        if (d < 110 && rest.every((c) => dist(rgb, c) > d)) n++;
      }
    }
    return +(n * 0.125 * 0.125).toFixed(3);
  };
  const wings = Object.fromEntries(
    Object.keys(outlines).map((name) => [
      name,
      {
        wing_pct: replay.cars[carOf[name]!]!.design.aero.rear_wing_pct,
        body_style: replay.cars[carOf[name]!]!.design.cosmetic.body_style,
        wing_area_m2: wingArea(name),
      },
    ]),
  );
  console.log('checklist 5: wing as drawn', JSON.stringify(wings));
  // Three cars with the same chassis and body style and wings of 0, 70 and 100 percent: no
  // wing drawn on the first, and a bigger one on the third than on the second.
  const [none, mid, full] = [wingArea('QA Bare'), wingArea('QA One'), wingArea('QA Winged')];
  for (const name of ['QA Bare', 'QA One', 'QA Winged']) {
    const d = replay.cars[carOf[name]!]!.design;
    expect([
      d.chassis.wheelbase_m,
      d.chassis.track_width_m,
      d.tires.width,
      d.cosmetic.body_style,
    ]).toEqual([2.7, 1.75, 'standard', 'coupe']);
  }
  // They also share their secondary and accent colours, so the measure reads alike on all three.
  expect(none, 'wing area with no wing').toBeLessThan(0.1);
  expect(mid, 'wing area at 70 percent').toBeGreaterThan(none + 0.2);
  expect(full, 'wing area at 100 percent').toBeGreaterThan(mid);
  // The wing changes nothing else: the pair is drawn the same length and the same width.
  expect(outlines['QA Winged']!.length).toBeCloseTo(outlines['QA Bare']!.length, 5);

  // A picture with all of them: the grid before the start, and the two extremes close up.
  await page.getByTestId('camera-pack').click();
  await at('grid', 0);
  await shot('checklist-5-cars-grid.png');
  await follow(carOf['QA Longtail']!);
  await at('long', 0);
  await shot('checklist-5-car-long-wide-big-wing.png');
  await follow(carOf['QA Shorty']!);
  await at('short', 0);
  await shot('checklist-5-car-short-narrow-no-wing.png');
});

test('checklist 6: smooth camera that follows the leader, a chosen car, or fits the whole pack', async () => {
  await openRace();
  type Sample = {
    t: number;
    camera: string;
    view: { cx: number; cy: number; zoom: number; width: number; height: number };
    cars: { x: number; y: number }[];
    leader: number;
  };
  const sample = (frames: number) =>
    page.evaluate(
      (n) =>
        new Promise<Sample[]>((resolve) => {
          const out: Sample[] = [];
          const g = (window as unknown as { __gt3: { state(): Json } }).__gt3;
          const tick = () => {
            const s = g.state();
            out.push({
              t: s.t,
              camera: s.camera,
              view: s.view,
              cars: s.cars,
              leader: s.order[0].car,
            });
            if (out.length >= n) resolve(out);
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
      frames,
    );
  const onScreen = (s: Sample, car: number): [number, number] => [
    (s.cars[car]!.x - s.view.cx) * s.view.zoom + s.view.width / 2,
    (s.cars[car]!.y - s.view.cy) * s.view.zoom + s.view.height / 2,
  ];
  /** The camera's movement between two frames, in screen pixels. */
  const steps = (list: Sample[]) =>
    list
      .slice(1)
      .map(
        (s, i) =>
          Math.hypot(s.view.cx - list[i]!.view.cx, s.view.cy - list[i]!.view.cy) * s.view.zoom,
      );
  const central = (s: Sample, car: number, share: number) => {
    const [x, y] = onScreen(s, car);
    return (
      Math.abs(x - s.view.width / 2) <= s.view.width * share &&
      Math.abs(y - s.view.height / 2) <= s.view.height * share
    );
  };

  // A moment when the field is spread out: the last car is far from the leader.
  await page.evaluate('window.__gt3.seek(70)');
  const report: Record<string, unknown> = {};

  // Leader.
  await page.getByTestId('camera-leader').click();
  await page.evaluate('window.__gt3.play()');
  await page.waitForTimeout(1500);
  const leaderRun = await sample(180);
  expect(new Set(leaderRun.map((s) => s.camera))).toEqual(new Set(['leader']));
  for (const s of leaderRun)
    expect(
      central(s, s.leader, 0.3),
      `leader within the middle of the view at ${s.t.toFixed(2)} s`,
    ).toBe(true);
  const leaderSteps = steps(leaderRun);
  // Smooth: the view never jumps. The leader does at most 60 m/s, which is 16 px a frame at
  // this zoom; a camera that follows it smoothly moves about as much, never several times it.
  expect(Math.max(...leaderSteps)).toBeLessThan(40);
  report.leader = {
    frames: leaderRun.length,
    zoom: leaderRun[0]!.view.zoom,
    max_step_px: +Math.max(...leaderSteps).toFixed(1),
  };
  await page.evaluate('window.__gt3.pause()');
  await shot('checklist-6-camera-leader.png');

  // A chosen car: the one running last, far from the leader.
  const last = await page.evaluate(() => {
    const s = (window as unknown as { __gt3: { state(): Json } }).__gt3.state();
    return s.order[s.order.length - 1].car as number;
  });
  const before = (await sample(1))[0]!;
  const farPx = Math.hypot(
    ...(onScreen(before, last).map(
      (v, i) => v - (i === 0 ? before.view.width / 2 : before.view.height / 2),
    ) as [number, number]),
  );
  expect(
    farPx,
    'the chosen car starts well away from the middle of the leader view',
  ).toBeGreaterThan(500);
  await page.evaluate('window.__gt3.play()');
  const switching = sample(240);
  await page.locator(`[data-testid=tower-row][data-car="${last}"] button`).click();
  const carRun = await switching;
  expect(carRun[carRun.length - 1]!.camera).toBe(`car:${replay.cars[last]!.car_id}`);
  const arrived = carRun.findIndex((s) => s.camera.startsWith('car:') && central(s, last, 0.12));
  const switched = carRun.findIndex((s) => s.camera.startsWith('car:'));
  expect(arrived, 'the camera reaches the chosen car').toBeGreaterThan(0);
  // It travels there over a number of frames (an ease), not in one cut.
  expect(arrived - switched, 'frames taken to reach the chosen car').toBeGreaterThan(8);
  const travel = steps(carRun.slice(Math.max(0, switched - 1), arrived + 1));
  expect(Math.max(...travel), 'largest single-frame move on the way').toBeLessThan(farPx * 0.5);
  for (const s of carRun.slice(arrived + 5))
    expect(central(s, last, 0.3), `chosen car held in the middle at ${s.t.toFixed(2)} s`).toBe(
      true,
    );
  report.chosen_car = {
    car: replay.cars[last]!.name,
    distance_px: +farPx.toFixed(0),
    frames_to_arrive: arrived - switched,
    max_step_px: +Math.max(...travel).toFixed(1),
  };
  await page.evaluate('window.__gt3.pause()');
  await expect(page.getByTestId('camera-car')).toHaveAttribute('aria-pressed', 'true');
  await shot('checklist-6-camera-chosen-car.png');

  // Pack: every running car in the view at once.
  await page.getByTestId('camera-pack').click();
  await page.evaluate('window.__gt3.play()');
  await page.waitForTimeout(2500);
  const packRun = await sample(120);
  expect(new Set(packRun.map((s) => s.camera))).toEqual(new Set(['pack']));
  for (const s of packRun) {
    for (const c of cars()) {
      const [x, y] = onScreen(s, c);
      expect(
        x >= 0 && x <= s.view.width && y >= 0 && y <= s.view.height,
        `${replay.cars[c]!.name} in view at ${s.t.toFixed(2)} s (${x.toFixed(0)}, ${y.toFixed(0)})`,
      ).toBe(true);
    }
  }
  // It had to zoom out to do it: the leader view at this moment did not hold them all.
  const spread = Math.max(
    ...cars().map((c) =>
      Math.hypot(
        ...(onScreen(leaderRun[0]!, c).map(
          (v, i) => v - (i === 0 ? leaderRun[0]!.view.width / 2 : leaderRun[0]!.view.height / 2),
        ) as [number, number]),
      ),
    ),
  );
  expect(spread, 'in the leader view some car was off screen').toBeGreaterThan(900);
  expect(packRun[0]!.view.zoom).toBeLessThan(leaderRun[0]!.view.zoom);
  expect(Math.max(...steps(packRun))).toBeLessThan(40);
  report.pack = {
    zoom: packRun[0]!.view.zoom,
    max_step_px: +Math.max(...steps(packRun)).toFixed(1),
  };
  await page.evaluate('window.__gt3.pause()');
  await shot('checklist-6-camera-pack.png');

  console.log('checklist 6:', JSON.stringify(report));
});

test('checklist 7: timing tower with positions, gaps, model and harness badges, and steward penalties', async () => {
  await openRace();
  await page.getByTestId('camera-leader').click();
  const tower = page.getByTestId('timing-tower');
  const rows = () =>
    page.getByTestId('tower-row').evaluateAll((els) =>
      els
        .map((e) => {
          const el = e as HTMLElement;
          return {
            car: Number(el.dataset.car),
            position: Number(el.dataset.position),
            status: el.dataset.status,
            penalty: el.dataset.penalty,
            top: el.getBoundingClientRect().top,
            text: el.innerText.replace(/\s+/g, ' ').trim(),
            // The gap cell holds the gap and, in front of it, the penalty mark when there is one.
            gap:
              (el.querySelector<HTMLElement>('.tower-row__gap')?.innerText.trim() ?? '')
                .split(/\s+/)
                .pop() ?? '',
          };
        })
        .sort((a, b) => a.top - b.top),
    );

  // Mid-race.
  const t = 100;
  await page.evaluate(`window.__gt3.seek(${t})`);
  await page.waitForTimeout(700); // rows finish sliding to their places
  await expect(tower).toBeVisible();
  const mid = await rows();
  expect(mid.length).toBe(8);
  // Positions: 1 to 8 from the top, each once.
  expect(mid.map((r) => r.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  // They are the order on the road: laps completed, then distance round the lap, from the
  // replay's own frame at this time.
  const f = frameAt(t);
  const progress = (c: number) =>
    channel(replay, c, f, 'lap') * geometry.length_m + channel(replay, c, f, 's_cm') / 100;
  const expected = cars().sort((a, b) => progress(b) - progress(a));
  expect(mid.map((r) => r.car)).toEqual(expected);
  // Gaps: the leader says so, everyone else has a time behind, growing down the order.
  expect(mid[0]!.gap).toBe('Leader');
  const gaps = mid.slice(1).map((r) => r.gap);
  for (const g of gaps) expect(g).toMatch(/^\+\d+\.\d{3}$|^\+\d+ laps?$/);
  const seconds = gaps.filter((g) => /^\+\d+\.\d{3}$/.test(g)).map((g) => Number(g.slice(1)));
  expect(seconds.length).toBeGreaterThanOrEqual(5);
  for (let i = 1; i < seconds.length; i++)
    expect(seconds[i]!).toBeGreaterThanOrEqual(seconds[i - 1]!);
  // A gap is the time since the car ahead was where this car is now. Check the second car's
  // against the replay: when did the leader pass this car's present progress?
  const second = mid[1]!.car;
  const target = progress(second);
  let k = f;
  const leaderProgress = (frame: number) =>
    channel(replay, mid[0]!.car, frame, 'lap') * geometry.length_m +
    channel(replay, mid[0]!.car, frame, 's_cm') / 100;
  while (k > 0 && leaderProgress(k) > target) k--;
  const fromReplay = t - timeOf(k);
  expect(
    Math.abs(seconds[0]! - fromReplay),
    `gap of P2 (${seconds[0]}) against the replay (${fromReplay.toFixed(3)})`,
  ).toBeLessThan(0.1);
  // Model and harness badges: each row names the model and the harness the entry declared.
  for (const r of mid) {
    const car = replay.cars[r.car]!;
    expect(r.text, `row of ${car.name}`).toContain(car.model!);
    expect(r.text, `row of ${car.name}`).toContain(car.harness!);
  }
  expect(mid.some((r) => r.text.includes('qa-model-a') && r.text.includes('qa-harness'))).toBe(
    true,
  );

  // At the flag the tower is the official classification: order and gaps to the millisecond.
  await page.evaluate(`window.__gt3.seek(${duration})`);
  await page.waitForTimeout(700);
  const end = await rows();
  const classification = race.result.classification as Json[];
  expect(end.map((r) => replay.cars[r.car]!.car_id)).toEqual(
    classification.map((c) => String(c.car_id)),
  );
  for (const [i, c] of classification.entries()) {
    if (i === 0) continue;
    if (typeof c.gap_s === 'number') expect(end[i]!.gap).toBe(`+${(c.gap_s as number).toFixed(3)}`);
  }

  console.log(
    'checklist 7:',
    JSON.stringify({
      mid_race_order: mid.map((r) => `${r.position} ${replay.cars[r.car]!.name} ${r.gap}`),
      at_the_flag: end.map((r) => `${r.position} ${replay.cars[r.car]!.name} ${r.gap}`),
    }),
  );
  await page.evaluate(`window.__gt3.seek(${t})`);
  await page.waitForTimeout(600);
  await shot('checklist-7-timing-tower.png');

  // Penalties. Steward penalties are retired behind a flag that is off by default (SPEC, "What
  // earlier directions left behind"), so a race run today never carries one. What the tower
  // shows today is the penalty the simulator gives on the track (track limits, 5 s): the car
  // is marked from the moment of the penalty, and not before. The steward penalty itself is
  // the next test, with the flag turned on.
  let penalised: StoredRace | null = replay.events.some((e) => e.type === 'penalty')
    ? mainRace
    : null;
  const field = replay.cars.map((c) => c.car_id);
  for (let seed = 20; seed <= 60 && !penalised; seed++) {
    const candidate = await startRace(garage.server, field, 'copper-quay', 3, seed);
    if (candidate.replay.events.some((e) => e.type === 'penalty')) penalised = candidate;
  }
  expect(penalised, 'a race with a track-limits penalty, among seeds up to 60').not.toBeNull();
  const pr = penalised!.replay;
  const penalty = pr.events.find((e) => e.type === 'penalty')!;
  expect(penalty.source ?? 'track_limits').toBe('track_limits');
  await openRace(penalised!);
  const row = page.locator(`[data-testid=tower-row][data-car="${penalty.car}"]`);
  await page.evaluate(`window.__gt3.seek(${penalty.t_s - 1})`);
  await expect(row.getByTestId('tower-penalty')).toHaveCount(0);
  await page.evaluate(`window.__gt3.seek(${penalty.t_s + 1})`);
  await expect(row.getByTestId('tower-penalty')).toBeVisible();
  await expect(row.getByTestId('tower-penalty')).toContainText(`+${penalty.time_s}`);
  await expect(row).toHaveAttribute('data-penalty', String(penalty.time_s));
  await expect(row.getByTestId('tower-penalty')).toHaveAttribute('aria-label', /track.limits/i);
  // The official result carries that car's penalties: every one the replay gives it. (The race
  // is a different one every run, and a car that leaves the road once may do it again.)
  const classified = (penalised!.result.classification as Json[]).find(
    (c) => c.car_id === pr.cars[penalty.car]!.car_id,
  );
  const allOfThatCar = pr.events.filter((e) => e.type === 'penalty' && e.car === penalty.car);
  expect(allOfThatCar.length).toBeGreaterThanOrEqual(1);
  const total = allOfThatCar.reduce<number>((a, e) => a + Number(e.time_s), 0);
  expect(classified.penalty_s).toBe(total);
  console.log(
    'checklist 7: track-limits penalty',
    JSON.stringify({
      race: penalised!.raceId,
      seed: penalised!.seed,
      car: pr.cars[penalty.car]!.name,
      at_s: +Number(penalty.t_s).toFixed(2),
      seconds: penalty.time_s,
    }),
  );
  await page.waitForTimeout(500);
  await shot('checklist-7-timing-tower-track-limits-penalty.png');
});

test('checklist 8: minimap, lap counter, and a fastest-lap flash', async () => {
  await openRace();
  await page.getByTestId('camera-leader').click();
  // Minimap: one dot per car, and the dots move with the cars.
  await expect(page.getByTestId('minimap')).toBeVisible();
  const dots = () =>
    page.getByTestId('minimap-car').evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      }),
    );
  await page.evaluate('window.__gt3.seek(40)');
  const a = await dots();
  await page.evaluate('window.__gt3.seek(55)');
  const b = await dots();
  expect(a.length).toBe(8);
  const map = (await page.getByTestId('minimap').boundingBox())!;
  for (const [x, y] of [...a, ...b]) {
    expect(
      x! >= map.x && x! <= map.x + map.width && y! >= map.y && y! <= map.y + map.height,
      'dot inside the minimap',
    ).toBe(true);
  }
  // Each dot is a car: the minimap is drawn in the track's own coordinates (its dots are
  // placed with translate(x y) in metres), so every car's position in the replay at this
  // moment has exactly one dot on it, and every dot is a car.
  const placed = await page.getByTestId('minimap-car').evaluateAll((els) =>
    els.map((e) => {
      const m = /translate\(\s*(-?[\d.]+)[ ,]+(-?[\d.]+)\s*\)/.exec(
        e.getAttribute('transform') ?? '',
      );
      return m ? [Number(m[1]), Number(m[2])] : null;
    }),
  );
  expect(
    placed.every((p) => p !== null),
    'every dot has a place',
  ).toBe(true);
  const f = frameAt(55);
  const taken = new Set<number>();
  for (const c of cars()) {
    const p = pose(replay, c, f);
    const dot = placed.findIndex(
      (d, i) => !taken.has(i) && Math.hypot(d![0]! - p.x, d![1]! - p.y) < 1,
    );
    expect(
      dot,
      `a dot on ${replay.cars[c]!.name} at (${p.x.toFixed(1)}, ${p.y.toFixed(1)})`,
    ).toBeGreaterThanOrEqual(0);
    taken.add(dot);
  }
  expect(taken.size).toBe(8);
  // And they have moved on the screen since the earlier moment (the leader's dot is drawn
  // last, so the lists are compared as sets of places, not one to one).
  const key = (list: number[][]) =>
    list
      .map(([x, y]) => `${x!.toFixed(0)},${y!.toFixed(0)}`)
      .sort()
      .join(' ');
  expect(key(b)).not.toBe(key(a));
  // The track itself is drawn: an outline that spans most of the minimap.
  const outline = await page.getByTestId('minimap').evaluate((el) => {
    const shapes = [...el.querySelectorAll('path, polyline, polygon')].map((s) =>
      s.getBoundingClientRect(),
    );
    const box = el.getBoundingClientRect();
    const widest = Math.max(0, ...shapes.map((r) => r.width));
    const tallest = Math.max(0, ...shapes.map((r) => r.height));
    return { shapes: shapes.length, widest: widest / box.width, tallest: tallest / box.height };
  });
  expect(outline.shapes, 'the track drawn on the minimap').toBeGreaterThan(0);
  expect(Math.max(outline.widest, outline.tallest)).toBeGreaterThan(0.6);

  // Lap counter: follows the leader over the line.
  const counter = page.getByTestId('lap-counter');
  const laps = replay.events.filter((e) => e.type === 'lap');
  const firstOver = (lap: number) =>
    Math.min(...laps.filter((e) => e.lap === lap).map((e) => e.t_s as number));
  await page.evaluate(`window.__gt3.seek(${firstOver(1) - 1})`);
  await expect(counter).toContainText('1/3');
  await page.evaluate(`window.__gt3.seek(${firstOver(1) + 1})`);
  await expect(counter).toContainText('2/3');
  await page.evaluate(`window.__gt3.seek(${firstOver(2) + 1})`);
  await expect(counter).toContainText('3/3');

  // Fastest-lap flash: appears when the replay records a new fastest lap, names the car and
  // the time, and is not there before.
  const fastest = replay.events.filter((e) => e.type === 'fastest_lap');
  expect(fastest.length).toBeGreaterThan(0);
  const best = fastest[fastest.length - 1]!;
  const flash = page.getByTestId('fastest-lap-flash');
  await page.evaluate(`window.__gt3.seek(${fastest[0]!.t_s - 2})`);
  await expect(flash).toHaveCount(0);
  await page.evaluate(`window.__gt3.seek(${best.t_s + 1})`);
  await expect(flash).toBeVisible();
  await expect(flash).toContainText('Fastest lap');
  await expect(flash).toContainText(replay.cars[best.car]!.name);
  await expect(flash).toContainText(lapText(best.time_s));
  expect(Number(await flash.evaluate((e) => getComputedStyle(e).opacity))).toBeGreaterThan(0.9);
  // The fastest lap it announces is the one the result records.
  expect(race.result.fastest_lap.car_id).toBe(replay.cars[best.car]!.car_id);
  expect(Math.abs(race.result.fastest_lap.time_s - best.time_s)).toBeLessThan(0.0006);
  // The picture: a fastest lap set while the race is still on, so the lap counter is counting.
  const flagAt = Math.min(
    ...replay.events.filter((e) => e.type === 'finish').map((e) => e.t_s as number),
  );
  const midRace = fastest.filter((e) => e.t_s < flagAt - 5).pop() ?? best;
  await page.evaluate(`window.__gt3.seek(${midRace.t_s + 1.2})`);
  await expect(flash).toContainText(replay.cars[midRace.car]!.name);
  await expect(flash).toContainText(lapText(midRace.time_s));
  console.log(
    'checklist 8:',
    JSON.stringify({
      lap_changes_at_s: [firstOver(1), firstOver(2)].map((v) => +v.toFixed(2)),
      fastest_lap: {
        car: replay.cars[best.car]!.name,
        time: lapText(best.time_s),
        at_s: +Number(best.t_s).toFixed(2),
      },
    }),
  );
  await shot('checklist-8-minimap-lap-counter-fastest-lap.png');
});

test('checklist 9: playback controls: pause, 1x to 16x speed, scrub, restart', async () => {
  await openRace();
  const time = () => gt3<number>('time()');
  const toggle = page.getByTestId('playback-toggle');
  await expect(page.getByTestId('playback-controls')).toBeVisible();

  // Pause and play.
  await page.evaluate('window.__gt3.seek(10)');
  expect(await gt3<boolean>('state().playing')).toBe(false);
  await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'playing');
  await page.waitForTimeout(600);
  expect(await time()).toBeGreaterThan(10.3);
  await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'paused');
  const held = await time();
  await page.waitForTimeout(600);
  expect(await time()).toBe(held);

  // 1x to 16x: the replay clock runs at the chosen multiple of wall time.
  const rates: Record<string, number> = {};
  for (const speed of [1, 2, 4, 8, 16]) {
    await page.evaluate('window.__gt3.seek(5)');
    await page.getByTestId(`playback-speed-${speed}`).click();
    await expect(page.getByTestId(`playback-speed-${speed}`)).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await toggle.click();
    const rate = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const g = (window as unknown as { __gt3: { time(): number } }).__gt3;
          // Skip a few frames so the clock is running, then time two seconds of wall clock.
          setTimeout(() => {
            const t0 = g.time();
            const w0 = performance.now();
            setTimeout(() => resolve((g.time() - t0) / ((performance.now() - w0) / 1000)), 2000);
          }, 200);
        }),
    );
    await toggle.click();
    rates[`${speed}x`] = +rate.toFixed(2);
    expect(rate, `${speed}x`).toBeGreaterThan(speed * 0.9);
    expect(rate, `${speed}x`).toBeLessThan(speed * 1.1);
    expect(await gt3<number>('state().speed')).toBe(speed);
  }
  console.log('checklist 9: replay seconds per wall second', JSON.stringify(rates));
  await page.getByTestId('playback-speed-1').click();

  // Scrub: moving the scrubber moves the race, and the picture with it.
  const scrubber = page.getByTestId('playback-scrubber');
  // The scrubber runs to the replay's last frame (one frame short of frames x step).
  const scrubEnd = Number(await scrubber.getAttribute('max'));
  expect(scrubEnd).toBeGreaterThan(duration - replay.dt_s - 0.001);
  expect(scrubEnd).toBeLessThan(duration + 0.001);
  await installReader(page);
  await scrubber.fill('30');
  expect(Math.abs((await time()) - 30)).toBeLessThan(0.06);
  await qa(page, 'nextFrame', 'scrub-30');
  await scrubber.fill('150');
  expect(Math.abs((await time()) - 150)).toBeLessThan(0.06);
  await expect(page.getByTestId('playback-time')).toContainText('2:30');
  await qa(page, 'nextFrame', 'scrub-150');
  expect(await qa<number>(page, 'differ', 'scrub-30', 'scrub-150')).toBeGreaterThan(0.05);
  expect(await gt3<boolean>('state().playing')).toBe(false);
  // Scrubbing back gives the earlier picture again, exactly.
  await scrubber.fill('30');
  await qa(page, 'nextFrame', 'scrub-30-again');
  expect(await qa<number>(page, 'differ', 'scrub-30', 'scrub-30-again')).toBe(0);
  await shot('checklist-9-playback-controls.png');

  // Restart: back to the start.
  await scrubber.fill('150');
  await page.getByTestId('playback-restart').click();
  await page.waitForTimeout(300);
  const afterRestart = await time();
  expect(afterRestart).toBeLessThan(2);
  expect(await page.getByTestId('lap-counter').innerText()).toContain('1/3');
});

test('checklist 6, after the flag: the leader camera keeps a car in view until the last car has finished', async () => {
  // The last part of every race: the winner has taken the flag and parked, and the rest are
  // still racing to the line. "Follows the leader" has to mean something on screen then too.
  // The frame is a pure function of the replay time, so each second from the first finish to
  // the last is looked at by seeking to it, in the default (leader) camera.
  await openRace();
  await page.getByTestId('camera-leader').click();
  const finishes = replay.events.filter((e) => e.type === 'finish').map((e) => e.t_s as number);
  const first = Math.min(...finishes);
  const last = Math.max(...finishes);
  expect(finishes.length).toBe(8);
  expect(last - first, 'seconds between the first and the last finish').toBeGreaterThan(5);
  type Look = { t: number; leaderInView: boolean; inView: string[]; running: string[] };
  const looks: Look[] = [];
  for (let t = first - 3; t <= last; t += 1) {
    const s = await page.evaluate((time) => {
      const g = (window as unknown as { __gt3: { seek(t: number): void; state(): Json } }).__gt3;
      g.seek(time);
      return g.state() as { view: unknown; cars: unknown; order: unknown };
    }, t);
    const view = s.view as { cx: number; cy: number; zoom: number; width: number; height: number };
    const visible = (c: { x: number; y: number }) => {
      const x = (c.x - view.cx) * view.zoom + view.width / 2;
      const y = (c.y - view.cy) * view.zoom + view.height / 2;
      return x >= 0 && x <= view.width && y >= 0 && y <= view.height;
    };
    const list = s.cars as { x: number; y: number }[];
    const order = s.order as { car: number; status: string }[];
    looks.push({
      t,
      leaderInView: visible(list[order[0]!.car]!),
      inView: cars()
        .filter((c) => visible(list[c]!))
        .map((c) => replay.cars[c]!.name),
      running: order.filter((o) => o.status === 'running').map((o) => replay.cars[o.car]!.name),
    });
  }
  const before = looks.filter((l) => l.t < first);
  const after = looks.filter((l) => l.t >= first);
  const empty = after.filter((l) => l.inView.length === 0);
  console.log(
    'checklist 6, after the flag:',
    JSON.stringify({
      first_finish_s: +first.toFixed(1),
      last_finish_s: +last.toFixed(1),
      seconds_looked_at: after.length,
      seconds_with_the_leader_in_view: after.filter((l) => l.leaderInView).length,
      seconds_with_no_car_in_view: empty.length,
      empty_at_s: empty.map((l) => +l.t.toFixed(0)),
      still_running_then: empty.slice(0, 3).map((l) => l.running),
    }),
  );
  // Before the flag it is on the leader, as the test above found.
  for (const l of before)
    expect(l.leaderInView, `leader in view at ${l.t.toFixed(0)} s`).toBe(true);
  // A picture of the worst of it, if there is one, else of the moment after the flag.
  await page.evaluate(`window.__gt3.seek(${(empty[0] ?? after[2])!.t})`);
  await shot('checklist-6-camera-leader-after-the-flag.png');
  // After it, while any car is still racing, there is a car on the screen.
  expect(
    empty.length,
    'seconds after the first finish in which the leader camera shows no car',
  ).toBe(0);
});

test('checklist 7, steward penalties: with the retired flag turned on, the tower shows a steward penalty and names it as one', async () => {
  const { server } = garage;
  // Steward penalties come from the inspection of a single-agent entry (a build log claim the
  // simulator contradicts costs 2 s). That is retired behind `legacy_scrutineering`, off by
  // default; this test turns it on, makes one such entry, races it, and turns it off again.
  const on = await server.gt3(['settings', 'legacy_scrutineering=true']);
  expect(on.code, on.stdout + on.stderr).toBe(0);
  try {
    const begin = await server.tool('begin_session', {
      model: 'qa-model-pen',
      harness: 'qa-harness',
      harness_version: '1.0',
      mode: 'study',
    });
    expect(begin.ok, JSON.stringify(begin.body)).toBe(true);
    const session_id = begin.body.session_id as string;
    const first = structuredClone(garage.agent.runs[0]!.design);
    first.cosmetic = {
      ...first.cosmetic,
      name: 'QA Penalised',
      primary_color: '#be123c',
      number: 55,
    };
    const run1 = await server.tool('run_test', {
      session_id,
      design: first,
      track_id: 'long-reach',
    });
    expect(run1.ok, JSON.stringify(run1.body)).toBe(true);
    const second = structuredClone(first);
    second.aero.rear_wing_pct = 100;
    second.aero.splitter_pct = 90;
    // The claim: far more wing, and the top speed goes up. The simulator says it goes down.
    const run2 = await server.tool('run_test', {
      session_id,
      design: second,
      track_id: 'long-reach',
      build_log: {
        entries: [
          {
            parent_run_id: run1.body.test_run_id,
            parameters: ['aero.rear_wing_pct', 'aero.splitter_pct'],
            reason: 'More wing makes the car faster on the straight.',
            expected_effect: {
              metric: 'top_speed',
              scope: { track_id: 'long-reach' },
              direction: 'increase',
            },
            based_on: 'A guess.',
          },
        ],
      },
    });
    expect(run2.ok, JSON.stringify(run2.body)).toBe(true);
    expect(run2.body.telemetry.top_speed_kph).toBeLessThan(run1.body.telemetry.top_speed_kph);
    const submitted = await server.tool('submit_entry', {
      session_id,
      design: second,
      name: 'QA Penalised',
      notes: 'More wing.',
      build_log: { entries: [] },
    });
    expect(submitted.ok, JSON.stringify(submitted.body)).toBe(true);
    const entryId = submitted.body.entry.id as string;
    let inspection: Json = null;
    await expect
      .poll(
        async () => {
          inspection = (await server.api('GET', `/api/entries/${entryId}/inspection`)).body;
          return String(inspection.status);
        },
        { timeout: 180_000 },
      )
      .toBe('complete');
    expect(inspection.penalties.total_s).toBe(2);

    const entries = (await server.api('GET', '/api/entries')).body as Json[];
    const steward = await startRace(
      server,
      [entryId, ...entries.filter((e) => e.kind === 'baseline').map((e) => e.id as string)],
      'long-reach',
      2,
      5,
    );
    const car = steward.replay.cars.findIndex((c) => c.car_id === entryId);
    // The replay carries it as the contract says: one penalty event at time 0 with its source.
    const events = steward.replay.events.filter((e) => e.type === 'penalty' && e.car === car);
    expect(events[0]).toMatchObject({ t_s: 0, time_s: 2, source: 'stewards' });

    await openRace(steward);
    await page.evaluate('window.__gt3.seek(1.5)');
    const row = page.locator(`[data-testid=tower-row][data-car="${car}"]`);
    const mark = row.getByTestId('tower-penalty');
    // Shown from the start of the race, with its seconds.
    await expect(mark).toBeVisible();
    await expect(mark).toContainText('+2');
    await expect(row).toHaveAttribute('data-penalty', '2');
    await page.waitForTimeout(500);
    await shot('checklist-7-timing-tower-steward-penalty.png');
    const label = (await mark.getAttribute('aria-label')) ?? '';
    const flash = (
      await page
        .getByTestId('penalty-flash')
        .first()
        .innerText()
        .catch(() => '')
    ).replace(/\s+/g, ' ');
    console.log(
      'checklist 7, steward penalty:',
      JSON.stringify({
        race: steward.raceId,
        replay_event: events[0],
        tower_label: label,
        lower_third: flash,
      }),
    );
    // And named for what it is. schemas/SIM_API.md, "Steward penalties": the event has
    // `source: "stewards"` "so a viewer can show it from the start and tell it from a
    // track-limits penalty".
    expect(label, "the tower's label for a steward penalty").toMatch(/steward/i);
    expect(label, "the tower's label for a steward penalty").not.toMatch(/track.limits/i);
    expect(flash, 'the lower third for a steward penalty').not.toMatch(/track limits/i);
  } finally {
    const off = await server.gt3(['settings', 'legacy_scrutineering=false']);
    expect(off.code).toBe(0);
  }
});
