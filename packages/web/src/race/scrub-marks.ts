/**
 * Marks on the playback scrubber, one shape per kind (DESIGN.md, "Playback
 * bar"): where the lap counter turns, fastest laps, contact, and track-limits
 * penalties. A real race has contact every few seconds, so contacts close
 * together in time are one mark that names how many touches it covers;
 * otherwise the scrubber would be a solid caution line hiding the penalties.
 */
import type { ReplayIndex } from './replay-index';

/** `sync`: the ghost overlay's point where the two cars are level. */
export type ScrubMarkKind = 'lap' | 'contact' | 'penalty' | 'fastest' | 'sync';

export interface ScrubMark {
  t: number;
  kind: ScrubMarkKind;
  label: string;
}

/** Contacts within this of a mark's first touch share it: at least 1.5 s, or 1/120 of the replay. */
export function contactClusterGap(duration: number): number {
  return Math.max(1.5, duration / 120);
}

export function scrubMarks(index: ReplayIndex): ScrubMark[] {
  const { replay } = index;
  // Lap ticks: when the lap counter turns, the first time any car starts that
  // lap. The first car across is not always the winner (penalties).
  const firstAt = new Map<number, number>();
  for (const e of replay.events) {
    if (e.type !== 'lap' || e.lap === undefined || e.lap >= index.laps) continue;
    const seen = firstAt.get(e.lap);
    if (seen === undefined || e.t_s < seen) firstAt.set(e.lap, e.t_s);
  }
  const laps = [...firstAt].map(([lap, t]) => ({
    t,
    kind: 'lap' as const,
    label: `Lap ${lap + 1}`,
  }));
  const gap = contactClusterGap(index.duration);
  const clusters: { t: number; n: number }[] = [];
  for (const e of replay.events) {
    if (e.type !== 'contact') continue;
    const c = clusters[clusters.length - 1];
    // A cluster spans at most `gap` from its first touch, so a long run of
    // contact still gets a mark every so often.
    if (c && e.t_s - c.t < gap) {
      c.n++;
    } else clusters.push({ t: e.t_s, n: 1 });
  }
  const contacts = clusters.map((c) => ({
    t: c.t,
    kind: 'contact' as const,
    label: c.n === 1 ? 'Contact' : `Contact, ${c.n} touches`,
  }));
  const penalties = index.penalties.map((e) => ({
    t: e.t_s,
    kind: 'penalty' as const,
    label:
      e.source === 'stewards'
        ? `Steward penalty, ${index.cars[e.car]?.name ?? 'car'}, from the start`
        : `Track-limits penalty, ${index.cars[e.car]?.name ?? 'car'}, lap ${e.lap ?? '?'}`,
  }));
  const fastest = index.fastestLaps.map((e) => ({
    t: e.t_s,
    kind: 'fastest' as const,
    label: 'Fastest lap',
  }));
  // Later kinds paint over earlier ones: a penalty or a fastest lap is never hidden by contact.
  return [...laps, ...contacts, ...penalties, ...fastest];
}
