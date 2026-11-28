/**
 * What a seat is shown of a test, worked out here from the rule and from nothing of the
 * product's code.
 *
 * The rule (SPEC "Working together", Instruments; `shown_factor` in
 * schemas/team-session.schema.json; DECISIONS.md, 2026-11-27): with noisy instruments every time
 * on track is shown multiplied by the test's hidden factor and rounded to the millisecond, and a
 * total is shown as its time on track so scaled plus its track-limits penalties unscaled, since
 * a penalty is a fixed duration from the ruleset and a scaled one would give the factor away.
 *
 * A record's true result carries the laps and the total, not the penalty: what the total holds
 * beyond its laps is the penalty (and at most a millisecond or two of the simulator's own
 * rounding, since each lap and the total are rounded separately). That remainder is what stays
 * unscaled.
 */
import type { Json } from './product.js';

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** A time on track as shown: the true one times the factor, to the millisecond. */
export function shownTime(true_s: number, factor: number): number {
  return round3(true_s * factor);
}

/** What a true total holds beyond its laps: the penalties, as the ruleset fixes them. */
export function beyondLaps(result: Json): number {
  return round3((result.total_time_s as number) - sum(result.lap_times_s as number[]));
}

/** A total as shown: its time on track times the factor, plus what it holds beyond its laps, unscaled. */
export function shownTotal(result: Json, factor: number): number {
  const onTrack = sum(result.lap_times_s as number[]);
  return round3(onTrack * factor + beyondLaps(result));
}

/** The shown total of a recorded test, or null when it came back with no data. */
export function shownTotalOf(test: Json): number | null {
  if (test.no_data || test.result?.total_time_s === undefined) return null;
  return shownTotal(test.result, (test.shown_factor as number | undefined) ?? 1);
}

/** Whole milliseconds, so that two times are compared without float residue. */
export function ms(s: number): number {
  return Math.round(s * 1000);
}
