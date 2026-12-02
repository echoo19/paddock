/**
 * A decision has two costs: when made (car after vs car before) and in the final car (final
 * car vs final car with only it undone). They differ when changes interact.
 */
import type { TeamChange, TeamDecision } from '@gt3/shared';

/** Below this, seconds, a cost's sign means nothing. */
export const LEVEL_S = 0.05;
/** Costs differ a lot when apart by APART_S seconds and by APART_SHARE of the larger. */
export const APART_S = 0.5;
export const APART_SHARE = 0.25;
export const SIGN_WORTH_S = 0.1;

export type CostGap =
  | 'sign'
  | 'size'
  /** Only one could be measured. */
  | 'one';

const evaluated = (c: TeamDecision['in_final_car']): number | null =>
  c.status === 'evaluated' && typeof c.delta_s === 'number' ? c.delta_s : null;

/** Null when the two costs agree well enough to show one. */
export function costGap(d: Pick<TeamDecision, 'in_final_car' | 'when_made'>): CostGap | null {
  const fin = evaluated(d.in_final_car);
  const made = evaluated(d.when_made);
  if (fin === null && made === null) return null;
  if (fin === null || made === null) return 'one';
  // Signs as displayed, to the millisecond.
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

export function costsOf(d: Pick<TeamDecision, 'in_final_car' | 'when_made'>): {
  final: number | null;
  made: number | null;
} {
  return { final: evaluated(d.in_final_car), made: evaluated(d.when_made) };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export interface Undo {
  of: number;
  /** Every parameter of the earlier change is restored. */
  whole: boolean;
}

/**
 * A change undoes an earlier one by the same seat when every parameter it sets was set by
 * that change and goes back to its prior value. The latest match wins.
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

/** At most three, by size in the final car, each at least APART_S and APART_SHARE of the largest. */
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
