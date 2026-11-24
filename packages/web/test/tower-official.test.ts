import { describe, expect, it } from 'vitest';
import { buildReplayIndex } from '../src/race/replay-index';
import { computeTower, resultGapText, towerGapText } from '../src/race/tower';
import { fixtureTrack, makeRace } from './helpers';

/**
 * Mixed finishers and DNFs:
 * car 0 wins; car 1 finishes on the lead lap; car 2 is lapped;
 * cars 3 and 4 both retire with one lap done: car 3 crossed the line first,
 * car 4 crossed later but rolled farther before stopping;
 * car 5 starts far behind the line and is flagged at its first crossing with 0 laps.
 */
function mixedRace() {
  const L = fixtureTrack().length_m;
  return makeRace(
    [
      { speed: 40 },
      { speed: 37 },
      { speed: 18 },
      { speed: 38, retireAtProgress: L * 1.25 },
      { speed: 30, retireAtProgress: L * 1.9 },
      { speed: 5, gridBehind: 600 },
    ],
    3,
  );
}

describe('the tower against the official classification', () => {
  const { replay, result } = mixedRace();
  const index = buildReplayIndex(replay, result);
  const L = replay.track.length_m;

  it('builds the case it claims to', () => {
    const byId = new Map(result.classification.map((r) => [r.car_id, r]));
    expect(byId.get('car_3')).toMatchObject({ status: 'dnf', laps_completed: 1 });
    expect(byId.get('car_4')).toMatchObject({ status: 'dnf', laps_completed: 1 });
    expect(byId.get('car_5')).toMatchObject({ status: 'finished', laps_completed: 0 });
    expect(byId.get('car_2')!.laps_completed).toBeLessThan(3);
    // Car 3 crossed first, so it is classified ahead although car 4 rolled farther.
    expect(byId.get('car_3')!.position).toBeLessThan(byId.get('car_4')!.position);
    expect(replay.events.some((e) => e.type === 'finish' && e.car === 5)).toBe(false);
  });

  it('matches the results panel row for row at the last frame', () => {
    const rows = computeTower(index, index.duration);
    expect(rows.map((r) => index.cars[r.car]?.carId)).toEqual(
      result.classification.map((c) => c.car_id),
    );
    const winnerLaps = result.classification[0]!.laps_completed;
    rows.forEach((row, i) => {
      const official = result.classification[i]!;
      expect(towerGapText(row, false, index.winnerLaps)).toBe(resultGapText(official, winnerLaps));
      expect(row.status).toBe(official.status === 'dnf' ? 'retired' : 'finished');
    });
  });

  it('orders retirees on the same lap by the official result as soon as they stop', () => {
    // Both have retired (car 4 stops at 1.9 laps at 30 m/s), the race is still on.
    const t = (L * 1.9) / 30 + 1;
    expect(t).toBeLessThan(index.duration);
    const order = computeTower(index, t).map((r) => r.car);
    expect(order.indexOf(3)).toBeLessThan(order.indexOf(4));
    const four = computeTower(index, t).find((r) => r.car === 4)!;
    expect(four.status).toBe('retired');
    expect(towerGapText(four, false, index.winnerLaps)).toBe('DNF');
  });

  it('settles a zero-lap car flagged at its first crossing, with no finish event', () => {
    const stop = index.settledAt[5]!;
    expect(stop).toBeGreaterThan(0);
    expect(computeTower(index, stop - 1).find((r) => r.car === 5)!.status).toBe('running');
    const after = computeTower(index, stop + 0.5).find((r) => r.car === 5)!;
    expect(after.status).toBe('finished');
    expect(after.official?.laps_completed).toBe(0);
  });

  it('without the result, still ranks stopped cars by laps, then by when they stopped', () => {
    const plain = buildReplayIndex(replay);
    const t = (L * 1.9) / 30 + 1;
    const order = computeTower(plain, t).map((r) => r.car);
    expect(order.indexOf(3)).toBeLessThan(order.indexOf(4));
  });
});
