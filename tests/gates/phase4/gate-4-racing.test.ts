/**
 * Gate 4 (BUILD.md Phase 4, multi-car racing) on the canonical WASM build, written from
 * BUILD.md and schemas/SIM_API.md ("Races", "DNF", "Hashes"), not from the implementation.
 *
 * Item 1  8 cars, 10 laps, 200 seeds: every race finishes, with no stuck or deadlocked cars.
 * Item 2  A car that is 2% faster and starts last finishes ahead of where it started in at
 *         least 90% of seeds.
 * Item 3  Same seed gives an identical result hash.
 * Item 4  Headless speed is at least 200 times real time for an 8-car race on WASM.
 *
 * What the gate leaves open, and QA's reading (scenarios.mjs has the detail):
 *
 * - Item 1 runs on each public track with a field of mixed pace (the four baseline entries
 *   twice over), 200 seeds each. "Finishes": some car completes the 10 laps and every car is
 *   classified `finished`. "Stuck or deadlocked": SIM_API.md's own rule marks a car `dnf` when
 *   it makes less than 1 m of progress in 20 s or runs out of the time limit, so any `dnf`
 *   fails; and a car that crawls without tripping that rule would show as an average race lap
 *   far above its own best lap, which is checked too.
 * - Item 2: "2% faster" is 2.00% (within 0.05 points) less solo time over the race distance,
 *   measured here on WASM, never the driver's planned lap. It is built four ways (grip, power,
 *   aero, winner) on each public track, seven identical field cars ahead of the fast car. The
 *   threshold applies to every case on every track separately: an average would hide a track
 *   or a kind of car where passing does not work.
 *   A fifth pair is not tuned but found: two random valid designs 2% apart on the stopwatch
 *   whose theoretical laps are closest. It is kept apart as a finding, with the same threshold.
 * - Item 4 runs tests/gates/phase4/speed-bench.mjs in its own process and takes, per track
 *   and grid, the best of five races: wall-clock time of the export call with the replay not
 *   recorded. Other suites share the machine while this one runs, so a slower repetition says
 *   nothing about the simulator, but the best one must still reach 200x.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { RaceResult, Replay, Track } from '@paddock/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WasmPool, publicTracks } from '../support/wasm-pool.mjs';
import {
  CASES,
  FIELD_SIZE,
  GAP_TOLERANCE_PCT,
  RACE_LAPS,
  SEEDS,
  TARGET_GAP_PCT,
  baselineDesigns,
  gridOf,
  planBlindPair,
  raceRequest,
  ruleset,
  summarize,
  tally,
  tunePair,
  type RaceCarInput,
  type RaceSummary,
} from './scenarios.mjs';

const MIN_GAINED_PCT = 90;
const MIN_SPEED_X = 200;
/** A car whose average race lap is more than this many times its own best lap was stuck. */
const STUCK_LAP_RATIO = 1.5;

const tracks = publicTracks();
const seeds = Array.from({ length: SEEDS }, (_, i) => i + 1);
let pool: WasmPool;

beforeAll(() => {
  pool = new WasmPool();
});
afterAll(async () => {
  await pool?.close();
});

interface RaceResponse {
  result: RaceResult;
  replay?: Replay;
}

async function race(cars: RaceCarInput[], track: Track, seed: number): Promise<RaceSummary> {
  const { result } = await pool.value<RaceResponse>('run_race', raceRequest(cars, track, seed));
  return summarize(result, cars.at(-1)!.car_id);
}

const baselineGrid = (): RaceCarInput[] => {
  const base = baselineDesigns();
  return Array.from({ length: FIELD_SIZE }, (_, i) => ({
    car_id: `car${i + 1}`,
    name: `${base[i % 4]!.name} ${1 + Math.floor(i / 4)}`,
    design: base[i % 4]!.design,
  }));
};

/** Why a race did not finish cleanly in the gate's sense (empty when it did). */
function finishProblems(r: RaceSummary): string[] {
  const out: string[] = [];
  if (r.statuses.length !== FIELD_SIZE) out.push(`${r.statuses.length} cars classified`);
  if (r.winner_laps !== RACE_LAPS) out.push(`the leader completed ${r.winner_laps} laps`);
  if (r.dnf > 0) out.push(`${r.dnf} dnf`);
  for (const [id, , laps, time, best] of r.cars) {
    if (laps === 0) out.push(`${id} completed no lap`);
    else if (best !== null && time / laps > STUCK_LAP_RATIO * best) {
      out.push(`${id} averaged ${(time / laps).toFixed(1)} s a lap against a best of ${best} s`);
    }
  }
  return out;
}

describe('gate 4 item 1: 8 cars, 10 laps, 200 seeds, every race finishes', () => {
  it.each(tracks.map((t) => [t.id, t] as const))(
    '%s: every race finishes with no stuck or deadlocked car',
    async (_id, track) => {
      const cars = baselineGrid();
      const rows = await Promise.all(seeds.map((seed) => race(cars, track, seed)));
      const bad = rows
        .map((r) => ({ seed: r.seed, problems: finishProblems(r) }))
        .filter((r) => r.problems.length > 0);
      const contacts = rows.reduce((a, r) => a + r.contacts, 0) / rows.length;
      const slowest = Math.max(
        ...rows.flatMap((r) =>
          r.cars.filter((c) => c[2] > 0 && c[4] !== null).map((c) => c[3] / c[2] / c[4]!),
        ),
      );
      console.log(
        `gate 4 item 1 ${track.id}: ${rows.length - bad.length}/${rows.length} races finished clean, ` +
          `${rows.reduce((a, r) => a + r.dnf, 0)} dnf cars, ${contacts.toFixed(2)} contacts per race, ` +
          `largest average-lap to best-lap ratio ${slowest.toFixed(3)}`,
      );
      expect(rows).toHaveLength(SEEDS);
      expect(
        bad.map((b) => `seed ${b.seed}: ${b.problems.join('; ')}`),
        'races that did not finish clean',
      ).toEqual([]);
    },
    3_600_000,
  );
});

describe('gate 4 item 2: a 2% faster car starting last gains a place in at least 90% of seeds', () => {
  const cases = (Object.keys(CASES) as (keyof typeof CASES)[]).flatMap((name) =>
    tracks.map((track) => [name, track.id, track] as const),
  );

  it.each(cases)(
    '%s on %s',
    async (name, _id, track) => {
      const pair = await tunePair(pool, CASES[name], track);
      // The pair is what the test claims it is: 2% apart on solo pace, and both legal (the
      // race export refuses an invalid design).
      expect(Math.abs(pair.gap_pct - TARGET_GAP_PCT)).toBeLessThanOrEqual(GAP_TOLERANCE_PCT);
      const cars = gridOf(pair.field, pair.fast);
      expect(cars.at(-1)!.car_id).toBe('fast');
      const rows = await Promise.all(seeds.map((seed) => race(cars, track, seed)));
      const t = tally(rows);
      console.log(
        `gate 4 item 2 ${name} ${track.id}: gap ${pair.gap_pct.toFixed(3)}% ` +
          `(fast ${pair.fast_solo.pace_s} s top ${pair.fast_solo.top_speed_kph} km/h, ` +
          `field ${pair.field_solo.pace_s} s top ${pair.field_solo.top_speed_kph} km/h); ` +
          `gained ${t.gained}/${t.races} (${t.gained_pct.toFixed(1)}%), places P1..P8 ${t.positions.join(' ')}, ` +
          `${t.dnf_cars} dnf cars, ${t.contacts_per_race.toFixed(2)} contacts per race`,
      );
      expect(rows.every((r) => r.watch!.grid === FIELD_SIZE)).toBe(true);
      expect(t.races).toBe(SEEDS);
      expect(t.gained_pct).toBeGreaterThanOrEqual(MIN_GAINED_PCT);
      // The same races count toward item 1: nobody is stuck while being passed.
      expect(rows.flatMap((r) => finishProblems(r).map((p) => `seed ${r.seed}: ${p}`))).toEqual([]);
    },
    3_600_000,
  );
});

describe('gate 4 item 2, finding: a car 2% faster on the stopwatch but not by the driver plan', () => {
  // SIM_API.md "Giving way": a yield is owed only when the car behind is at least 1% quicker
  // by planned lap, and the document says a clean pass on merit by a car 2% quicker barely
  // exists on the public tracks. The plan and the stopwatch do not always agree, so QA takes
  // two ordinary legal cars that are 2.00% apart on solo pace and whose theoretical laps are
  // closest (scenarios.mjs, planBlindPair). The gate does not say "2% faster by the driver's
  // estimate"; it says 2% faster, so the same 90% applies. Red on simulator 0.6.0.
  it.each(tracks.map((t) => [t.id, t] as const))(
    'plan-blind pair on %s',
    async (_id, track) => {
      const pair = await planBlindPair(pool, track);
      expect(Math.abs(pair.gap_pct - TARGET_GAP_PCT)).toBeLessThanOrEqual(GAP_TOLERANCE_PCT);
      const cars = gridOf(pair.field, pair.fast);
      const rows = await Promise.all(seeds.map((seed) => race(cars, track, seed)));
      const t = tally(rows);
      console.log(
        `gate 4 item 2 plan-blind ${track.id}: solo gap ${pair.gap_pct.toFixed(3)}%, theoretical-lap gap ${pair.plan_gap_pct.toFixed(3)}% ` +
          `(fast ${pair.fast_solo.pace_s} s top ${pair.fast_solo.top_speed_kph} km/h, ` +
          `field ${pair.field_solo.pace_s} s top ${pair.field_solo.top_speed_kph} km/h); ` +
          `gained ${t.gained}/${t.races} (${t.gained_pct.toFixed(1)}%), places P1..P8 ${t.positions.join(' ')}, ` +
          `${t.dnf_cars} dnf cars, ${t.contacts_per_race.toFixed(2)} contacts per race`,
      );
      expect(t.races).toBe(SEEDS);
      expect(rows.flatMap((r) => finishProblems(r).map((p) => `seed ${r.seed}: ${p}`))).toEqual([]);
      expect(t.gained_pct).toBeGreaterThanOrEqual(MIN_GAINED_PCT);
    },
    3_600_000,
  );
});

describe('gate 4 item 3: the same seed gives an identical result hash', () => {
  const track = tracks[0]!;
  const cars = baselineGrid();
  const hashScript = `
    const sim = require(${JSON.stringify(fileURLToPath(new URL('../../../crates/sim-wasm/pkg/sim_wasm.js', import.meta.url)))});
    const text = sim.run_race(require('node:fs').readFileSync(0, 'utf8'));
    const { createHash } = require('node:crypto');
    const v = JSON.parse(text).value.result;
    console.log(JSON.stringify({ result_hash: v.result_hash, replay_hash: v.replay_hash, bytes: createHash('sha256').update(text).digest('hex') }));
  `;
  const inFreshProcess = (request: unknown) =>
    JSON.parse(
      execFileSync(process.execPath, ['-e', hashScript], {
        input: JSON.stringify(request),
        encoding: 'utf8',
        maxBuffer: 1 << 28,
      }),
    ) as { result_hash: string; replay_hash: string; bytes: string };

  it('a race run twice in fresh processes returns the same bytes and the same hashes', () => {
    const request = { ...raceRequest(cars, track, 7), record_replay: true };
    const a = inFreshProcess(request);
    const b = inFreshProcess(request);
    expect(a.result_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toEqual(a);
  }, 600_000);

  it('on every public track, 10 seeds run twice on workers with different histories agree', async () => {
    for (const t of tracks) {
      const some = seeds.slice(0, 10);
      const first = await Promise.all(some.map((seed) => race(cars, t, seed)));
      // Reversed order, so each seed lands on a worker that has run different races before.
      const second = await Promise.all([...some].reverse().map((seed) => race(cars, t, seed)));
      second.reverse();
      expect(second.map((r) => r.result_hash)).toEqual(first.map((r) => r.result_hash));
      expect(second.map((r) => r.replay_hash)).toEqual(first.map((r) => r.replay_hash));
      expect(second).toEqual(first);
    }
  }, 1_200_000);

  it('the hash does not depend on record_replay, and does depend on the seed and the grid', async () => {
    const run = async (request: unknown) =>
      (await pool.value<RaceResponse>('run_race', request)).result;
    const base = raceRequest(cars, track, 11);
    const [plain, recorded, otherSeed, otherGrid] = await Promise.all([
      run(base),
      run({ ...base, record_replay: true }),
      run({ ...base, seed: 12 }),
      run({ ...base, cars: [...cars].reverse() }),
    ]);
    expect(recorded.result_hash).toBe(plain.result_hash);
    expect(recorded.replay_hash).toBe(plain.replay_hash);
    expect(recorded.classification).toEqual(plain.classification);
    expect(otherSeed.result_hash).not.toBe(plain.result_hash);
    expect(otherGrid.result_hash).not.toBe(plain.result_hash);
    // The result names what it was run with, so it can be re-run (SPEC "Determinism").
    expect(plain.seed).toBe(11);
    expect(plain.sim_version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(plain.ruleset).toBe(ruleset.id);
    expect(plain.grid).toEqual(cars.map((c) => c.car_id));
  }, 600_000);
});

describe('gate 4 item 4: an 8-car race runs at least 200 times faster than real time on WASM', () => {
  interface BenchRow {
    grid: string;
    track: string;
    replay: boolean;
    simulated_s: number;
    best_x: number;
    worst_x: number;
    dnf: number;
    same_hash: boolean;
  }

  it('best of five races per track and grid, replay not recorded', () => {
    const script = fileURLToPath(new URL('./speed-bench.mjs', import.meta.url));
    const report = JSON.parse(
      execFileSync(process.execPath, [script, '--json', '--reps', '5'], {
        encoding: 'utf8',
        maxBuffer: 1 << 26,
      }),
    ) as { load_before: number[]; load_after: number[]; rows: BenchRow[] };
    for (const r of report.rows) {
      console.log(
        `gate 4 item 4 ${r.grid} ${r.track} replay ${r.replay ? 'on' : 'off'}: ` +
          `${r.simulated_s.toFixed(1)} s simulated, ${r.worst_x.toFixed(0)}x to ${r.best_x.toFixed(0)}x real time`,
      );
    }
    console.log(
      `gate 4 item 4 load average before ${report.load_before.map((x) => x.toFixed(1)).join(' ')}, ` +
        `after ${report.load_after.map((x) => x.toFixed(1)).join(' ')}`,
    );
    const headless = report.rows.filter((r) => !r.replay);
    expect(headless).toHaveLength(2 * tracks.length);
    expect(report.rows.every((r) => r.same_hash && r.dnf === 0)).toBe(true);
    for (const r of headless) {
      expect(r.best_x, `${r.grid} on ${r.track}`).toBeGreaterThanOrEqual(MIN_SPEED_X);
    }
  }, 1_800_000);
});
