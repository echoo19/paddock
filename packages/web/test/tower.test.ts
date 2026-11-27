import { describe, expect, it } from 'vitest';
import { CH, gapSeconds, type RaceResult, type Replay } from '@gt3/shared';
import { buildReplayIndex } from '../src/race/replay-index';
import { computeTower, fastestLapAt, gapLabel, lapCounterAt, orderAt } from '../src/race/tower';
import { fixture, raceReplay, timeTrialReplay } from './helpers';

const result = fixture('race-8.result.json') as RaceResult;

describe('timing tower order', () => {
  const index = buildReplayIndex(raceReplay());

  it('matches the official classification once every car has finished', () => {
    const rows = computeTower(index, index.duration);
    const ids = rows.map((r) => index.cars[r.car]?.carId);
    expect(ids).toEqual(result.classification.map((c) => c.car_id));
    expect(rows.every((r) => r.status === 'finished')).toBe(true);
  });

  it('shows finished gaps from the race times, within the rounding of the recorded totals', () => {
    const rows = computeTower(index, index.duration);
    rows.slice(1).forEach((row, i) => {
      expect(row.gap.kind).toBe('seconds');
      if (row.gap.kind === 'seconds')
        expect(
          Math.abs(row.gap.seconds - (result.classification[i + 1]?.gap_s ?? NaN)),
        ).toBeLessThanOrEqual(0.0011);
    });
  });

  it('shows the finished gaps exactly as the result records them when the result is known', () => {
    const withResult = buildReplayIndex(raceReplay(), result);
    const rows = computeTower(withResult, withResult.duration);
    rows.forEach((row, i) => {
      const official = result.classification[i];
      if (i === 0) {
        expect(row.gap).toEqual({ kind: 'leader' });
        return;
      }
      expect(row.gap.kind).toBe('seconds');
      if (row.gap.kind === 'seconds') expect(row.gap.seconds).toBe(official?.gap_s);
    });
  });

  it('ranks by race progress while running, ties broken by grid order', () => {
    const t = 40;
    const rows = computeTower(index, t);
    const progress = rows.map((r) => r.progressCm);
    for (let i = 1; i < progress.length; i++)
      expect(progress[i - 1]).toBeGreaterThanOrEqual(progress[i] ?? 0);
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(orderAt(index, t)).toEqual(rows.map((r) => r.car));
  });

  it('uses gapSeconds from @gt3/shared for running cars', () => {
    const t = 55.5;
    const rows = computeTower(index, t);
    const leader = rows[0]!.car;
    for (const row of rows.slice(1)) {
      const g = gapSeconds(index.replay, row.car, leader, t);
      if (g && 'seconds' in g) {
        expect(row.gap).toEqual({ kind: 'seconds', seconds: Math.max(0, g.seconds) });
      }
    }
  });

  it('gives the interval to the car one place ahead', () => {
    const t = 55.5;
    const rows = computeTower(index, t);
    for (let i = 1; i < rows.length; i++) {
      const g = gapSeconds(index.replay, rows[i]!.car, rows[i - 1]!.car, t);
      if (g && 'seconds' in g)
        expect(rows[i]!.interval).toEqual({ kind: 'seconds', seconds: Math.max(0, g.seconds) });
    }
  });

  it('has no gap on the grid before the car ahead has a recorded frame there', () => {
    const rows = computeTower(index, 0);
    expect(rows[0]!.gap).toEqual({ kind: 'leader' });
    expect(rows.slice(1).every((r) => r.gap.kind === 'none')).toBe(true);
    // Grid order at the start: pole first.
    expect(rows.map((r) => r.car)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('counts laps from the leader and flags the finish', () => {
    expect(lapCounterAt(index, 0)).toMatchObject({ lap: 1, laps: 3, finished: false });
    const winnerFinish = Math.min(...index.finish.map((f) => f?.t ?? Infinity));
    expect(lapCounterAt(index, winnerFinish - 1)).toMatchObject({
      lap: 3,
      finalLap: true,
      finished: false,
    });
    expect(lapCounterAt(index, winnerFinish + 0.01)).toMatchObject({ finished: true });
  });

  it('knows who holds the fastest lap at any time', () => {
    const events = index.fastestLaps;
    expect(events.length).toBeGreaterThan(0);
    expect(fastestLapAt(index, events[0]!.t_s - 0.01)).toBeUndefined();
    const last = events.at(-1)!;
    expect(fastestLapAt(index, last.t_s)).toMatchObject({ car: last.car, time: last.time_s });
    expect(result.fastest_lap?.time_s).toBe(last.time_s);
    const rows = computeTower(index, last.t_s + 1);
    expect(rows.filter((r) => r.hasFastestLap).map((r) => r.car)).toEqual([last.car]);
  });
});

/** A two-car replay built by hand: car 1 runs at half the speed of car 0. */
function syntheticRace(opts: { retireCar1At?: number } = {}): Replay {
  const base = raceReplay();
  const len = Math.round(base.track.length_m * 100);
  const frames = 200;
  const dt = 0.5;
  const data: number[][] = [[], []];
  for (let f = 0; f < frames; f++) {
    for (let car = 0; car < 2; car++) {
      const speed = car === 0 ? 4000 : 2000; // cm/s along the track
      const retired = car === 1 && opts.retireCar1At !== undefined && f * dt >= opts.retireCar1At;
      const tEff = retired ? opts.retireCar1At! : f * dt;
      const progress = speed * tEff;
      const lap = Math.floor(progress / len);
      const s = progress - lap * len;
      const frame = new Array<number>(12).fill(0);
      frame[CH.x_cm] = Math.round(s);
      frame[CH.y_cm] = car * 300;
      frame[CH.speed_cms] = retired ? 0 : speed;
      frame[CH.gear] = 3;
      frame[CH.lap] = lap;
      frame[CH.s_cm] = Math.round(s);
      frame[CH.flags] = retired ? 1 << 7 : 0;
      data[car]!.push(...frame);
    }
  }
  return {
    ...base,
    laps: 3,
    dt_s: dt,
    frame_count: frames,
    cars: base.cars.slice(0, 2),
    frames: data,
    events: [],
  };
}

describe('timing tower gaps by the SIM_API definition', () => {
  it('shows a lap deficit instead of seconds when a car is a lap or more behind', () => {
    const replay = syntheticRace();
    const index = buildReplayIndex(replay);
    const len = replay.track.length_m;
    // Car 0 gains a full lap after len / (40 - 20) m/s.
    const t = len / 20 + 5;
    const rows = computeTower(index, t);
    expect(rows[0]!.car).toBe(0);
    expect(rows[1]!.gap).toEqual({ kind: 'laps', laps: 1 });
    expect(gapLabel(rows[1]!.gap)).toBe('+1 Lap');
  });

  it('measures seconds as the time since the leader was where the car is now', () => {
    const index = buildReplayIndex(syntheticRace());
    const t = 20; // car 1 at 400 m; car 0 was there at t = 10
    const rows = computeTower(index, t);
    expect(rows[1]!.gap.kind).toBe('seconds');
    if (rows[1]!.gap.kind === 'seconds') expect(rows[1]!.gap.seconds).toBeCloseTo(10, 1);
    expect(gapLabel(rows[1]!.gap)).toBe('+10.000');
  });

  it('marks a retired car as out and freezes its progress', () => {
    const index = buildReplayIndex(syntheticRace({ retireCar1At: 10 }));
    const rows = computeTower(index, 30);
    const out = rows.find((r) => r.car === 1)!;
    expect(out.status).toBe('retired');
    expect(out.gap).toEqual({ kind: 'out' });
    expect(out.progressCm).toBeCloseTo(2000 * 10, -1);
    expect(gapLabel(out.gap)).toBe('DNF');
  });
});

describe('single-car replays', () => {
  it('give a one-row tower with the lap counter from that car', () => {
    const index = buildReplayIndex(timeTrialReplay());
    const rows = computeTower(index, 30);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.gap).toEqual({ kind: 'leader' });
    expect(lapCounterAt(index, 0).lap).toBe(1);
  });
});

describe('a penalty is named by its source', () => {
  it('steward, track limits, or both', async () => {
    const { penaltyLabel, sourceOf } = await import('../src/race/tower');
    const fmt = (s: number) => `+${s} s`;
    expect(sourceOf({})).toBe('track_limits');
    expect(sourceOf({ source: 'stewards' })).toBe('stewards');
    expect(penaltyLabel(2, 2, fmt)).toBe('Steward penalty +2 s');
    expect(penaltyLabel(5, 0, fmt)).toBe('Track-limits penalty +5 s');
    expect(penaltyLabel(7, 2, fmt)).toBe('Penalties +7 s: steward penalty +2 s, track limits +5 s');
  });
});
