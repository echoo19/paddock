/**
 * Synthetic replays and race results for tests and the stress fixture. Cars
 * follow the track centerline at constant speeds (no physics; this only has to
 * be well-formed playback input), and the race and finish rules of
 * schemas/SIM_API.md decide laps, flags, events, and the classification.
 *
 * Used by unit tests (awkward shapes: 2 or 12 cars, 1 or 10 laps, grid cars at
 * lap -1, retirements, missing cosmetics) and by scripts/fixture-data.ts for
 * the mark-heavy 8-car, 10-lap stress replay. Never shipped to the browser.
 */
import type { Design, RaceResult, Replay, TrackGeometry } from '@paddock/shared';

export interface SyntheticCar {
  /** Meters per second along the centerline. */
  speed: number;
  /** Meters behind the start line at t = 0. 0 starts on the line (lap 0). */
  gridBehind?: number;
  /** Stop and retire once this much race progress (m) is reached. */
  retireAtProgress?: number;
  /**
   * Track-limits excursions: each ends when the car's race progress (m) passes
   * `atProgress` and adds `seconds` to its total time, charged to the lap it is
   * on (schemas/SIM_API.md, "Track limits").
   */
  penalties?: { atProgress: number; seconds: number }[];
  name?: string;
  design?: Design;
  model?: string;
  harness?: string;
}

export interface SyntheticOptions {
  track: TrackGeometry;
  cars: SyntheticCar[];
  laps: number;
  dt?: number;
  kind?: Replay['kind'];
  /** Fraction of frames on which all four tire-mark bits are set, 0-1. */
  markRate?: number;
  /** Seconds to keep recording after the last car is flagged or stopped. */
  tail?: number;
  defaultDesign: Design;
}

const C = 12;
/** How a flagged car slows past the line (s), and how far off the line it parks (m). */
const PARK_TAU_S = 1.5;
const PARK_OFFSET_M = 3;
const FLAG = { lockup: 1, wheelspin: 2, sliding: 32, finished: 64, retired: 128, marks: 0xf00 };

function pointAt(track: TrackGeometry, s: number): { x: number; y: number; h: number } {
  const n = track.centerline.length;
  const len = track.length_m;
  const u = (((s % len) + len) % len) / track.ds_m;
  const i = Math.floor(u) % n;
  const j = (i + 1) % n;
  const f = u - Math.floor(u);
  const a = track.centerline[i] ?? [0, 0];
  const b = track.centerline[j] ?? [0, 0];
  return {
    x: a[0] + (b[0] - a[0]) * f,
    y: a[1] + (b[1] - a[1]) * f,
    h: Math.atan2(b[1] - a[1], b[0] - a[0]),
  };
}

function rand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface CarRun {
  stopAt: number | null; // progress where it stops (finish crossing or retirement)
  stopT: number | null;
  status: 'running' | 'finished' | 'retired';
  lapsCompleted: number;
  lastCrossT: number;
  laps: number[];
  finishEvent: boolean;
  penalty: number;
}

export function syntheticRace(opts: SyntheticOptions): { replay: Replay; result: RaceResult } {
  const { track, laps } = opts;
  const dt = opts.dt ?? 0.05;
  const len = track.length_m;
  const next = rand(opts.cars.length * 7919 + laps);
  const runs: CarRun[] = opts.cars.map(() => ({
    stopAt: null,
    stopT: null,
    status: 'running',
    lapsCompleted: 0,
    lastCrossT: 0,
    laps: [],
    finishEvent: false,
    penalty: 0,
  }));
  const incidents: RaceResult['incidents'] = [];
  const progressAt = (car: number, t: number): number => {
    const c = opts.cars[car]!;
    const raw = c.speed * t - (c.gridBehind ?? 0);
    const r = runs[car]!;
    return r.stopAt !== null && raw >= r.stopAt ? r.stopAt : raw;
  };
  const events: Replay['events'] = [{ t_s: 0, type: 'start', car: 0 }];
  let winnerT: number | null = null;
  // Walk time in fine steps to place crossings, finishes, and retirements.
  const step = dt / 4;
  const horizon = 300 * laps;
  let t = 0;
  let allStopped = false;
  for (; t < horizon && !allStopped; t += step) {
    allStopped = true;
    opts.cars.forEach((c, car) => {
      const r = runs[car]!;
      if (r.status !== 'running') return;
      allStopped = false;
      const p0 = c.speed * t - (c.gridBehind ?? 0);
      const p1 = c.speed * (t + step) - (c.gridBehind ?? 0);
      if (c.retireAtProgress !== undefined && p1 >= c.retireAtProgress) {
        r.status = 'retired';
        r.stopAt = c.retireAtProgress;
        r.stopT = t + (c.retireAtProgress - p0) / c.speed;
        events.push({ t_s: round(r.stopT), type: 'retire', car });
        return;
      }
      for (const pen of c.penalties ?? []) {
        if (p0 < pen.atProgress && p1 >= pen.atProgress) {
          const at = t + (pen.atProgress - p0) / c.speed;
          const lap = Math.floor(pen.atProgress / len) + 1;
          r.penalty += pen.seconds;
          events.push({ t_s: round(at), type: 'penalty', car, lap, time_s: pen.seconds });
          incidents.push({
            t_s: round(at),
            lap,
            s_m: round(pen.atProgress - (lap - 1) * len),
            type: 'track_limits',
            car_id: `car_${car}`,
          });
        }
      }
      const k0 = Math.floor(p0 / len);
      const k1 = Math.floor(p1 / len);
      if (k1 > k0 && k1 >= 0) {
        const crossP = k1 * len;
        const crossT = t + (crossP - p0) / c.speed;
        const firstCrossing = k1 === 0;
        if (!firstCrossing) {
          r.lapsCompleted = k1;
          const lapTime = crossT - r.lastCrossT;
          r.laps.push(lapTime);
          events.push({ t_s: round(crossT), type: 'lap', car, lap: k1, time_s: round(lapTime) });
        }
        r.lastCrossT = crossT;
        const flagged = winnerT !== null && crossT >= winnerT;
        if (!firstCrossing && k1 >= laps && winnerT === null) {
          winnerT = crossT;
        }
        if ((!firstCrossing && k1 >= laps) || flagged) {
          r.status = 'finished';
          r.stopAt = crossP;
          r.stopT = crossT;
          r.finishEvent = !firstCrossing;
          if (!firstCrossing) {
            events.push({
              t_s: round(crossT),
              type: 'finish',
              car,
              lap: k1,
              // Total time, penalties included, as the simulator writes it.
              time_s: round(crossT + r.penalty),
            });
          }
        }
      }
    });
  }
  const end = Math.max(...runs.map((r) => r.stopT ?? t)) + (opts.tail ?? 2);
  const frameCount = Math.max(1, Math.round(end / dt) + 1);
  const frames: number[][] = opts.cars.map(() => []);
  for (let f = 0; f < frameCount; f++) {
    const time = f * dt;
    opts.cars.forEach((c, car) => {
      const r = runs[car]!;
      const stopped = r.stopT !== null && time >= r.stopT;
      // A flagged car brakes past the line and parks off it, alternately left
      // and right, as the simulator's cars do; a retired car stops dead.
      const after = stopped && r.status === 'finished' ? time - (r.stopT ?? 0) : 0;
      const roll = c.speed * PARK_TAU_S * (1 - Math.exp(-after / PARK_TAU_S));
      const p = progressAt(car, time) + roll;
      const lap = p < 0 ? -1 : Math.floor(p / len);
      const s = p < 0 ? p + len : p - lap * len;
      const pt = pointAt(track, s);
      const side = (car % 2 === 0 ? 1 : -1) * PARK_OFFSET_M * Math.min(1, after / 2);
      pt.x += -Math.sin(pt.h) * side;
      pt.y += Math.cos(pt.h) * side;
      let flags = 0;
      if (stopped && r.status === 'finished') flags |= FLAG.finished;
      if (stopped && r.status === 'retired') flags |= FLAG.retired;
      if (!stopped && f > 0) {
        if (opts.markRate && next() < opts.markRate) flags |= FLAG.marks | FLAG.sliding;
        if (time < 1.2) flags |= FLAG.wheelspin;
      }
      const row = new Array<number>(C).fill(0);
      row[0] = Math.round(pt.x * 100);
      row[1] = Math.round(pt.y * 100);
      let h = Math.round(pt.h * 1000);
      if (h <= -3142) h += 6283;
      if (h > 3142) h -= 6283;
      row[2] = h;
      row[3] = stopped
        ? Math.round(c.speed * 100 * Math.exp(-after / PARK_TAU_S) * (after > 0 ? 1 : 0))
        : Math.round(c.speed * 100);
      row[5] = stopped ? 0 : 100;
      row[7] = 3;
      row[8] = lap;
      row[9] = Math.min(Math.round(len * 100) - 1, Math.max(0, Math.round(s * 100)));
      row[10] = Math.round(Math.min(1000, time));
      row[11] = flags;
      frames[car]!.push(...row);
    });
  }
  events.sort((a, b) => a.t_s - b.t_s);
  // Fastest lap events in time order.
  let fastest = Infinity;
  const withFastest: Replay['events'] = [];
  for (const e of events) {
    withFastest.push(e);
    if (e.type === 'lap' && (e.time_s ?? Infinity) < fastest) {
      fastest = e.time_s ?? Infinity;
      withFastest.push({ ...e, type: 'fastest_lap' });
    }
  }
  const replay: Replay = {
    format: 'paddock-replay-1',
    kind: opts.kind ?? 'race',
    sim_version: '0.0.0-synthetic',
    ruleset: 'paddock-gt-v1',
    seed: 1,
    laps,
    track,
    dt_s: dt,
    frame_count: frameCount,
    channels: [
      'x_cm',
      'y_cm',
      'heading_mrad',
      'speed_cms',
      'steer_mrad',
      'throttle_pct',
      'brake_pct',
      'gear',
      'lap',
      's_cm',
      'wear_permille',
      'flags',
    ],
    cars: opts.cars.map((c, i) => ({
      car_id: `car_${i}`,
      name: c.name ?? `Car ${i + 1}`,
      design: c.design ?? opts.defaultDesign,
      ...(c.model !== undefined ? { model: c.model } : {}),
      ...(c.harness !== undefined ? { harness: c.harness } : {}),
    })),
    frames,
    events: withFastest,
    hash: '0'.repeat(64),
  };
  const order = opts.cars
    .map((_, car) => car)
    .sort((a, b) => {
      const ra = runs[a]!;
      const rb = runs[b]!;
      if (ra.lapsCompleted !== rb.lapsCompleted) return rb.lapsCompleted - ra.lapsCompleted;
      // Total time includes penalties (SIM_API classification order).
      const ta = (ra.lapsCompleted > 0 ? ra.lastCrossT : 0) + ra.penalty;
      const tb = (rb.lapsCompleted > 0 ? rb.lastCrossT : 0) + rb.penalty;
      if (ta !== tb) return ta - tb;
      const pa = progressAt(a, end);
      const pb = progressAt(b, end);
      if (pa !== pb) return pb - pa;
      return a - b;
    });
  const winner = runs[order[0] ?? 0]!;
  const fastestCar = withFastest.filter((e) => e.type === 'fastest_lap').at(-1);
  const result: RaceResult = {
    sim_version: replay.sim_version,
    ruleset: replay.ruleset,
    track_id: track.track_id,
    seed: 1,
    laps,
    contact: true,
    grid: replay.cars.map((c) => c.car_id),
    classification: order.map((car, i) => {
      const r = runs[car]!;
      const total = round((r.lapsCompleted > 0 ? r.lastCrossT : 0) + r.penalty);
      const best = r.laps.length ? round(Math.min(...r.laps)) : undefined;
      return {
        position: i + 1,
        car_id: `car_${car}`,
        status: r.status === 'retired' ? 'dnf' : 'finished',
        grid_position: car + 1,
        laps_completed: r.lapsCompleted,
        total_time_s: total,
        ...(i > 0 && r.lapsCompleted === winner.lapsCompleted
          ? { gap_s: round(r.lastCrossT + r.penalty - (winner.lastCrossT + winner.penalty)) }
          : {}),
        ...(r.penalty > 0 ? { penalty_s: round(r.penalty) } : {}),
        ...(best !== undefined ? { best_lap_s: best } : {}),
        top_speed_kph: round(opts.cars[car]!.speed * 3.6),
        incident_count: incidents.filter((x) => x.car_id === `car_${car}`).length,
      };
    }),
    ...(fastestCar
      ? {
          fastest_lap: {
            car_id: `car_${fastestCar.car}`,
            lap: fastestCar.lap ?? 1,
            time_s: fastestCar.time_s ?? 0,
          },
        }
      : {}),
    incidents,
    replay_hash: replay.hash,
    result_hash: '1'.repeat(64),
  };
  return { replay, result };
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/** The mark-heavy stress case: 8 cars, 10 laps, all four tire-mark bits on most frames. */
export function stressRace(
  track: TrackGeometry,
  designs: Design[],
): { replay: Replay; result: RaceResult } {
  return syntheticRace({
    track,
    laps: 10,
    markRate: 0.85,
    defaultDesign: designs[0]!,
    cars: Array.from({ length: 8 }, (_, i) => ({
      speed: 40 - i * 0.6,
      gridBehind: 8 + i * 8,
      name: `Stress ${i + 1}`,
      design: designs[i % designs.length]!,
      model: 'synthetic',
      harness: 'stress',
    })),
  });
}

/**
 * Track-limits penalties in a race (route #/race/penalties in fixture mode):
 * six cars, three laps, three excursions. The second car on the road takes two
 * and drops places in the classification once its penalty time counts.
 */
export function penaltyRace(
  track: TrackGeometry,
  designs: Design[],
): { replay: Replay; result: RaceResult } {
  const len = track.length_m;
  return syntheticRace({
    track,
    laps: 3,
    markRate: 0.04,
    defaultDesign: designs[0]!,
    cars: Array.from({ length: 6 }, (_, i) => ({
      speed: 38 - i * 0.35,
      gridBehind: 6 + i * 8,
      name: designs[i % designs.length]?.cosmetic?.name ?? `Car ${i + 1}`,
      design: designs[i % designs.length]!,
      model: 'synthetic',
      harness: 'penalties',
      ...(i === 1
        ? {
            penalties: [
              { atProgress: len * 0.62, seconds: 5 },
              { atProgress: len * 2.3, seconds: 5 },
            ],
          }
        : i === 4
          ? { penalties: [{ atProgress: len * 1.45, seconds: 5 }] }
          : {}),
    })),
  });
}
