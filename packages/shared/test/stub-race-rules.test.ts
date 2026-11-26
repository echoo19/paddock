import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FLAG,
  frameValue,
  SimError,
  TIRE_MARKS,
  validateAs,
  type Design,
  type RaceCar,
  type Replay,
  type Ruleset,
  type Track,
} from '../src/index.js';
import { createStubSim, startLineClear } from '../src/stub-sim/index.js';
import { buildGeometry } from '../src/stub-sim/geometry.js';
import { compareClassification, type ClassificationKey } from '../src/stub-sim/run.js';
import { canonicalJson } from '../src/stub-sim/util.js';
import { fixtureCars } from '../scripts/fixture-data.js';
import { readJson } from './helpers.js';

const sim = createStubSim();
const ruleset = readJson('rules', 'paddock-gt-v1.json') as Ruleset;
const track = readJson('schemas', 'examples', 'track.example.json') as Track;
const reference = readJson('schemas', 'examples', 'design.reference.json') as Design;

function withChanges(change: (d: Design) => void): Design {
  const d = structuredClone(reference);
  change(d);
  return d;
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof SimError) return err.code;
    throw err;
  }
  throw new Error('expected a SimError');
}

/** Every flag value a car shows over the replay, OR-ed together. */
function allFlags(replay: Replay, car: number): number {
  let flags = 0;
  for (let f = 0; f < replay.frame_count; f++) flags |= frameValue(replay, car, f, 'flags');
  return flags;
}

describe('classification order', () => {
  const key = (k: Partial<ClassificationKey>): ClassificationKey => ({
    lapsCompleted: 3,
    totalTimeS: 100,
    progressM: 4000,
    gridPosition: 1,
    ...k,
  });

  it('sorts by laps desc, time asc, progress desc, grid asc', () => {
    const rows = [
      key({ gridPosition: 6, lapsCompleted: 2, totalTimeS: 90 }), // lapped, quicker clock
      key({ gridPosition: 5, totalTimeS: 101 }),
      key({ gridPosition: 4, lapsCompleted: 0, totalTimeS: 0, progressM: 300 }),
      key({ gridPosition: 3, lapsCompleted: 0, totalTimeS: 0, progressM: 300 }),
      key({ gridPosition: 2, lapsCompleted: 0, totalTimeS: 0, progressM: 800 }),
      key({ gridPosition: 1, totalTimeS: 100 }),
    ];
    expect(rows.sort(compareClassification).map((r) => r.gridPosition)).toEqual([1, 5, 6, 2, 3, 4]);
  });
});

describe('race with a lapped finisher', () => {
  // A one-gear tier-1 car cannot keep up with two tier-5 cars over 4 laps.
  const slow = withChanges((d) => {
    d.powertrain.engine_tier = 1;
    d.powertrain.gear_ratios = [2.4];
    d.powertrain.final_drive = 4.2;
  });
  // Tier 5 on the reference car is over the cap; hard tires pay for it.
  const fast = withChanges((d) => {
    d.powertrain.engine_tier = 5;
    d.tires.compound = 'hard';
  });
  const cars: RaceCar[] = [
    { car_id: 'slow', name: 'Slow', design: slow },
    { car_id: 'fast-a', name: 'Fast A', design: fast },
    { car_id: 'fast-b', name: 'Fast B', design: fast },
  ];
  const { result, replay } = sim.runRace({ cars, ruleset, track, laps: 4, seed: 21 });
  if (!replay) throw new Error('replay expected');
  const row = (id: string) => result.classification.find((r) => r.car_id === id);
  const finishOf = (id: string) =>
    replay.events.find((e) => e.type === 'finish' && replay.cars[e.car]?.car_id === id);

  it('is schema-valid', () => {
    expect(validateAs('raceResult', result).ok).toBe(true);
    expect(validateAs('replay', replay).ok).toBe(true);
  });

  it('flags the lapped car at its own next crossing after the winner, with fewer laps', () => {
    const winner = result.classification[0];
    const lapped = row('slow');
    expect(winner?.laps_completed).toBe(4);
    expect(lapped?.status).toBe('finished');
    expect(lapped?.laps_completed).toBeLessThan(4);
    const winnerT = finishOf(winner?.car_id ?? '')?.t_s ?? Infinity;
    const lappedFinish = finishOf('slow');
    expect(lappedFinish?.t_s).toBeGreaterThanOrEqual(winnerT);
    expect(lappedFinish?.lap).toBe(lapped?.laps_completed);
    // Its previous line crossing came before the winner finished.
    const lapEvents = replay.events.filter(
      (e) => e.type === 'lap' && replay.cars[e.car]?.car_id === 'slow',
    );
    expect(lapEvents.at(-1)?.t_s).toBe(lappedFinish?.t_s);
    expect(lapEvents.at(-2)?.t_s ?? 0).toBeLessThan(winnerT);
  });

  it('classifies the lapped car last, without a gap, despite its earlier clock time', () => {
    const rows = result.classification;
    expect(rows.at(-1)?.car_id).toBe('slow');
    expect(row('slow')?.gap_s).toBeUndefined();
    expect(row('slow')?.total_time_s).toBe(finishOf('slow')?.time_s);
    for (const r of rows.slice(1)) {
      if (r.laps_completed === rows[0]?.laps_completed) expect(r.gap_s).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('cosmetic flags and contact (not physics)', () => {
  const cars: RaceCar[] = fixtureCars().map((c) => ({
    car_id: c.id,
    name: c.id,
    design: c.design,
  }));
  const { result, replay } = sim.runRace({ cars, ruleset, track, laps: 3, seed: 7 });
  if (!replay) throw new Error('replay expected');

  it('marks the launch with wheelspin on the driven wheels', () => {
    const frame = 5; // 0.25 s
    replay.cars.forEach((car, i) => {
      const flags = frameValue(replay, i, frame, 'flags');
      expect(flags & FLAG.wheelspin).toBe(FLAG.wheelspin);
      const drive = car.design.powertrain.drivetrain;
      const expected =
        drive === 'FWD'
          ? FLAG.markFL | FLAG.markFR
          : drive === 'RWD'
            ? FLAG.markRL | FLAG.markRR
            : TIRE_MARKS;
      expect(flags & TIRE_MARKS).toBe(expected);
    });
  });

  it('shows sliding with outside tire marks, lockups, and slipstream somewhere', () => {
    const union = replay.cars.reduce((acc, _, i) => acc | allFlags(replay, i), 0);
    expect(union & FLAG.sliding).toBe(FLAG.sliding);
    expect(union & FLAG.lockup).toBe(FLAG.lockup);
    expect(union & FLAG.slipstream).toBe(FLAG.slipstream);
    for (let i = 0; i < replay.cars.length; i++) {
      for (let f = 0; f < replay.frame_count; f++) {
        const flags = frameValue(replay, i, f, 'flags');
        if (flags & FLAG.lockup)
          expect(flags & (FLAG.markFL | FLAG.markFR)).toBe(FLAG.markFL | FLAG.markFR);
        if (flags & FLAG.sliding && !(flags & FLAG.wheelspin) && !(flags & FLAG.lockup)) {
          const left = FLAG.markFL | FLAG.markRL;
          const right = FLAG.markFR | FLAG.markRR;
          const marks = flags & TIRE_MARKS;
          expect((marks & left) === left || (marks & right) === right).toBe(true);
        }
      }
    }
  });

  it('emits seeded contact events with full payloads and flags both cars', () => {
    const contacts = replay.events.filter((e) => e.type === 'contact');
    expect(contacts.length).toBeGreaterThan(0);
    for (const e of contacts) {
      expect(e.other_car).toBeDefined();
      expect(e.other_car).not.toBe(e.car);
      expect(typeof e.x).toBe('number');
      expect(typeof e.y).toBe('number');
      expect(e.intensity).toBeGreaterThan(0);
      const frame = Math.round(e.t_s / replay.dt_s);
      expect(frameValue(replay, e.car, frame, 'flags') & FLAG.contact).toBe(FLAG.contact);
      expect(frameValue(replay, e.other_car ?? -1, frame, 'flags') & FLAG.contact).toBe(
        FLAG.contact,
      );
    }
    // The result reports them as incidents, counted on both cars (other incidents on one).
    expect(result.incidents.filter((i) => i.type === 'contact')).toHaveLength(contacts.length);
    const counted = result.classification.reduce((s, r) => s + r.incident_count, 0);
    const expected = result.incidents.reduce((s, i) => s + (i.other_car_id ? 2 : 1), 0);
    expect(counted).toBe(expected);
    for (const i of result.incidents.filter((x) => x.type === 'contact')) {
      expect(i.other_car_id).toBeDefined();
    }
  });

  it('does not change motion: the race with contact off has the same frames apart from flags', () => {
    const ghost = sim.runRace({ cars, ruleset, track, laps: 3, seed: 7, contact: false }).replay;
    if (!ghost) throw new Error('replay expected');
    expect(ghost.events.some((e) => e.type === 'contact')).toBe(false);
    for (let i = 0; i < replay.cars.length; i++) {
      for (let f = 0; f < replay.frame_count; f += 37) {
        expect(frameValue(ghost, i, f, 's_cm')).toBe(frameValue(replay, i, f, 's_cm'));
        expect(frameValue(ghost, i, f, 'lap')).toBe(frameValue(replay, i, f, 'lap'));
      }
    }
    expect(ghost.frame_count).toBe(replay.frame_count);
  });

  it('never sets slipstream or contact in a time trial', () => {
    const tt = sim.runTimeTrial({ design: reference, ruleset, track, laps: 2, seed: 3 }).replay;
    if (!tt) throw new Error('replay expected');
    expect(allFlags(tt, 0) & (FLAG.slipstream | FLAG.contact)).toBe(0);
    expect(tt.events.some((e) => e.type === 'contact')).toBe(false);
  });
});

describe('overtakes and track-limits penalties', () => {
  const cars: RaceCar[] = fixtureCars().map((c) => ({
    car_id: c.id,
    name: c.id,
    design: c.design,
  }));
  const runs = [7, 8, 9, 10].map((seed) => sim.runRace({ cars, ruleset, track, laps: 3, seed }));
  const lengthCm = (runs[0]?.replay?.track.length_m ?? 0) * 100;
  const progress = (replay: Replay, car: number, frame: number): number =>
    frameValue(replay, car, frame, 'lap') * lengthCm + frameValue(replay, car, frame, 's_cm');

  it('records an overtake only once the new order has held for 2 s, stamped when it changed', () => {
    let checked = 0;
    for (const { replay } of runs) {
      if (!replay) throw new Error('replay expected');
      for (const e of replay.events.filter((x) => x.type === 'overtake')) {
        const other = e.other_car as number;
        const at = Math.round(e.t_s / replay.dt_s);
        // Ahead from the stamped frame through the 2 s hold (frames round to 1 cm, so
        // level counts), behind just before it.
        const end = at + Math.round(2 / replay.dt_s);
        for (let f = at; f <= end; f++) {
          expect(progress(replay, e.car, f)).toBeGreaterThanOrEqual(progress(replay, other, f));
        }
        expect(progress(replay, e.car, end)).toBeGreaterThan(progress(replay, other, end));
        expect(progress(replay, e.car, at - 1)).toBeLessThanOrEqual(
          progress(replay, other, at - 1),
        );
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('scores seeded excursions as SIM_API.md says', () => {
    let penalties = 0;
    for (const { result, replay } of runs) {
      if (!replay) throw new Error('replay expected');
      expect(validateAs('raceResult', result).ok).toBe(true);
      expect(validateAs('replay', replay).ok).toBe(true);
      for (const row of result.classification) {
        const car = replay.cars.findIndex((c) => c.car_id === row.car_id);
        const events = replay.events.filter((e) => e.car === car);
        const pens = events.filter((e) => e.type === 'penalty');
        const charged = pens.reduce((sum, e) => sum + (e.time_s ?? 0), 0);
        expect(row.penalty_s ?? 0).toBe(charged);
        penalties += pens.length;
        const breaches = result.incidents.filter(
          (i) => i.type === 'track_limits' && i.car_id === row.car_id,
        );
        // One incident per excursion, each followed by its penalty for the same lap.
        expect(breaches.map((i) => i.lap)).toEqual(pens.map((e) => e.lap));
        breaches.forEach((b, k) => expect(b.t_s).toBeLessThanOrEqual(pens[k]?.t_s ?? 0));
        const finish = events.find((e) => e.type === 'finish');
        if (finish) {
          // The flag is on-track time; the finish event and total time include penalties.
          expect(finish.time_s).toBe(row.total_time_s);
          expect(row.total_time_s).toBeCloseTo(finish.t_s + charged, 3);
        }
        // A lap with an excursion is never the best lap nor a fastest lap.
        const laps = events.filter((e) => e.type === 'lap');
        const clean = laps.filter((l) => !pens.some((p) => p.lap === l.lap));
        const bestClean = Math.min(...clean.map((l) => l.time_s ?? Infinity));
        if (clean.length > 0) expect(row.best_lap_s).toBe(bestClean);
        else expect(row.best_lap_s).toBeUndefined();
        for (const f of events.filter((e) => e.type === 'fastest_lap')) {
          expect(pens.some((p) => p.lap === f.lap)).toBe(false);
        }
      }
    }
    expect(penalties).toBeGreaterThan(0);
  });
});

describe('body rectangle', () => {
  it('race replays carry each car body from the CG, time trials none', () => {
    const replay = sim.runRace({
      cars: [
        { car_id: 'a', name: 'A', design: reference },
        { car_id: 'b', name: 'B', design: withChanges((d) => (d.tires.width = 'wide')) },
      ],
      ruleset,
      track,
      laps: 1,
      seed: 1,
    }).replay;
    if (!replay) throw new Error('replay expected');
    for (const car of replay.cars) {
      const ch = car.design.chassis;
      const wd = ch.weight_dist_front_pct / 100;
      const tire = ruleset.components.tire_widths[car.design.tires.width].width_m;
      expect(car.body?.front_m).toBeCloseTo(ch.wheelbase_m * (1 - wd) + 0.9, 3);
      expect(car.body?.rear_m).toBeCloseTo(ch.wheelbase_m * wd + 0.6, 3);
      expect(car.body?.width_m).toBeCloseTo(ch.track_width_m + tire, 3);
    }
    expect(replay.cars[1]?.body?.width_m).toBeGreaterThan(replay.cars[0]?.body?.width_m ?? 0);
    const tt = sim.runTimeTrial({ design: reference, ruleset, track, laps: 1, seed: 1 }).replay;
    expect(tt?.cars[0]?.body).toBeUndefined();
  });
});

describe('hash layout from SIM_API.md', () => {
  it('replay_hash covers the header, normalized request, LE frame ints, and events', () => {
    const request = { design: reference, ruleset, track, laps: 1, seed: 4 };
    const { telemetry, replay } = sim.runTimeTrial({ ...request, record_replay: true });
    if (!replay) throw new Error('replay expected');
    const normalized = { ...request, car_id: 'car', name: reference.cosmetic?.name ?? 'Car' };
    const ints = replay.frames.flat();
    const bytes = Buffer.alloc(ints.length * 4);
    ints.forEach((v, i) => bytes.writeInt32LE(v, i * 4));
    const expected = createHash('sha256')
      .update(`paddock-replay-1\n${replay.sim_version}\n${canonicalJson(normalized)}\n`)
      .update(bytes)
      .update(JSON.stringify(replay.events))
      .digest('hex');
    expect(replay.hash).toBe(expected);
    expect(telemetry.replay_hash).toBe(expected);
  });

  it('result_hash covers the header, normalized request, classification, and fastest lap', () => {
    const cars: RaceCar[] = [
      { car_id: 'a', name: 'A', design: reference },
      { car_id: 'b', name: 'B', design: withChanges((d) => (d.powertrain.engine_tier = 4)) },
    ];
    const { result } = sim.runRace({
      cars,
      ruleset,
      track,
      laps: 1,
      seed: 9,
      record_replay: false,
    });
    const normalized = { cars, ruleset, track, laps: 1, seed: 9, contact: true };
    const expected = createHash('sha256')
      .update(`paddock-result-1\n${result.sim_version}\n${canonicalJson(normalized)}\n`)
      .update(JSON.stringify(result.classification))
      .update(JSON.stringify(result.fastest_lap ?? null))
      .digest('hex');
    expect(result.result_hash).toBe(expected);
  });
});

describe('ruleset sanity checks cover the gearbox and tire load', () => {
  const race = (rules: Ruleset) => () => sim.validateDesign(reference, rules);

  it('rejects an absurd shift time or nominal load as invalid_ruleset', () => {
    const slowShift = structuredClone(ruleset);
    slowShift.components.gearbox.shift_time_s = 3;
    expect(codeOf(race(slowShift))).toBe('invalid_ruleset');
    const tinyLoad = structuredClone(ruleset);
    tinyLoad.components.tire_widths.standard.nominal_load_n = 50;
    expect(codeOf(race(tinyLoad))).toBe('invalid_ruleset');
  });

  it('rejects a ruleset missing the gearbox as invalid_request', () => {
    const missing = structuredClone(ruleset) as unknown as { components: Record<string, unknown> };
    delete missing.components.gearbox;
    expect(codeOf(race(missing as unknown as Ruleset))).toBe('invalid_request');
  });
});

describe('generateTrack start line', () => {
  it('puts the start line on a straight at least 30 m from every corner', () => {
    for (let i = 0; i < 20; i++) {
      const generated = sim.generateTrack((i * 977 + 13) >>> 0);
      const geo = buildGeometry(generated);
      expect(startLineClear(geo)).toBe(true);
      const geometry = sim.trackGeometry(generated);
      for (const c of geometry.corners) {
        expect(c.start_m).toBeGreaterThanOrEqual(30);
        expect(c.end_m).toBeLessThanOrEqual(geometry.length_m - 30);
        expect(c.start_m).toBeLessThanOrEqual(c.end_m);
      }
      expect(generated.control_points[0]).toEqual([0, 0]);
    }
  });
});
