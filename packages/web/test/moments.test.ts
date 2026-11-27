/**
 * The lower third's moments on a race with bunched penalties and contact:
 * every penalty in the window is listed and leaves on its own clock, and a
 * contact is named striker first, once per run of touches between the same
 * two cars.
 */
import { describe, expect, it } from 'vitest';
import type { Replay } from '@paddock/shared';
import { buildReplayIndex } from '../src/race/replay-index';
import {
  CONTACT_MOMENT_INTENSITY,
  contactMomentAt,
  MOMENT_S,
  penaltiesShownAt,
} from '../src/race/tower';
import { fixtureTrack, makeRace } from './helpers';

function race(): Replay {
  const L = fixtureTrack().length_m;
  const { replay } = makeRace(
    [
      { speed: 40, penalties: [{ atProgress: L * 0.5, seconds: 5 }] },
      { speed: 39.9, penalties: [{ atProgress: L * 0.5 + 10, seconds: 5 }] },
      { speed: 39 },
    ],
    2,
  );
  const touch = (t: number, car: number, other: number, intensity: number) => ({
    t_s: t,
    type: 'contact' as const,
    car,
    other_car: other,
    x: 0,
    y: 0,
    intensity,
  });
  const contacts = [
    touch(3, 2, 1, 0.05), // light: not named
    touch(5, 1, 0, 0.4), // strong: 1 hit 0
    touch(7, 0, 1, 0.1), // the same two cars, light: extends the moment
    touch(20, 2, 0, 0.3), // a new pair
  ];
  return { ...replay, events: [...replay.events, ...contacts].sort((a, b) => a.t_s - b.t_s) };
}

describe('penalty moments', () => {
  const index = buildReplayIndex(race());
  const [a, b] = index.penalties;

  it('lists every penalty given in the window, oldest first', () => {
    expect(a && b && b.t_s - a.t_s < MOMENT_S).toBe(true);
    expect(penaltiesShownAt(index, b!.t_s).map((p) => p.car)).toEqual([a!.car, b!.car]);
  });

  it('lets each leave on its own clock', () => {
    const t = a!.t_s + MOMENT_S + 0.01;
    expect(t).toBeLessThan(b!.t_s + MOMENT_S);
    expect(penaltiesShownAt(index, t).map((p) => p.car)).toEqual([b!.car]);
    expect(penaltiesShownAt(index, b!.t_s + MOMENT_S + 0.01)).toEqual([]);
  });
});

describe('contact moments', () => {
  const index = buildReplayIndex(race());

  it('names strong contact, striker first, and ignores light touches', () => {
    expect(CONTACT_MOMENT_INTENSITY).toBeGreaterThan(0.05);
    expect(contactMomentAt(index, 4)).toBeUndefined();
    expect(contactMomentAt(index, 5.5)).toEqual({ car: 1, other: 0, at: 5, last: 5 });
  });

  it('names a light touch when it involves the followed car', () => {
    expect(contactMomentAt(index, 4, 2)).toMatchObject({ car: 2, other: 1, at: 3 });
  });

  it('keeps one moment while the same two cars keep touching, then lets it go', () => {
    expect(contactMomentAt(index, 7.5, 0)).toEqual({ car: 1, other: 0, at: 5, last: 7 });
    expect(contactMomentAt(index, 7 + MOMENT_S + 0.01, 0)).toBeUndefined();
    expect(contactMomentAt(index, 20.5)).toMatchObject({ car: 2, other: 0, at: 20 });
  });
});
