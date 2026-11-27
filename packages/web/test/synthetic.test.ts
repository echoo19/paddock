import { describe, expect, it } from 'vitest';
import { validateAs } from '@paddock/shared';
import { stressRace } from '../scripts/synthetic-replay';
import { fixtureDesigns, fixtureTrack, makeRace } from './helpers';

describe('synthetic replays used by the awkward-data and stress tests', () => {
  it('are schema-valid replays and results', () => {
    const { replay, result } = makeRace(
      [{ speed: 40 }, { speed: 30, gridBehind: 20 }, { speed: 35, retireAtProgress: 900 }],
      2,
    );
    const r1 = validateAs('replay', replay);
    expect(r1.ok ? [] : r1.errors).toEqual([]);
    const r2 = validateAs('raceResult', result);
    expect(r2.ok ? [] : r2.errors).toEqual([]);
    expect(result.classification.map((c) => c.status)).toEqual(['finished', 'finished', 'dnf']);
  });

  it('build the 8-car 10-lap stress case with heavy marking', () => {
    const { replay } = stressRace(fixtureTrack(), fixtureDesigns());
    expect(replay.cars).toHaveLength(8);
    expect(replay.laps).toBe(10);
    let marked = 0;
    for (const f of replay.frames)
      for (let i = 11; i < f.length; i += 12) if ((f[i] ?? 0) & 0xf00) marked++;
    expect(marked).toBeGreaterThan(replay.frame_count * 8 * 0.6);
  });
});
