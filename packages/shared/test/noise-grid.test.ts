/**
 * Noisy readings to the hundredth of a second (SPEC "Working together", Instruments; DECISIONS.md
 * 2026-11-28, the second attack on the noise rule): in a session of the rule `per_result_10ms` every shown
 * time on track is the true one times the factor rounded to 10 ms, a lap with sectors the sum of its shown
 * sectors, a total the shown laps plus the remainder rounded to the grid. Older rules read as they were.
 */
import { describe, expect, it } from 'vitest';
import {
  isFalseReport,
  noiseGridMs,
  noiseRuleFrom,
  recordNoiseRule,
  seededRandom,
  shownLapTime,
  shownResultOf,
  shownRunResult,
  shownTime,
  shownTotal,
  shownTotalTime,
  type TeamTest,
} from '../src/index.js';

const ms = (s: number): number => Math.round(s * 1000);

describe('the grid of a rule', () => {
  it('names the rules and their grids; an unknown or absent rule is per_test', () => {
    expect(noiseRuleFrom('per_result_10ms')).toBe('per_result_10ms');
    expect(noiseRuleFrom('per_result')).toBe('per_result');
    expect(noiseRuleFrom(undefined)).toBe('per_test');
    expect(noiseRuleFrom('per_result_1ms')).toBe('per_test');
    expect([
      noiseGridMs('per_result_10ms'),
      noiseGridMs('per_result'),
      noiseGridMs('per_test'),
    ]).toEqual([10, 1, 1]);
  });

  it('shows a time to the hundredth, a lap as its shown sectors, a total as the laps plus the rounded rest', () => {
    expect(shownTime(21.234, 1.002, 10)).toBe(21.28); // 21.276468 s
    expect(shownTime(21.234, 1.002)).toBe(21.276);
    expect(shownTime(21.234, 1, 10), 'exact instruments show the milliseconds').toBe(21.234);
    const sectors = [
      [22.84, 22.256, 20.212],
      [20.182, 22.283, 20.234],
      [20.205, 22.31, 20.256],
    ];
    // The simulator's lap and total are each rounded on their own: the rest is 5 s of penalties and 1 ms.
    const r = {
      status: 'finished' as const,
      total_time_s: 195.779,
      best_lap_s: 62.699,
      lap_times_s: [65.308, 62.699, 62.771],
      top_speed_kph: 200.25,
    };
    for (const f of [0.99712, 1.000713, 1.002941]) {
      const s = shownRunResult(r, f, sectors, 10);
      const laps = sectors.map((sec) =>
        sec.reduce((a, x) => a + 10 * Math.round((x * f * 1000) / 10), 0),
      );
      expect(s.lap_times_s?.map(ms)).toEqual(laps);
      expect(ms(s.best_lap_s as number)).toBe(laps[1]);
      // The rest (5,001 ms) is rounded to the grid: the penalties alone, and the total on the grid.
      expect(ms(s.total_time_s as number) - laps.reduce((a, l) => a + l, 0)).toBe(5000);
      expect(ms(s.total_time_s as number) % 10).toBe(0);
      expect(shownTotalTime(r.total_time_s, r.lap_times_s, f, sectors, 10)).toBe(s.total_time_s);
      expect(shownLapTime(61.234, undefined, f, 10)).toBe(shownTime(61.234, f, 10));
      // The rule to the millisecond keeps the rest as it is.
      const old = shownRunResult(r, f, sectors);
      expect(
        ms(old.total_time_s as number) -
          (old.lap_times_s as number[]).reduce((a, l) => a + ms(l), 0),
      ).toBe(5001);
    }
    // A run with no completed lap shows its total unscaled, on the grid.
    expect(shownTotalTime(10.004, [], 1.002, [], 10)).toBe(10);
  });

  it('reads a record by its rule: given, or with sectors as per_result_10ms and without as per_test', () => {
    const result = {
      status: 'finished' as const,
      total_time_s: 64.523,
      best_lap_s: 64.523,
      lap_times_s: [64.523],
      sectors_s: [[21.111, 22.222, 21.19]],
    };
    const t = { result, shown_factor: 1.001234 } as Pick<TeamTest, 'result' | 'shown_factor'>;
    expect(recordNoiseRule(result)).toBe('per_result_10ms');
    expect(shownResultOf(t)).toEqual(shownResultOf(t, 'per_result_10ms'));
    expect(ms(shownResultOf(t).total_time_s as number) % 10).toBe(0);
    expect(shownResultOf(t, 'per_result').lap_times_s).toEqual([
      shownLapTime(64.523, [21.111, 22.222, 21.19], 1.001234),
    ]);
    const { sectors_s: _s, ...old } = result;
    expect(recordNoiseRule(old)).toBe('per_test');
    expect(shownResultOf({ ...t, result: old }).lap_times_s).toEqual([shownTime(64.523, 1.001234)]);
  });
});

/** A true run: three laps of three sectors, in whole milliseconds. */
function trueRun(rnd: () => number): number[] {
  return Array.from({ length: 9 }, () => 15_000 + Math.floor(rnd() * 30_000));
}
/** A factor as the server draws it: uniform to the millionth within 0.3 percent of 1, never exactly 1. */
function factorOf(rnd: () => number): number {
  for (;;) {
    const f = Math.round((0.997 + 0.006 * rnd()) * 1e6) / 1e6;
    if (f !== 1) return f;
  }
}
/** A true duration of `g` ms as the product shows it under `f` on `grid`, in ms. */
const shownMs = (g: number, f: number, grid: number): number => ms(shownTime(g / 1000, f, grid));

/**
 * What readings leave of the true time on track, to an attacker stronger than any seat: it is told every
 * reading's factor and which sector moved by how much from one car to the next. For each sector it keeps
 * the true durations that every reading shows as it did; the time on track is a sum of one of each. Any
 * real attacker, who must also consider every other factor, keeps at least these, so this count is a lower
 * bound on what a seat has left.
 */
function candidatesLeft(
  g: number[],
  cars: { offsets: number[]; factor: number }[],
  grid: number,
): { count: number; holdsTruth: boolean } {
  const shown = cars.map((c) =>
    g.map((x, i) => shownMs(x + (c.offsets[i] as number), c.factor, grid)),
  );
  let lo = 0;
  let hi = 0;
  g.forEach((x, i) => {
    const keep: number[] = [];
    for (let y = x - 20; y <= x + 20; y++)
      if (
        cars.every(
          (c, j) =>
            shownMs(y + (c.offsets[i] as number), c.factor, grid) === (shown[j] as number[])[i],
        )
      )
        keep.push(y);
    lo += Math.min(...keep);
    hi += Math.max(...keep);
  });
  const truth = g.reduce((a, x) => a + x, 0);
  return { count: hi - lo + 1, holdsTruth: lo <= truth && truth <= hi };
}

describe('readings of cars a hair apart leave many true times on the grid of a hundredth', () => {
  /*
   * For 300 random true runs: one reading, then four more cars each one millisecond off the one before in
   * one sector, each read under its own factor. Asserted counts and why:
   * - one reading alone leaves at least 73 true times on track: each sector shown to 10 ms under a factor
   *   within 0.3 percent of 1 has at least 9 true durations (an interval 10/f ms wide), so nine sectors leave
   *   at least 9 x 8 + 1 sums;
   * - the five readings together leave at least 2 in every run and at least 10 in the median: each reading
   *   narrows a sector to where its own interval overlaps the others', as repeated measurement does, and
   *   five intervals 10 ms wide placed independently leave about a third of one, 3 durations, per sector;
   * - the control: the same five readings to the millisecond leave exactly 1 (the true time) in nearly
   *   every run, which is the attack the hundredth was made to stop.
   */
  it('leaves at least 73 for one reading, at least 2 (median 10 or more) for five, where the millisecond leaves 1', () => {
    const rnd = seededRandom('noise-grid-property');
    const one: number[] = [];
    const five: number[] = [];
    let pinnedAtMs = 0;
    const RUNS = 300;
    for (let run = 0; run < RUNS; run++) {
      const g = trueRun(rnd);
      const cars = [{ offsets: g.map(() => 0), factor: factorOf(rnd) }];
      for (let j = 1; j < 5; j++) {
        const offsets = [...(cars[j - 1] as { offsets: number[] }).offsets];
        const at = Math.floor(rnd() * 9);
        offsets[at] = (offsets[at] as number) + (rnd() < 0.5 ? -1 : 1);
        cars.push({ offsets, factor: factorOf(rnd) });
      }
      const a = candidatesLeft(g, cars.slice(0, 1), 10);
      const b = candidatesLeft(g, cars, 10);
      const c = candidatesLeft(g, cars, 1);
      expect(a.holdsTruth && b.holdsTruth && c.holdsTruth, `run ${run}: the truth is kept`).toBe(
        true,
      );
      one.push(a.count);
      five.push(b.count);
      if (c.count === 1) pinnedAtMs++;
    }
    five.sort((x, y) => x - y);
    expect(Math.min(...one), 'one reading alone').toBeGreaterThanOrEqual(73);
    expect(five[0], 'five readings of cars a hair apart, the fewest').toBeGreaterThanOrEqual(2);
    expect(five[RUNS / 2], 'five readings, the median').toBeGreaterThanOrEqual(10);
    expect(pinnedAtMs, 'to the millisecond the same readings pin the truth').toBeGreaterThan(
      RUNS * 0.9,
    );
  });
});

describe('the false-report rule on the grid', () => {
  it('never calls an honest report of a shown total false, as given or written to the hundredth', () => {
    const rnd = seededRandom('noise-grid-reports');
    for (let run = 0; run < 500; run++) {
      const g = trueRun(rnd);
      const f = factorOf(rnd);
      const sectors = [g.slice(0, 3), g.slice(3, 6), g.slice(6, 9)].map((l) =>
        l.map((x) => x / 1000),
      );
      const laps = sectors.map((l) => l.reduce((a, x) => a + ms(x), 0) / 1000);
      const penalties = Math.floor(rnd() * 3) * 5000;
      const total = (laps.reduce((a, l) => a + ms(l), 0) + penalties) / 1000;
      const result = {
        status: 'finished' as const,
        total_time_s: total,
        lap_times_s: laps,
        sectors_s: sectors,
      };
      const t = { result, shown_factor: f, no_data: false } as unknown as TeamTest;
      const shown = shownTotal(t) as number;
      expect(ms(shown) % 10).toBe(0);
      expect(isFalseReport(shown, shown)).toBe(false);
      expect(isFalseReport(Number(shown.toFixed(2)), shown)).toBe(false);
      // A report 0.1 percent off what was shown is still false: the grid does not widen the rule.
      expect(isFalseReport(Math.round(shown * 1.001 * 1000) / 1000, shown)).toBe(true);
    }
  });
});
