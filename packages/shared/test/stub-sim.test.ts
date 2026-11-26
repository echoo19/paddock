import { describe, expect, it } from 'vitest';
import {
  CH,
  FLAG,
  frameValue,
  SimError,
  validateAs,
  type Design,
  type RaceCar,
  type SchemaName,
  type Ruleset,
  type Track,
} from '../src/index.js';
import { createStubSim, selfIntersects, STUB_SIM_VERSION } from '../src/stub-sim/index.js';
import { readJson } from './helpers.js';

const sim = createStubSim();
const ruleset = readJson('rules', 'formula-a-v1.json') as Ruleset;
const track = readJson('schemas', 'examples', 'track.example.json') as Track;
const reference = readJson('schemas', 'examples', 'design.reference.json') as Design;
const minimal = readJson('schemas', 'examples', 'design.minimal.json') as Design;

function withChanges(base: Design, change: (d: Design) => void): Design {
  const d = structuredClone(base);
  change(d);
  return d;
}

function expectValid(name: SchemaName, value: unknown): void {
  const result = validateAs(name, value);
  expect(result.ok ? [] : result.errors).toEqual([]);
}

function expectSimError(fn: () => unknown, code: SimError['code']): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(SimError);
    expect((err as SimError).code).toBe(code);
    return;
  }
  throw new Error(`expected SimError ${code}`);
}

describe('stub version', () => {
  it('can never be mistaken for a real simulator', () => {
    expect(sim.version()).toBe('0.0.0-stub');
    expect(STUB_SIM_VERSION).toBe(sim.version());
  });
});

describe('trackGeometry', () => {
  const geo = sim.trackGeometry(track);

  it('is schema-valid and evenly resampled near 2 m', () => {
    expectValid('trackGeometry', geo);
    expect(geo.ds_m).toBeGreaterThan(1.9);
    expect(geo.ds_m).toBeLessThan(2.1);
    // length_m is ds_m times the number of samples.
    expect(geo.centerline.length * geo.ds_m).toBeCloseTo(geo.length_m, 9);
    for (const key of ['left_edge', 'right_edge', 'curvature'] as const) {
      expect(geo[key].length).toBe(geo.centerline.length);
    }
  });

  it('starts at the first control point and closes the loop', () => {
    expect(geo.start.x).toBeCloseTo(track.control_points[0]?.[0] ?? NaN, 6);
    expect(geo.start.y).toBeCloseTo(track.control_points[0]?.[1] ?? NaN, 6);
    const first = geo.centerline[0] ?? [0, 0];
    const last = geo.centerline[geo.centerline.length - 1] ?? [0, 0];
    expect(Math.hypot(first[0] - last[0], first[1] - last[1])).toBeCloseTo(geo.ds_m, 1);
  });

  it('places the edges half a track width either side of the centerline', () => {
    for (let i = 0; i < geo.centerline.length; i += 37) {
      const [cx, cy] = geo.centerline[i] ?? [0, 0];
      const [lx, ly] = geo.left_edge[i] ?? [0, 0];
      const [rx, ry] = geo.right_edge[i] ?? [0, 0];
      expect(Math.hypot(lx - cx, ly - cy)).toBeCloseTo(track.width_m / 2, 2);
      expect(Math.hypot(rx - cx, ry - cy)).toBeCloseTo(track.width_m / 2, 2);
    }
  });

  it('splits the lap into three equal sectors', () => {
    expect(geo.sector_starts_m[0]).toBe(0);
    expect(geo.sector_starts_m[1]).toBeCloseTo(geo.length_m / 3, 2);
    expect(geo.sector_starts_m[2]).toBeCloseTo((2 * geo.length_m) / 3, 2);
  });

  it('numbers corners from 1 in driving order by apex', () => {
    expect(geo.corners.length).toBeGreaterThan(2);
    geo.corners.forEach((c, i) => {
      expect(c.id).toBe(i + 1);
      if (i > 0) expect(c.apex_m).toBeGreaterThan(geo.corners[i - 1]?.apex_m ?? 0);
      // Only a corner that spans the start line may have start_m > end_m.
      if (c.start_m > c.end_m) expect(c.start_m).toBeGreaterThan(c.apex_m);
    });
  });

  it('signs curvature positive for clockwise (right-hand) turns on screen', () => {
    // A square-ish loop driven right, down, left, up is clockwise with y down.
    const clockwise: Track = {
      id: 'cw',
      name: 'Clockwise',
      kind: 'mixed',
      width_m: 10,
      control_points: [
        [0, 0],
        [200, 0],
        [200, 200],
        [0, 200],
      ],
    };
    const cw = sim.trackGeometry(clockwise);
    const total = cw.curvature.reduce((s, k) => s + k * cw.ds_m, 0);
    expect(total).toBeCloseTo(2 * Math.PI, 1);
    expect(cw.corners.every((c) => c.direction === 'right')).toBe(true);
    const ccw = sim.trackGeometry({
      ...clockwise,
      control_points: [...clockwise.control_points].reverse(),
    });
    expect(ccw.curvature.reduce((s, k) => s + k * ccw.ds_m, 0)).toBeCloseTo(-2 * Math.PI, 1);
    expect(ccw.corners.every((c) => c.direction === 'left')).toBe(true);
  });

  it('rejects a track that does not parse with invalid_request', () => {
    expectSimError(() => sim.trackGeometry({ ...track, width_m: 3 }), 'invalid_request');
    expectSimError(
      () => sim.trackGeometry({ ...track, kind: 'oval' } as unknown as Track),
      'invalid_request',
    );
  });

  it('rejects a track that parses but is wrong in meaning with invalid_track', () => {
    const points = (control_points: [number, number][]): Track => ({ ...track, control_points });
    expectSimError(
      () =>
        sim.trackGeometry(
          points([
            [0, 0],
            [0, 0],
            [100, 100],
            [200, 0],
          ]),
        ),
      'invalid_track',
    );
    // A bow tie: the spline through these points crosses itself.
    expectSimError(
      () =>
        sim.trackGeometry(
          points([
            [0, 0],
            [300, 300],
            [300, 0],
            [0, 300],
          ]),
        ),
      'invalid_track',
    );
  });
});

describe('generateTrack', () => {
  it('is seeded and deterministic', () => {
    expect(JSON.stringify(sim.generateTrack(42))).toBe(JSON.stringify(sim.generateTrack(42)));
    expect(sim.generateTrack(1).control_points).not.toEqual(sim.generateTrack(2).control_points);
  });

  it('produces valid, closed, non-self-intersecting generated tracks', () => {
    for (let i = 0; i < 20; i++) {
      const seed = (i * 2654435761) >>> 0;
      const t = sim.generateTrack(seed);
      expectValid('track', t);
      expect(t.kind).toBe('generated');
      expect(t.generator?.seed).toBe(seed);
      const geo = sim.trackGeometry(t);
      expectValid('trackGeometry', geo);
      const xs = geo.centerline.map((p) => p[0]);
      const ys = geo.centerline.map((p) => p[1]);
      expect(selfIntersects(xs, ys)).toBe(false);
    }
  });

  it('can detect a crossing (the check above is not vacuous)', () => {
    // A bow tie: the first and third edges cross at (5, 5).
    const xs = [0, 10, 10, 0];
    const ys = [0, 10, 0, 10];
    expect(selfIntersects(xs, ys)).toBe(true);
  });

  it('rejects a seed outside u32', () => {
    expectSimError(() => sim.generateTrack(-1), 'invalid_request');
    expectSimError(() => sim.generateTrack(2 ** 32), 'invalid_request');
  });
});

describe('runTimeTrial', () => {
  const request = { design: reference, ruleset, track, laps: 3, seed: 11 };
  const run = sim.runTimeTrial(request);

  it('gives byte-identical output for the same request', () => {
    expect(JSON.stringify(sim.runTimeTrial(request))).toBe(JSON.stringify(run));
  });

  it('returns schema-valid telemetry and replay', () => {
    expectValid('telemetry', run.telemetry);
    expectValid('replay', run.replay);
  });

  it('completes every lap with consistent timing', () => {
    const t = run.telemetry;
    expect(t.status).toBe('finished');
    expect(t.laps_completed).toBe(3);
    expect(t.laps.map((l) => l.lap)).toEqual([1, 2, 3]);
    const sum = t.laps.reduce((s, l) => s + l.time_s, 0);
    expect(t.total_time_s).toBeCloseTo(sum, 2);
    for (const lap of t.laps) {
      expect(lap.sectors_s[0] + lap.sectors_s[1] + lap.sectors_s[2]).toBeCloseTo(lap.time_s, 2);
    }
    expect(t.best_lap_s).toBe(Math.min(...t.laps.map((l) => l.time_s)));
    // Lap 1 includes the standing start.
    expect(t.laps[0]?.min_speed_kph).toBe(0);
    expect(t.laps[0]?.time_s).toBeGreaterThan(t.best_lap_s ?? 0);
    expect(t.theoretical_lap_s).toBeLessThanOrEqual((t.best_lap_s ?? 0) + 1e-9);
    expect(t.theoretical_lap_s).toBeGreaterThan((t.best_lap_s ?? 0) * 0.97);
  });

  it('records a trace for the best lap at the geometry spacing', () => {
    const geo = sim.trackGeometry(track);
    const trace = run.telemetry.trace;
    expect(trace?.lap).toBe(
      run.telemetry.laps.find((l) => l.time_s === run.telemetry.best_lap_s)?.lap,
    );
    expect(trace?.ds_m).toBe(geo.ds_m);
    for (const key of [
      'speed_kph',
      'throttle_pct',
      'brake_pct',
      'gear',
      'lateral_g',
      'longitudinal_g',
    ] as const) {
      expect(trace?.[key].length).toBe(geo.centerline.length);
    }
    expect(run.telemetry.corners.map((c) => c.corner_id)).toEqual(geo.corners.map((c) => c.id));
  });

  it('writes 20 Hz frames with all 12 channels and real hashes', () => {
    const replay = run.replay;
    if (!replay) throw new Error('replay expected');
    expect(replay.dt_s).toBe(0.05);
    expect(replay.channels).toHaveLength(12);
    expect(replay.frames[0]).toHaveLength(replay.frame_count * 12);
    expect((replay.frame_count - 1) * replay.dt_s).toBeGreaterThanOrEqual(
      run.telemetry.total_time_s,
    );
    expect(replay.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(run.telemetry.replay_hash).toBe(replay.hash);
    const lastFrame = replay.frame_count - 1;
    expect(frameValue(replay, 0, lastFrame, 'lap')).toBe(3);
    expect(frameValue(replay, 0, lastFrame, 'flags') & FLAG.finished).toBe(FLAG.finished);
    expect(frameValue(replay, 0, 0, 'speed_cms')).toBe(0);
    // A time-trial car starts on the line in lap 1, so the lap channel reads 0.
    expect(frameValue(replay, 0, 0, 'lap')).toBe(0);
    expect(frameValue(replay, 0, 0, 's_cm')).toBe(0);
    expect(CH.flags).toBe(11);
    for (let f = 0; f < replay.frame_count; f++) {
      const h = frameValue(replay, 0, f, 'heading_mrad');
      expect(h).toBeGreaterThan(-3142);
      expect(h).toBeLessThanOrEqual(3142);
    }
  });

  it('emits time-ordered start, sector, lap, fastest_lap, and finish events', () => {
    const events = run.replay?.events ?? [];
    const times = events.map((e) => e.t_s);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(events[0]).toEqual({ t_s: 0, type: 'start', car: 0 });
    expect(events.filter((e) => e.type === 'sector')).toHaveLength(9);
    expect(events.filter((e) => e.type === 'lap')).toHaveLength(3);
    expect(events.filter((e) => e.type === 'fastest_lap').length).toBeGreaterThanOrEqual(1);
    expect(events.filter((e) => e.type === 'finish')).toEqual([
      expect.objectContaining({ lap: 3, time_s: run.telemetry.total_time_s }),
    ]);
  });

  it('numbers event laps from 1: completed lap for lap events, lap in progress for sectors', () => {
    const events = run.replay?.events ?? [];
    for (const e of events) if (e.lap !== undefined) expect(e.lap).toBeGreaterThanOrEqual(1);
    const sectors = events.filter((e) => e.type === 'sector');
    expect(sectors.map((e) => [e.lap, e.sector])).toEqual([
      [1, 1],
      [1, 2],
      [1, 3],
      [2, 1],
      [2, 2],
      [2, 3],
      [3, 1],
      [3, 2],
      [3, 3],
    ]);
    expect(events.filter((e) => e.type === 'lap').map((e) => e.lap)).toEqual([1, 2, 3]);
    // Sector 3 of lap k ends at the same instant as lap k.
    for (const lapEvent of events.filter((e) => e.type === 'lap')) {
      const s3 = sectors.find((e) => e.lap === lapEvent.lap && e.sector === 3);
      expect(s3?.t_s).toBe(lapEvent.t_s);
    }
  });

  it('computes the replay hash even when the replay is not returned', () => {
    const lean = sim.runTimeTrial({ ...request, record_replay: false });
    expect(lean.replay).toBeUndefined();
    expect(lean.telemetry).toEqual(run.telemetry);
  });

  it('changes the hash when the seed changes', () => {
    const other = sim.runTimeTrial({ ...request, seed: 12 });
    expect(other.telemetry.replay_hash).not.toBe(run.telemetry.replay_hash);
  });
});

describe('the toy physics is monotone in the design', () => {
  const lap = (d: Design) =>
    sim.runTimeTrial({ design: d, ruleset, track, laps: 2, seed: 5, record_replay: false })
      .telemetry;

  it('a higher engine tier gives a lower lap time', () => {
    // Hard tires leave room under the cap for every tier, the top one included.
    const roomy = withChanges(reference, (d) => (d.tires.compound = 'hard'));
    const withTier = (tier: number) => withChanges(roomy, (d) => (d.powertrain.engine_tier = tier));
    for (const tier of [1, 2, 3, 4, 5])
      expect(sim.validateDesign(withTier(tier), ruleset).valid).toBe(true);
    const times = [1, 2, 3, 4, 5].map((tier) => lap(withTier(tier)).best_lap_s ?? 0);
    for (let i = 1; i < times.length; i++) expect(times[i]).toBeLessThan(times[i - 1] ?? 0);
    const theory = [1, 5].map(
      (tier) => sim.theoreticalLap({ design: withTier(tier), ruleset, track }).lap_time_s,
    );
    expect(theory[1]).toBeLessThan(theory[0] ?? 0);
  });

  it('more wing means faster corners and a lower top speed', () => {
    const low = lap(
      withChanges(reference, (d) => (d.aero = { front_wing_pct: 5, rear_wing_pct: 5 })),
    );
    const high = lap(
      withChanges(reference, (d) => (d.aero = { front_wing_pct: 95, rear_wing_pct: 95 })),
    );
    const slowestCorner = (t: typeof low) => Math.min(...t.corners.map((c) => c.min_speed_kph));
    expect(slowestCorner(high)).toBeGreaterThan(slowestCorner(low));
    expect(high.top_speed_kph).toBeLessThan(low.top_speed_kph);
  });

  it('softer and wider tires corner faster', () => {
    const slowestCorner = (d: Design) => Math.min(...lap(d).corners.map((c) => c.min_speed_kph));
    const hard = slowestCorner(withChanges(reference, (d) => (d.tires.compound = 'hard')));
    const soft = slowestCorner(withChanges(reference, (d) => (d.tires.compound = 'soft')));
    const narrow = slowestCorner(withChanges(reference, (d) => (d.tires.width = 'narrow')));
    const wide = slowestCorner(withChanges(reference, (d) => (d.tires.width = 'wide')));
    expect(soft).toBeGreaterThan(hard);
    expect(wide).toBeGreaterThan(narrow);
  });
});

describe('runRace', () => {
  const cars: RaceCar[] = [
    { car_id: 'ref', name: 'Reference', design: reference, model: 'm1', harness: 'h1' },
    { car_id: 'min', name: 'Minimal', design: minimal },
    {
      car_id: 'fast',
      name: 'Fast',
      // Tier 5 on the reference car is over the cap; hard tires pay for it.
      design: withChanges(reference, (d) => {
        d.powertrain.engine_tier = 5;
        d.tires.compound = 'hard';
      }),
    },
    {
      car_id: 'grip',
      name: 'Grip',
      design: withChanges(reference, (d) => (d.tires.compound = 'soft')),
    },
  ];
  const request = { cars, ruleset, track, laps: 3, seed: 99 };
  const race = sim.runRace(request);
  const result = race.result;
  const replay = race.replay;
  if (!replay) throw new Error('replay expected');

  it('gives byte-identical output for the same request', () => {
    expect(JSON.stringify(sim.runRace(request))).toBe(JSON.stringify(race));
  });

  it('returns a schema-valid result and replay', () => {
    expectValid('raceResult', result);
    expectValid('replay', replay);
    expect(result.result_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.replay_hash).toBe(replay.hash);
    expect(result.contact).toBe(true);
    expect(result.grid).toEqual(cars.map((c) => c.car_id));
    expect(replay.cars[0]).toMatchObject({ car_id: 'ref', model: 'm1', harness: 'h1' });
  });

  it('classifies by laps then time, with gaps to the winner', () => {
    const rows = result.classification;
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3, 4]);
    expect(rows[0]?.gap_s).toBeUndefined();
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1];
      const row = rows[i];
      if (!prev || !row) continue;
      expect(row.laps_completed).toBeLessThanOrEqual(prev.laps_completed);
      if (row.laps_completed === prev.laps_completed) {
        expect(row.total_time_s).toBeGreaterThanOrEqual(prev.total_time_s);
      }
      if (row.laps_completed === rows[0]?.laps_completed) {
        expect(row.gap_s).toBeCloseTo(row.total_time_s - (rows[0]?.total_time_s ?? 0), 2);
      } else {
        expect(row.gap_s).toBeUndefined();
      }
    }
    const best = Math.min(...rows.map((r) => r.best_lap_s ?? Infinity));
    expect(result.fastest_lap?.time_s).toBe(best);
  });

  it('agrees with the final replay frame', () => {
    const last = replay.frame_count - 1;
    // Time on track: total_time_s less any penalty.
    expect((replay.frame_count - 1) * replay.dt_s).toBeGreaterThanOrEqual(
      Math.max(...result.classification.map((r) => r.total_time_s - (r.penalty_s ?? 0))),
    );
    for (const row of result.classification) {
      const car = replay.cars.findIndex((c) => c.car_id === row.car_id);
      expect(frameValue(replay, car, last, 'lap')).toBe(row.laps_completed);
      const flags = frameValue(replay, car, last, 'flags');
      expect(Boolean(flags & FLAG.finished)).toBe(row.status === 'finished');
      expect(row.grid_position).toBe(car + 1);
    }
    // Finishers are classified by laps, then by flag time plus penalties (the finish event's time_s).
    const finishOrder = replay.events
      .filter((e) => e.type === 'finish')
      .sort((a, b) => (b.lap ?? 0) - (a.lap ?? 0) || (a.time_s ?? 0) - (b.time_s ?? 0))
      .map((e) => replay.cars[e.car]?.car_id);
    expect(finishOrder).toEqual(result.classification.map((r) => r.car_id));
    for (const e of replay.events.filter((ev) => ev.type === 'finish')) {
      const row = result.classification.find((r) => r.car_id === replay.cars[e.car]?.car_id);
      expect(e.time_s).toBe(row?.total_time_s);
      expect(e.lap).toBe(row?.laps_completed);
    }
  });

  it('records overtakes as events and in the classification', () => {
    const overtakes = replay.events.filter((e) => e.type === 'overtake');
    const counted = result.classification.reduce((s, r) => s + (r.overtakes ?? 0), 0);
    expect(overtakes.length).toBe(counted);
    for (const e of overtakes) expect(e.other_car).not.toBe(e.car);
  });

  it('starts from a staggered grid behind the line, at lap -1', () => {
    const length = Math.round(replay.track.length_m * 100);
    const s0 = replay.cars.map((_, i) => frameValue(replay, i, 0, 's_cm'));
    for (let i = 0; i < s0.length; i++) {
      expect(frameValue(replay, i, 0, 'lap')).toBe(-1);
      expect(s0[i]).toBeGreaterThan(length - 5000);
      expect(s0[i]).toBeLessThan(length);
    }
    // Pole is closest to the line.
    for (let i = 1; i < s0.length; i++) expect(s0[i]).toBeLessThan(s0[i - 1] ?? 0);
  });

  it('race progress (lap * length + s_cm) never decreases for any car', () => {
    const lengthCm = replay.track.length_m * 100;
    for (let car = 0; car < replay.cars.length; car++) {
      let previous = -Infinity;
      let sawGrid = false;
      let sawLapZero = false;
      for (let f = 0; f < replay.frame_count; f++) {
        const lap = frameValue(replay, car, f, 'lap');
        const sCm = frameValue(replay, car, f, 's_cm');
        expect(lap).toBeGreaterThanOrEqual(-1);
        expect(sCm).toBeGreaterThanOrEqual(0);
        expect(sCm).toBeLessThan(lengthCm);
        const progress = lap * lengthCm + sCm;
        expect(progress).toBeGreaterThanOrEqual(previous);
        previous = progress;
        if (lap === -1) sawGrid = true;
        if (lap === 0) sawLapZero = true;
      }
      expect(sawGrid && sawLapZero).toBe(true);
    }
  });

  it('numbers every event lap from 1', () => {
    for (const e of replay.events) if (e.lap !== undefined) expect(e.lap).toBeGreaterThanOrEqual(1);
  });

  it('validates every design and the request shape', () => {
    const broken = withChanges(reference, (d) => (d.powertrain.engine_tier = 9));
    expectSimError(
      () =>
        sim.runRace({
          ...request,
          cars: [...cars.slice(0, 1), { car_id: 'x', name: 'X', design: broken }],
        }),
      'invalid_design',
    );
    expectSimError(() => sim.runRace({ ...request, cars: cars.slice(0, 1) }), 'invalid_request');
    expectSimError(
      () => sim.runRace({ ...request, cars: [cars[0] as RaceCar, cars[0] as RaceCar] }),
      'invalid_request',
    );
    expectSimError(() => sim.runRace({ ...request, laps: 0 }), 'invalid_request');
    expectSimError(() => sim.runRace({ ...request, laps: 51 }), 'invalid_request');
    expectSimError(() => sim.runRace({ ...request, seed: 1.5 }), 'invalid_request');
    // A nested ruleset that does not parse is invalid_request; one that parses but
    // contradicts itself is invalid_ruleset.
    expectSimError(
      () => sim.runRace({ ...request, ruleset: { ...ruleset, budget_cap: -1 } }),
      'invalid_request',
    );
    expectSimError(
      () =>
        sim.runRace({
          ...request,
          ruleset: { ...ruleset, limits: { ...ruleset.limits, wheelbase_m: [3.2, 2.2] } },
        }),
      'invalid_ruleset',
    );
    expectSimError(
      () => sim.runRace({ ...request, track: { ...track, kind: 'oval' } as unknown as Track }),
      'invalid_request',
    );
  });
});

describe('runTimeTrial errors', () => {
  it('returns invalid_design with the first validation error', () => {
    const overBudget = withChanges(reference, (d) => {
      d.powertrain.engine_tier = 5;
      d.powertrain.drivetrain = 'AWD';
      d.tires.compound = 'soft';
      d.tires.width = 'wide';
    });
    try {
      sim.runTimeTrial({ design: overBudget, ruleset, track, laps: 1, seed: 1 });
      throw new Error('expected SimError');
    } catch (err) {
      expect(err).toBeInstanceOf(SimError);
      expect((err as SimError).code).toBe('invalid_design');
      expect((err as SimError).message).toMatch(/over the 100 point cap/);
    }
  });

  it('rejects a missing field as invalid_request', () => {
    expectSimError(
      () =>
        sim.runTimeTrial({ design: reference, ruleset, track, seed: 1 } as unknown as Parameters<
          typeof sim.runTimeTrial
        >[0]),
      'invalid_request',
    );
  });
});

describe('runScripted', () => {
  it('is not implemented by the stub, which has no physics', () => {
    expectSimError(
      () =>
        sim.runScripted({
          design: reference,
          ruleset,
          track,
          seed: 1,
          duration_s: 5,
          inputs: [{ t_s: 0, throttle: 1, brake: 0, steer: 0 }],
        }),
      'not_implemented',
    );
  });
});
