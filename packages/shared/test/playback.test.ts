import { describe, expect, it } from 'vitest';
import {
  gapSeconds,
  interpolateCar,
  progressCm,
  REPLAY_CHANNELS,
  type Design,
  type Replay,
  type RaceCar,
  type Ruleset,
  type Track,
} from '../src/index.js';
import { createStubSim } from '../src/stub-sim/index.js';
import { readJson } from './helpers.js';

/** A tiny hand-made replay: 100 m track, 1 s frames. */
function syntheticReplay(cars: number[][][]): Replay {
  const base = readJson('schemas', 'examples', 'replay.example.json') as Replay;
  return {
    ...base,
    track: { ...base.track, length_m: 100 },
    dt_s: 1,
    frame_count: cars[0]?.length ?? 0,
    channels: [...REPLAY_CHANNELS],
    frames: cars.map((frames) => frames.flat()),
  };
}

// [x, y, heading, speed, steer, throttle, brake, gear, lap, s_cm, wear, flags]
const f = (
  lap: number,
  s: number,
  extra: Partial<Record<'x' | 'h' | 'gear' | 'flags', number>> = {},
) => [extra.x ?? s, 0, extra.h ?? 0, 1000, 0, 100, 0, extra.gear ?? 1, lap, s, 0, extra.flags ?? 0];

describe('progressCm', () => {
  it('is lap * length + s_cm, with lap -1 before the line', () => {
    const replay = syntheticReplay([[f(-1, 9500), f(0, 500), f(2, 1500)]]);
    expect(progressCm(replay, 0, 0)).toBe(-500);
    expect(progressCm(replay, 0, 1)).toBe(500);
    expect(progressCm(replay, 0, 2)).toBe(21500);
  });
});

describe('interpolateCar', () => {
  it('interpolates analog channels linearly and steps gear and flags', () => {
    const replay = syntheticReplay([
      [f(0, 1000, { gear: 2, flags: 8 }), f(0, 3000, { gear: 3, flags: 0 })],
    ]);
    const mid = interpolateCar(replay, 0, 0.25);
    expect(mid.x_cm).toBe(1500);
    expect(mid.progress_cm).toBe(1500);
    expect(mid.gear).toBe(2);
    expect(mid.flags).toBe(8);
  });

  it('interpolates progress across the line and wraps s_cm', () => {
    const replay = syntheticReplay([[f(0, 9900), f(1, 100)]]);
    const mid = interpolateCar(replay, 0, 0.5);
    expect(mid.progress_cm).toBe(10000);
    expect(mid.s_cm).toBe(0);
    expect(mid.lap).toBe(1); // derived from the interpolated progress
    expect(interpolateCar(replay, 0, 0.25).lap).toBe(0);
    expect(interpolateCar(replay, 0, 0.75).s_cm).toBe(50);
    expect(interpolateCar(replay, 0, 0.75).lap).toBe(1);
  });

  it('turns heading along the shortest arc through +-pi', () => {
    const replay = syntheticReplay([[f(0, 0, { h: 3100 }), f(0, 100, { h: -3100 })]]);
    const mid = interpolateCar(replay, 0, 0.5).heading_mrad;
    expect(Math.abs(Math.abs(mid) - Math.PI * 1000)).toBeLessThan(1);
    const quarter = interpolateCar(replay, 0, 0.25).heading_mrad;
    expect(quarter).toBeGreaterThan(3100);
  });

  it('clamps time to the replay', () => {
    const replay = syntheticReplay([[f(0, 100), f(0, 200)]]);
    expect(interpolateCar(replay, 0, -5).progress_cm).toBe(100);
    expect(interpolateCar(replay, 0, 99).progress_cm).toBe(200);
  });
});

describe('gapSeconds', () => {
  // Car 0 leads at 10 m/s from s=20 m; car 1 follows the same path 2 s behind.
  const lead = [0, 1, 2, 3, 4, 5].map((t) => {
    const p = 2000 + 1000 * t;
    return f(Math.floor(p / 10000), p % 10000);
  });
  const chase = [0, 1, 2, 3, 4, 5].map((t) => {
    const p = Math.max(0, 1000 * (t - 2) + 2000);
    return f(Math.floor(p / 10000), p % 10000);
  });
  const replay = syntheticReplay([lead, chase]);

  it('is the time since the car ahead was where the car behind is now', () => {
    const gap = gapSeconds(replay, 1, 0, 4.5);
    expect(gap).toEqual({ seconds: 2 });
  });

  it('is negative when the cars are given the other way round', () => {
    expect(gapSeconds(replay, 0, 1, 4.5)).toEqual({ seconds: -2 });
  });

  it('shows a lap deficit for a car one or more laps behind', () => {
    const far = syntheticReplay([
      [f(2, 500), f(2, 600)],
      [f(0, 400), f(0, 500)],
    ]);
    expect(gapSeconds(far, 1, 0, 0)).toEqual({ laps: 2 });
  });

  it('returns null when the car ahead started past the point', () => {
    const grid = syntheticReplay([
      [f(0, 500), f(0, 600)],
      [f(-1, 9900), f(0, 0)],
    ]);
    expect(gapSeconds(grid, 1, 0, 0)).toBeNull();
  });

  it('matches gap_s at the moment the second car takes the flag in a stub race', () => {
    const sim = createStubSim();
    const ruleset = readJson('rules', 'paddock-gt-v1.json') as Ruleset;
    const track = readJson('schemas', 'examples', 'track.example.json') as Track;
    const reference = readJson('schemas', 'examples', 'design.reference.json') as Design;
    const quicker = structuredClone(reference);
    quicker.powertrain.engine_tier = 4;
    const cars: RaceCar[] = [
      { car_id: 'ref', name: 'Ref', design: reference },
      { car_id: 'quick', name: 'Quick', design: quicker },
    ];
    const { result, replay: race } = sim.runRace({ cars, ruleset, track, laps: 2, seed: 5 });
    if (!race) throw new Error('replay expected');
    const [p1, p2] = result.classification;
    if (!p1 || !p2) throw new Error('two cars expected');
    const i1 = race.cars.findIndex((c) => c.car_id === p1.car_id);
    const i2 = race.cars.findIndex((c) => c.car_id === p2.car_id);
    const gap = gapSeconds(race, i2, i1, p2.total_time_s);
    expect(gap && 'seconds' in gap ? gap.seconds : NaN).toBeCloseTo(p2.gap_s ?? NaN, 1);
  });
});
