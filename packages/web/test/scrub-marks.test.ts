/**
 * Scrubber marks on races with contact every few seconds and penalised
 * finishers: contacts close in time share one mark, penalties and fastest laps
 * paint over contact, and lap ticks follow the lap counter, not the first car
 * across.
 */
import { describe, expect, it } from 'vitest';
import type { Replay } from '@paddock/shared';
import { buildReplayIndex } from '../src/race/replay-index';
import { contactClusterGap, scrubMarks } from '../src/race/scrub-marks';
import { lapCounterAt } from '../src/race/tower';
import { fixtureTrack, makeRace } from './helpers';

function busyRace(): Replay {
  const L = fixtureTrack().length_m;
  const { replay } = makeRace(
    [
      { speed: 40, penalties: [{ atProgress: L * 0.5, seconds: 5 }] },
      { speed: 39.6 },
      { speed: 30 },
    ],
    3,
  );
  // Contact in bursts: five touches 0.3 s apart at 10 s, one at 40 s, three at 60 s.
  // And a long scrape: a touch every 0.5 s from 80 s to 90 s.
  const scrape = Array.from({ length: 21 }, (_, i) => 80 + i * 0.5);
  const touches = [10, 10.3, 10.6, 10.9, 11.2, 40, 60, 60.5, 61, ...scrape];
  const contacts = touches.map((t) => ({
    t_s: t,
    type: 'contact' as const,
    car: 1,
    other_car: 0,
    x: 0,
    y: 0,
    intensity: 0.2,
  }));
  return {
    ...replay,
    events: [...replay.events, ...contacts].sort((a, b) => a.t_s - b.t_s),
  };
}

describe('scrubber marks', () => {
  const index = buildReplayIndex(busyRace());
  const marks = scrubMarks(index);

  it('merges contacts close in time into one mark that says how many', () => {
    expect(contactClusterGap(index.duration)).toBeGreaterThanOrEqual(1.5);
    const contacts = marks.filter((m) => m.kind === 'contact' && m.t < 70);
    expect(contacts.map((m) => [m.t, m.label])).toEqual([
      [10, 'Contact, 5 touches'],
      [40, 'Contact'],
      [60, 'Contact, 3 touches'],
    ]);
  });

  it('gives a long scrape a mark every cluster gap, measured from each first touch', () => {
    const gap = contactClusterGap(index.duration);
    const scrape = marks.filter((m) => m.kind === 'contact' && m.t >= 80);
    expect(scrape.length).toBe(Math.ceil(10.5 / gap));
    for (let i = 1; i < scrape.length; i++)
      expect(scrape[i]!.t - scrape[i - 1]!.t).toBeGreaterThanOrEqual(gap);
    const touches = scrape.reduce(
      (n, m) => n + (Number(/(\d+) touches/.exec(m.label)?.[1]) || 1),
      0,
    );
    expect(touches).toBe(21);
  });

  it('paints penalties and fastest laps after contact, so contact never hides them', () => {
    const kinds = marks.map((m) => m.kind);
    const lastContact = kinds.lastIndexOf('contact');
    expect(kinds.indexOf('penalty')).toBeGreaterThan(lastContact);
    expect(kinds.indexOf('fastest')).toBeGreaterThan(lastContact);
  });

  it('ticks each lap where the lap counter turns', () => {
    const ticks = marks.filter((m) => m.kind === 'lap');
    expect(ticks.map((m) => m.label)).toEqual(['Lap 2', 'Lap 3']);
    for (const m of ticks) {
      const lap = Number(m.label.split(' ')[1]);
      expect(lapCounterAt(index, m.t - 0.05).lap).toBe(lap - 1);
      expect(lapCounterAt(index, m.t + 0.05).lap).toBe(lap);
    }
  });
});
