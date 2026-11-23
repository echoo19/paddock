import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseReplay, parseTrackGeometry } from '../src/lib/fixtures';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'fixtures', name), 'utf8'));

describe('fixture loaders', () => {
  it('load the 8-car race replay with every car drawable', () => {
    const replay = parseReplay(fixture('race-8.replay.json'));
    expect(replay.cars).toHaveLength(8);
    expect(replay.frames).toHaveLength(8);
    for (const frames of replay.frames)
      expect(frames).toHaveLength(replay.frame_count * replay.channels.length);
    expect(replay.cars.every((c) => c.design.cosmetic?.primary_color)).toBe(true);
  });

  it('load the track geometry the replay was recorded on', () => {
    const geometry = parseTrackGeometry(fixture('track.geometry.json'));
    const replay = parseReplay(fixture('race-8.replay.json'));
    expect(replay.track).toEqual(geometry);
  });

  it('reject a damaged replay and say which field is wrong', () => {
    const damaged = fixture('time-trial.replay.json') as { dt_s: unknown };
    damaged.dt_s = 'fast';
    expect(() => parseReplay(damaged)).toThrow(/\/dt_s must be number/);
  });
});
