/**
 * Two simulator inputs from schemas/SIM_API.md that no phase gate covers, tested on the
 * canonical WASM build (crates/sim-wasm/pkg) through its raw exports, so "byte-identical" means
 * the exact response text:
 *
 * - `start_offset` on a time trial ("Start offset"): absent and both-zero give exactly the
 *   bytes of a request without it; a non-zero offset moves the standing start by the stated
 *   amount (back along the start heading, sideways positive to the right), shows lap -1 until a
 *   car that starts behind the line crosses it, puts the extra distance into lap 1 (about 25 ms
 *   per metre for the reference car), and changes the replay hash; values outside 0..=5 m back
 *   and -1..=1 m sideways are refused with `invalid_request`.
 * - `penalty_s` on a race car ("Steward penalties"): absent and 0 give exactly the bytes of a
 *   request without it; a penalty is added to the car's `penalty_s` and `total_time_s`, enters
 *   the classification and `gap_s`, never changes how the car drives (identical frames), shows
 *   as one `penalty` event at t 0 on lap 1 with `source: "stewards"`, and can reorder the
 *   classification; values outside 0..=600 are refused with `invalid_request`.
 *
 * Written from SIM_API.md and the replay, telemetry and race-result schemas only.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  Design,
  RaceResult,
  Replay,
  Ruleset,
  Telemetry,
  Track,
  TrackGeometry,
} from '@paddock/shared';
import { assertSchema, readJson, repoRoot } from '../phase1/support.js';

interface SimExports {
  run_time_trial(json: string): string;
  run_race(json: string): string;
  track_geometry(json: string): string;
}
const wasm = createRequire(import.meta.url)(
  join(repoRoot, 'crates', 'sim-wasm', 'pkg', 'sim_wasm.js'),
) as SimExports;

type Envelope<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } };
function call<T>(raw: string): T {
  const env = JSON.parse(raw) as Envelope<T>;
  if (!env.ok) throw new Error(`${env.error.code}: ${env.error.message}`);
  return env.value;
}
function refusal(raw: string): { code: string; message: string } {
  const env = JSON.parse(raw) as Envelope<unknown>;
  if (env.ok) throw new Error('the simulator accepted the request');
  return env.error;
}

const ruleset = readJson<Ruleset>('rules/paddock-gt-v1.json');
const reference = readJson<Design>('schemas/examples/design.reference.json');
const tracks = ['copper-quay', 'hollow-ridge', 'long-reach'].map((id) =>
  readJson<Track>(`tracks/${id}.json`),
);
const copperQuay = tracks[0]!;

/** Replay frame layout (replay.schema.json `channels`). */
const CH = { x_cm: 0, y_cm: 1, lap: 8 } as const;
const NCH = 12;
const channel = (frames: number[], frame: number, ch: number) => frames[frame * NCH + ch]!;

// ---------------------------------------------------------------------------------------------
// start_offset
// ---------------------------------------------------------------------------------------------

interface TimeTrialValue {
  telemetry: Telemetry;
  replay?: Replay;
}

function timeTrialJson(track: Track, extra: Record<string, unknown> = {}, laps = 2): string {
  return JSON.stringify({ design: reference, ruleset, track, laps, seed: 7, ...extra });
}

describe('SIM_API start_offset on a time trial', () => {
  const plain = wasm.run_time_trial(timeTrialJson(copperQuay));
  const plainValue = call<TimeTrialValue>(plain);

  it('absent or with both values 0 gives exactly the bytes of a request without it', () => {
    const zero = wasm.run_time_trial(
      timeTrialJson(copperQuay, { start_offset: { back_m: 0, lateral_m: 0 } }),
    );
    expect(zero).toBe(plain);
    // The same holds without the replay: the hash is the same with or without record_replay.
    const bare = wasm.run_time_trial(timeTrialJson(copperQuay, { record_replay: false }));
    const zeroBare = wasm.run_time_trial(
      timeTrialJson(copperQuay, {
        record_replay: false,
        start_offset: { back_m: 0, lateral_m: 0 },
      }),
    );
    expect(zeroBare).toBe(bare);
    expect(call<TimeTrialValue>(bare).telemetry.replay_hash).toBe(plainValue.telemetry.replay_hash);
  });

  it('an offset with one value given and the other left out leaves the other at 0', () => {
    // Reading of SIM_API.md: both fields are optional and an absent shift is no shift.
    for (const offset of [{}, { back_m: 0 }, { lateral_m: 0 }]) {
      expect(
        wasm.run_time_trial(timeTrialJson(copperQuay, { start_offset: offset })),
        JSON.stringify(offset),
      ).toBe(plain);
    }
    const backOnly = wasm.run_time_trial(
      timeTrialJson(copperQuay, { start_offset: { back_m: 2 } }),
    );
    const backAndZero = wasm.run_time_trial(
      timeTrialJson(copperQuay, { start_offset: { back_m: 2, lateral_m: 0 } }),
    );
    expect(backOnly).toBe(backAndZero);
  });

  it('without an offset the car starts on the start line, on the centerline, on lap 0', () => {
    for (const track of tracks) {
      const geometry = call<TrackGeometry>(wasm.track_geometry(JSON.stringify(track)));
      const value = call<TimeTrialValue>(wasm.run_time_trial(timeTrialJson(track, {}, 1)));
      const frames = value.replay!.frames[0]!;
      expect(
        Math.abs(channel(frames, 0, CH.x_cm) - geometry.start.x * 100),
        track.id,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(channel(frames, 0, CH.y_cm) - geometry.start.y * 100),
        track.id,
      ).toBeLessThanOrEqual(1);
      expect(channel(frames, 0, CH.lap), track.id).toBe(0);
    }
  });

  it('a non-zero offset moves the start back along the heading and sideways to the right', () => {
    const offsets = [
      { back_m: 5, lateral_m: 0 },
      { back_m: 0, lateral_m: 1 },
      { back_m: 0, lateral_m: -1 },
      { back_m: 2.5, lateral_m: 0.4 },
      { back_m: 0.1, lateral_m: -0.05 },
    ];
    for (const track of tracks) {
      const geometry = call<TrackGeometry>(wasm.track_geometry(JSON.stringify(track)));
      const h = geometry.start.heading_rad;
      const base = call<TimeTrialValue>(wasm.run_time_trial(timeTrialJson(track, {}, 1)));
      const bx = channel(base.replay!.frames[0]!, 0, CH.x_cm);
      const by = channel(base.replay!.frames[0]!, 0, CH.y_cm);
      for (const o of offsets) {
        const v = call<TimeTrialValue>(
          wasm.run_time_trial(timeTrialJson(track, { start_offset: o }, 1)),
        );
        const f = v.replay!.frames[0]!;
        // Heading h points along (cos h, sin h); with y down and headings clockwise, the right
        // of the car is (-sin h, cos h).
        const ex = bx + 100 * (-o.back_m * Math.cos(h) - o.lateral_m * Math.sin(h));
        const ey = by + 100 * (-o.back_m * Math.sin(h) + o.lateral_m * Math.cos(h));
        const where = `${track.id} ${JSON.stringify(o)}`;
        expect(Math.abs(channel(f, 0, CH.x_cm) - ex), `${where} x`).toBeLessThanOrEqual(2);
        expect(Math.abs(channel(f, 0, CH.y_cm) - ey), `${where} y`).toBeLessThanOrEqual(2);
        expect(v.telemetry.replay_hash, where).not.toBe(base.telemetry.replay_hash);
      }
    }
  });

  it('starting behind the line: lap -1 until the line, no lap for that crossing, lap 1 carries the extra distance', () => {
    const back = call<TimeTrialValue>(
      wasm.run_time_trial(timeTrialJson(copperQuay, { start_offset: { back_m: 5 } })),
    );
    const frames = back.replay!.frames[0]!;
    expect(channel(frames, 0, CH.lap)).toBe(-1);
    const laps: number[] = [];
    for (let i = 0; i < back.replay!.frame_count; i++) laps.push(channel(frames, i, CH.lap));
    const firstZero = laps.indexOf(0);
    expect(firstZero).toBeGreaterThan(0);
    // -1 only before the first crossing, then never again; laps never go backwards.
    expect(laps.slice(0, firstZero).every((l) => l === -1)).toBe(true);
    expect(laps.slice(firstZero).every((l, i, a) => l >= 0 && (i === 0 || l >= a[i - 1]!))).toBe(
      true,
    );
    // The crossing ~5 m in completes no lap: the run still completes exactly the laps asked.
    const t = back.telemetry;
    expect(t.status).toBe('finished');
    expect(t.laps_completed).toBe(plainValue.telemetry.laps_completed);
    expect(t.laps.length).toBe(plainValue.telemetry.laps.length);
    // Lap 1 is timed from the start signal, so it includes the 5 m (about 25 ms per metre);
    // a fixed shift, so it is clearly positive and bounded.
    const extra = t.laps[0]!.time_s - plainValue.telemetry.laps[0]!.time_s;
    expect(extra / 5).toBeGreaterThan(0.01);
    expect(extra / 5).toBeLessThan(0.05);
  });

  it('different offsets give different replay hashes, and the same offset the same bytes', () => {
    const hashes = new Set<string>([plainValue.telemetry.replay_hash]);
    const offsets = [
      { back_m: 1 },
      { back_m: 2 },
      { lateral_m: 0.5 },
      { lateral_m: -0.5 },
      { back_m: 1, lateral_m: 0.5 },
    ];
    for (const o of offsets) {
      const raw = wasm.run_time_trial(timeTrialJson(copperQuay, { start_offset: o }));
      expect(wasm.run_time_trial(timeTrialJson(copperQuay, { start_offset: o }))).toBe(raw);
      const value = call<TimeTrialValue>(raw);
      assertSchema('telemetry', value.telemetry);
      assertSchema('replay', value.replay);
      hashes.add(value.telemetry.replay_hash);
    }
    expect(hashes.size).toBe(offsets.length + 1);
  });

  it('accepts the ends of both ranges', () => {
    for (const o of [
      { back_m: 5, lateral_m: 1 },
      { back_m: 0, lateral_m: -1 },
      { back_m: 5, lateral_m: -1 },
    ]) {
      const v = call<TimeTrialValue>(
        wasm.run_time_trial(timeTrialJson(copperQuay, { start_offset: o, record_replay: false })),
      );
      expect(v.telemetry.status, JSON.stringify(o)).toBe('finished');
    }
  });

  it('refuses an offset outside its range, of the wrong type, or with an unknown field', () => {
    const bad: unknown[] = [
      { back_m: -0.01 },
      { back_m: 5.01 },
      { back_m: 100 },
      { lateral_m: 1.01 },
      { lateral_m: -1.01 },
      { back_m: 1, lateral_m: 3 },
      { back_m: '1' },
      { lateral_m: null },
      { up_m: 1 },
      5,
      [1, 0],
    ];
    for (const o of bad) {
      const err = refusal(
        wasm.run_time_trial(timeTrialJson(copperQuay, { start_offset: o, record_replay: false })),
      );
      expect(err.code, JSON.stringify(o)).toBe('invalid_request');
      expect(err.message, JSON.stringify(o)).toContain('start_offset');
    }
  });
});

// ---------------------------------------------------------------------------------------------
// penalty_s
// ---------------------------------------------------------------------------------------------

interface RaceValue {
  result: RaceResult;
  replay?: Replay;
}
interface CarSpec {
  car_id: string;
  name: string;
  design: Design;
  penalty_s?: unknown;
}

/** One engine tier down: a slower car that is still valid (it costs less). */
const slower: Design = structuredClone(reference);
slower.powertrain.engine_tier = reference.powertrain.engine_tier - 1;

function grid(penalties: Record<string, unknown> = {}): CarSpec[] {
  const cars: CarSpec[] = [
    { car_id: 'fast', name: 'Fast', design: reference },
    { car_id: 'slow', name: 'Slow', design: slower },
    { car_id: 'fast2', name: 'Fast Two', design: reference },
  ];
  for (const car of cars) if (car.car_id in penalties) car.penalty_s = penalties[car.car_id];
  return cars;
}

function raceJson(cars: CarSpec[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ cars, ruleset, track: copperQuay, laps: 2, seed: 3, ...extra });
}

const MS = 0.0011; // times are reported to the millisecond

describe('SIM_API penalty_s on race cars', () => {
  const plain = wasm.run_race(raceJson(grid()));
  const base = call<RaceValue>(plain);
  const row = (r: RaceResult, id: string) => r.classification.find((c) => c.car_id === id)!;

  it('the race without penalties is a clean finish for every car', () => {
    expect(slower.powertrain.engine_tier).toBeGreaterThanOrEqual(1);
    assertSchema('race-result', base.result);
    assertSchema('replay', base.replay);
    for (const c of base.result.classification) expect(c.status, c.car_id).toBe('finished');
    // No steward penalty event without a steward penalty.
    expect(base.replay!.events.some((e) => e.source === 'stewards')).toBe(false);
  });

  it('absent or 0 gives exactly the bytes of a request without it', () => {
    expect(wasm.run_race(raceJson(grid({ fast: 0 })))).toBe(plain);
    expect(wasm.run_race(raceJson(grid({ fast: 0, slow: 0, fast2: 0 })))).toBe(plain);
    const bare = wasm.run_race(raceJson(grid(), { record_replay: false }));
    expect(wasm.run_race(raceJson(grid({ slow: 0 }), { record_replay: false }))).toBe(bare);
  });

  it('a penalty is added to the car’s penalty and total time and changes nothing else on track', () => {
    const p = 1.25;
    const raw = wasm.run_race(raceJson(grid({ slow: p })));
    expect(wasm.run_race(raceJson(grid({ slow: p })))).toBe(raw);
    const v = call<RaceValue>(raw);
    assertSchema('race-result', v.result);
    assertSchema('replay', v.replay);
    const before = row(base.result, 'slow');
    const after = row(v.result, 'slow');
    expect(after.total_time_s - before.total_time_s).toBeCloseTo(p, 3);
    expect((after.penalty_s ?? 0) - (before.penalty_s ?? 0)).toBeCloseTo(p, 3);
    expect(after.laps_completed).toBe(before.laps_completed);
    expect(after.best_lap_s).toBe(before.best_lap_s);
    expect(after.top_speed_kph).toBe(before.top_speed_kph);
    // It never changes how any car drives: every frame of every car is the same.
    expect(v.replay!.frames).toEqual(base.replay!.frames);
    // The other cars' results are untouched apart from where they are classified.
    const unplaced = (r: RaceResult, id: string) => ({ ...row(r, id), position: 0 });
    for (const id of ['fast', 'fast2'])
      expect(unplaced(v.result, id)).toEqual(unplaced(base.result, id));
    // It is in the hashes: the classification and the events changed.
    expect(v.result.result_hash).not.toBe(base.result.result_hash);
    expect(v.result.replay_hash).not.toBe(base.result.replay_hash);
  });

  it('the replay carries one stewards penalty event for it, at time 0 on lap 1', () => {
    const p = 7.5;
    const v = call<RaceValue>(wasm.run_race(raceJson(grid({ fast2: p }))));
    const index = v.replay!.cars.findIndex((c) => c.car_id === 'fast2');
    const stewards = v.replay!.events.filter((e) => e.source === 'stewards');
    expect(stewards).toHaveLength(1);
    expect(stewards[0]).toMatchObject({ type: 'penalty', car: index, t_s: 0, lap: 1, time_s: p });
    // Every other event is the race without the penalty, except that the car's finish event
    // carries its total time (replay.schema.json), which now includes the penalty.
    const others = v.replay!.events.filter((e) => e.source !== 'stewards');
    expect(others).toHaveLength(base.replay!.events.length);
    others.forEach((e, i) => {
      const was = base.replay!.events[i]!;
      if (e.type === 'finish' && e.car === index) {
        expect({ ...e, time_s: 0 }).toEqual({ ...was, time_s: 0 });
        expect(e.time_s! - was.time_s!).toBeCloseTo(p, 9);
      } else {
        expect(e, `event ${i}`).toEqual(was);
      }
    });
    // A track-limits penalty event has no source (SIM_API.md); only the stewards' one has one.
    for (const e of v.replay!.events.filter((x) => x.type === 'penalty' && x !== stewards[0]))
      expect(e.source).toBeUndefined();
  });

  it('can change the classified order, and gaps are measured from the classified winner', () => {
    const winner = base.result.classification[0]!;
    const second = base.result.classification[1]!;
    const gap = second.gap_s!;
    expect(gap).toBeGreaterThan(0);
    // A penalty larger than the gap: the car that crosses the line first is classified behind.
    const p = Math.round((gap + 1) * 1000) / 1000;
    const v = call<RaceValue>(wasm.run_race(raceJson(grid({ [winner.car_id]: p }))));
    const order = v.result.classification.map((c) => c.car_id);
    expect(order[0]).toBe(second.car_id);
    expect(order.indexOf(winner.car_id)).toBeGreaterThan(0);
    const finishes = v.replay!.events.filter((e) => e.type === 'finish');
    expect(v.replay!.cars[finishes[0]!.car]!.car_id, 'first on the road').toBe(winner.car_id);
    const newWinner = v.result.classification[0]!;
    expect(newWinner.gap_s).toBeUndefined();
    v.result.classification.forEach((c, i) => {
      expect(c.position).toBe(i + 1);
      if (i > 0 && c.laps_completed === newWinner.laps_completed) {
        expect(
          Math.abs(c.gap_s! - (c.total_time_s - newWinner.total_time_s)),
          c.car_id,
        ).toBeLessThanOrEqual(MS);
      }
      if (i > 0)
        expect(c.total_time_s).toBeGreaterThanOrEqual(v.result.classification[i - 1]!.total_time_s);
    });
    // A penalty smaller than the gap keeps the order and shrinks the gap by the penalty.
    const small = Math.round((gap / 2) * 1000) / 1000;
    const kept = call<RaceValue>(wasm.run_race(raceJson(grid({ [winner.car_id]: small }))));
    expect(kept.result.classification.map((c) => c.car_id)).toEqual(
      base.result.classification.map((c) => c.car_id),
    );
    expect(Math.abs(kept.result.classification[1]!.gap_s! - (gap - small))).toBeLessThanOrEqual(MS);
  });

  it('accepts 600 and refuses anything outside 0 to 600 or not a number', () => {
    const max = call<RaceValue>(
      wasm.run_race(raceJson(grid({ slow: 600 }), { record_replay: false })),
    );
    expect(
      row(max.result, 'slow').total_time_s - row(base.result, 'slow').total_time_s,
    ).toBeCloseTo(600, 3);
    for (const bad of [-0.001, -1, 600.001, 1e6, '5', null, true]) {
      const err = refusal(wasm.run_race(raceJson(grid({ fast2: bad }), { record_replay: false })));
      expect(err.code, JSON.stringify(bad)).toBe('invalid_request');
      expect(err.message, JSON.stringify(bad)).toContain('penalty_s');
    }
  });
});
