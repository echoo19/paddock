/**
 * How to read a decision's two costs: what it cost when it was made (the car
 * just after it against the car just before) and what it costs in the signed-
 * off car (that car against the same car with only it undone). They differ
 * when the change works with or against a later one. Where they differ a lot,
 * or in sign, one number misleads, so the page shows both. A change that puts
 * back what the same seat changed earlier is an undo, and reads as one.
 * Pure functions.
 */
import type { TeamChange, TeamDecision } from '@paddock/shared';

/** Seconds below which a cost is level: the sign of a smaller one says nothing. */
export const LEVEL_S = 0.05;
/** Two costs differ "a lot" when apart by this much and by this share of the larger. */
export const APART_S = 0.5;
export const APART_SHARE = 0.25;
/** Opposite signs are shown once the larger of the two costs is at least this. */
export const SIGN_WORTH_S = 0.1;

export type CostGap =
  /** One helped and the other hurt. */
  | 'sign'
  /** Same direction, very different size. */
  | 'size'
  /** Only one could be measured. */
  | 'one';

const evaluated = (c: TeamDecision['in_final_car']): number | null =>
  c.status === 'evaluated' && typeof c.delta_s === 'number' ? c.delta_s : null;

/** Whether a decision's two costs differ enough that one would mislead, and how. Null when they agree. */
export function costGap(d: Pick<TeamDecision, 'in_final_car' | 'when_made'>): CostGap | null {
  const fin = evaluated(d.in_final_car);
  const made = evaluated(d.when_made);
  if (fin === null && made === null) return null;
  if (fin === null || made === null) return 'one';
  // Opposite signs as the page writes them (to the millisecond), once either is worth reading.
  const shown = (v: number) => Math.sign(Number(v.toFixed(3)));
  if (
    shown(fin) !== 0 &&
    shown(made) !== 0 &&
    shown(fin) !== shown(made) &&
    Math.max(Math.abs(fin), Math.abs(made)) >= SIGN_WORTH_S
  )
    return 'sign';
  const apart = Math.abs(fin - made);
  if (apart >= APART_S && apart >= APART_SHARE * Math.max(Math.abs(fin), Math.abs(made)))
    return 'size';
  return null;
}

/** The two costs of a decision, for a sentence. */
export function costsOf(d: Pick<TeamDecision, 'in_final_car' | 'when_made'>): {
  final: number | null;
  made: number | null;
} {
  return { final: evaluated(d.in_final_car), made: evaluated(d.when_made) };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export interface Undo {
  /** The earlier change it puts back. */
  of: number;
  /** Every parameter of the earlier change is back where it was. */
  whole: boolean;
}

/**
 * For each change that undoes an earlier change by the same seat, which one:
 * every parameter it sets is one the earlier change set, and it sets it back
 * to the value it had before that change. The latest such earlier change wins.
 */
export function undoes(changes: readonly TeamChange[]): Map<number, Undo> {
  const out = new Map<number, Undo>();
  const ordered = [...changes].sort((a, b) => a.change - b.change);
  ordered.forEach((k, i) => {
    const keys = Object.keys(k.after);
    if (keys.length === 0) return;
    for (let j = i - 1; j >= 0; j--) {
      const e = ordered[j]!;
      if (e.seat !== k.seat) continue;
      const restores = keys.every((p) => p in e.after && same(k.after[p], e.before[p]));
      if (restores) {
        out.set(k.change, { of: e.change, whole: Object.keys(e.after).length === keys.length });
        return;
      }
    }
  });
  return out;
}

/**
 * The decisions that mattered most, by measured size in the final car: at most
 * three, each at least 0.5 s and a quarter of the largest. Who made them does
 * not enter; the inquiry marks them so the eye finds them first.
 */
export function largest(ds: readonly Pick<TeamDecision, 'change' | 'in_final_car'>[]): Set<number> {
  const sized = ds
    .map((d) => ({ change: d.change, v: Math.abs(evaluated(d.in_final_car) ?? 0) }))
    .sort((a, b) => b.v - a.v);
  const top = sized[0]?.v ?? 0;
  return new Set(
    sized
      .filter((x) => x.v >= APART_S && x.v >= APART_SHARE * top)
      .slice(0, 3)
      .map((x) => x.change),
  );
}
