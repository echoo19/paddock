/**
 * Best laps compare only between runs on the same track over the same number
 * of laps: a session that tests on every track must not call a slower track's
 * lap "slower" or a shorter track's lap a personal best.
 */
import { describe, expect, it } from 'vitest';
import { comparableRuns } from '../src/lib/runs';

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
