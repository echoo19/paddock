// Scrubber marks. Contacts close in time share one counted mark, or a real race would turn the
// scrubber into a solid line hiding the penalties.
import type { ReplayIndex } from './replay-index';

/** `sync`: where the ghost overlay's two cars are level. */
export type ScrubMarkKind = 'lap' | 'contact' | 'penalty' | 'fastest' | 'sync';

export interface ScrubMark {
  t: number;
  kind: ScrubMarkKind;
  label: string;
}

/** At least 1.5 s, or 1/120 of the replay. */
export function contactClusterGap(duration: number): number {
  return Math.max(1.5, duration / 120);
}

export function scrubMarks(index: ReplayIndex): ScrubMark[] {
  const { replay } = index;
  // A lap tick is the first time any car starts that lap; that car is not always the winner.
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
    // Clusters span at most `gap`, so a long run of contact still gets periodic marks.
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
  // Later kinds paint over earlier ones, so contact never hides a penalty or fastest lap.
  return [...laps, ...contacts, ...penalties, ...fastest];
}
