/**
 * Best laps compare only between runs on the same track over the same number
 * of laps: a session that tests on every track must not call a slower track's
 * lap "slower" or a shorter track's lap a personal best.
 */
import { describe, expect, it } from 'vitest';
import { comparableBest, comparableRuns, comparableTrend, isPersonalBestAt } from '../src/lib/runs';

describe('comparable runs', () => {
  it('same track and laps compare; another track or distance does not', () => {
    const a = { track_id: 'copper-quay', laps: 3 };
    expect(comparableRuns(a, { track_id: 'copper-quay', laps: 3 })).toBe(true);
    expect(comparableRuns(a, { track_id: 'long-reach', laps: 3 })).toBe(false);
    expect(comparableRuns(a, { track_id: 'copper-quay', laps: 5 })).toBe(false);
    // Laps default to 3, as in the build history.
    expect(comparableRuns({ track_id: 'x' }, { track_id: 'x', laps: 3 })).toBe(true);
    expect(comparableRuns(undefined, a)).toBe(false);
  });
});

describe('comparableTrend', () => {
  const run = (track_id: string, best: number) => ({
    track_id,
    laps: 3,
    result: { status: 'finished' as const, laps: [best], best_lap_s: best, total_s: best * 3 },
  });
  it('keeps run numbers and plots only the selected run track', () => {
    const runs = [run('a', 60), run('b', 58), run('a', 59)];
    expect(comparableTrend(runs as never, runs[2] as never)).toEqual([
      [1, 60],
      [2, null],
      [3, 59],
    ]);
  });
});

describe('timing colors are scoped to one track and distance', () => {
  const run = (track_id: string, best: number | null) => ({
    track_id,
    laps: 3,
    result:
      best === null
        ? { status: 'dnf' as const, laps: [] }
        : { status: 'finished' as const, laps: [best], best_lap_s: best, total_s: best * 3 },
  });
  it('the first lap on a circuit is not a personal best', () => {
    const runs = [run('a', 60), run('b', 58), run('a', 59), run('b', 58.5), run('a', 61)];
    expect(runs.map((_, i) => isPersonalBestAt(runs as never, i))).toEqual([
      false, // first on a
      false, // first on b, even though faster than a
      true, // beats run 1 on a
      false, // slower than run 2 on b
      false,
    ]);
  });
  it('a run without a lap is never a personal best, and does not count as one to beat', () => {
    const runs = [run('a', null), run('a', 60)];
    expect(isPersonalBestAt(runs as never, 1)).toBe(false);
  });
  it('the fastest needs two laps on the same track and distance', () => {
    const runs = [run('a', 60), run('b', 58), run('a', 59)];
    expect(comparableBest(runs as never, runs[1] as never)).toBeNull();
    expect(comparableBest(runs as never, runs[0] as never)).toBe(59);
  });
});
