/**
 * The cars of both bundles in their entries' tones (DESIGN.md section 19.9), and the first screen's
 * gap to the winner, read from the race's own finishes.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { narrowLabIndex, rowKey } from '../src/driverlab/data';
import { labCarColor, labTones, namedTracks, trackName, trackSeed } from '../src/driverlab/text';
import { entryOf } from '../src/showcase/entry';
import { ENTRY_HEX } from '../src/lib/theme';
import { hexToRgb, rgbToOklch } from '../src/pixel/color';
import {
  REFERENCE_LIVERY,
  stepHex,
  tintReplay,
  tintSteps,
  toneHex,
  toneLiveries,
} from '../src/showcase/livery';
import { raceGaps, raceTones } from '../src/showcase/FirstScreen';
import { buildReplayIndex } from '../src/race/replay-index';
import { raceReplay } from './helpers';

const L = (hex: string) => rgbToOklch(hexToRgb(hex)).l;

describe('entry tones on the cars', () => {
  it('paints a car its entry tone and leaves an unknown model alone', () => {
    const m = toneLiveries([
      { key: 'a', tone: 2 },
      { key: 'b', tone: null },
      { key: 'c', tone: 4 },
    ]);
    expect(m.get('a')).toBe(ENTRY_HEX[1]);
    expect(m.get('c')).toBe(ENTRY_HEX[3]);
    expect(m.has('b')).toBe(false);
    expect(toneHex(null)).toBeNull();
    expect(toneHex(7)).toBeNull();
  });

  it('keeps two cars of one entry apart by a lightness step, in board order', () => {
    const m = toneLiveries([
      { key: 'first', tone: 3 },
      { key: 'second', tone: 3 },
      { key: 'third', tone: 3 },
    ]);
    const [a, b, c] = ['first', 'second', 'third'].map((k) => m.get(k)!);
    expect(a).toBe(ENTRY_HEX[2]);
    expect(new Set([a, b, c]).size).toBe(3);
    expect(L(b!) - L(a!)).toBeGreaterThan(0.08);
    expect(L(a!) - L(c!)).toBeGreaterThan(0.08);
  });

  it('keeps a stepped tone off black and white', () => {
    for (const hex of ENTRY_HEX)
      for (const dl of [-0.6, 0.6]) {
        const l = L(stepHex(hex, dl));
        expect(l).toBeGreaterThan(0.4);
        expect(l).toBeLessThan(0.92);
      }
  });

  it('paints the replay and the build steps, and nothing else of them', () => {
    const r = raceReplay();
    const id = r.cars[0]!.car_id;
    const out = tintReplay(r, new Map([[id, '#123456']]));
    expect(out.cars[0]!.design.cosmetic?.primary_color).toBe('#123456');
    expect(out.cars[0]!.design.chassis).toEqual(r.cars[0]!.design.chassis);
    expect(out.cars[1]!.design).toBe(r.cars[1]!.design);
    expect(out.frames).toBe(r.frames);
    // The stage's tower reads the same colour.
    expect(buildReplayIndex(out).cars[0]!.primary).toBe('#123456');
    const steps = tintSteps(
      r.cars.map((c) => ({ design: c.design, role: null })),
      '#abcdef',
    );
    expect(steps.every((s) => s.design.cosmetic?.primary_color === '#abcdef')).toBe(true);
    expect(tintSteps(steps, null)).toEqual(steps);
  });

  it('gives the racing teams their tones by car id', () => {
    const rows = [
      { car_id: 'x', model: 'claude-opus-5-5' },
      { car_id: null, model: 'claude-opus-5-5' },
      { car_id: 'y', model: 'claude-opus-5-5' },
    ] as unknown as Parameters<typeof raceTones>[0];
    const m = raceTones(rows);
    expect([...m.keys()]).toEqual(['x', 'y']);
    expect(m.get('x')).toBe(ENTRY_HEX[1]);
    expect(m.get('y')).not.toBe(ENTRY_HEX[1]);
  });
});

describe('the gap to the winner', () => {
  it('reads each car against the winner at the flag', () => {
    const r = raceReplay();
    const ix = buildReplayIndex(r);
    const gaps = raceGaps(r);
    const winners = [...gaps.values()].filter((g) => g.kind === 'winner');
    expect(winners).toHaveLength(1);
    const finished = ix.cars.filter((c) => ix.finish[c.index]);
    const lead = Math.min(...finished.map((c) => ix.finish[c.index]!.totalTime));
    for (const c of finished) {
      const g = gaps.get(c.carId)!;
      const f = ix.finish[c.index]!;
      if (g.kind === 'gap') expect(g.s).toBeCloseTo(f.totalTime - lead, 9);
      if (g.kind === 'winner') expect(g.total).toBe(lead);
    }
    for (const c of ix.cars.filter((x) => !ix.finish[x.index]))
      expect(gaps.get(c.carId)!.kind).toBe('out');
  });
});

describe('the lab: tones and track names', () => {
  const dir = join(import.meta.dirname, '..', 'fixtures', 'lab-1', 'data');
  let raw: unknown;
  runInNewContext(readFileSync(join(dir, 'lab-index.js'), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (raw = v) },
  });
  const index = narrowLabIndex(raw);

  it('names the scoring tracks Track 1 to n in the set order, public tracks by name', () => {
    expect(index.scoring_set.tracks.length).toBeGreaterThan(0);
    index.scoring_set.tracks.forEach((t, i) => {
      expect(trackName(index, t.track_id)).toBe(`Track ${i + 1}`);
      expect(trackSeed(index, t.track_id)).toBe(t.name);
    });
    for (const t of index.scoring_set.public_tracks) {
      expect(trackName(index, t.track_id)).toBe(t.name);
      expect(trackSeed(index, t.track_id)).toBeNull();
    }
    const named = namedTracks(index, [
      { track_id: index.scoring_set.tracks[0]!.track_id, name: 'raw' },
    ]);
    expect(named[0]!.name).toBe('Track 1');
  });

  it('paints each entry network its tone and the reference network a neutral grey', () => {
    const tones = labTones(index);
    for (const r of index.leaderboard) {
      const c = labCarColor(index, r);
      if (r.kind === 'reference') expect(c).toBe(REFERENCE_LIVERY);
      else if (entryOf(r.model ?? '', r.harness).tone === null) expect(c).toBeNull();
      else expect(c).toBe(tones.get(rowKey(r)));
    }
    const first = index.leaderboard.find(
      (r) => r.kind === 'entry' && entryOf(r.model ?? '', r.harness).tone !== null,
    )!;
    expect(labCarColor(index, first)).toBe(toneHex(entryOf(first.model ?? '', first.harness).tone));
  });
});
