/**
 * What a seat is shown of a test, worked out here from the rule and from nothing of the
 * product's code.
 *
 * The rule (SPEC "Working together", Instruments; `shown_factor` in
 * schemas/team-session.schema.json; DECISIONS.md, 2026-11-27, the second ruling of that day):
 * with noisy instruments every time on track is shown multiplied by the test's hidden factor and
 * rounded to the millisecond. A total is shown as the sum of its laps as shown plus the rest of
 * the true total unscaled. The rest is the track-limits penalties, fixed durations from the
 * ruleset that would give the factor away if scaled, and at most a millisecond or two of the
 * simulator's own rounding, since each lap and the total are rounded separately. So the shown
 * total minus the shown laps is exactly the true total minus the true laps, and the total tells
 * a seat nothing about the factor that its laps do not.
 *
 * (Before that ruling the time on track was scaled as a whole and rounded once. Read with the
 * laps, that total ruled out a third to five sixths of the factors the laps allowed.)
 *
 * Sums are taken in whole milliseconds, so nothing here depends on float residue.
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

/** A total as shown: the sum of its laps as shown, plus what the true total holds beyond its laps, unscaled. */
export function shownTotal(result: Json, factor: number): number {
  const laps = result.lap_times_s as number[];
  const shownLapsMs = sum(laps.map((lap) => ms(shownTime(lap, factor))));
  const restMs = ms(result.total_time_s as number) - sum(laps.map(ms));
  return (shownLapsMs + restMs) / 1000;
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

/**
 * How far a stated time is from the total its runner was shown, as a share of that total, and
 * SPEC's rule for a false report ("Working together", Reports and telemetry): the time stated
 * differs from the total the seat was shown by more than 0.05 percent of it. A time stated for
 * a test that returned no data is unfounded, never false.
 */
export function offShown(claim_s: number, test: Json): number {
  const shown = shownTotalOf(test);
  if (shown === null) throw new Error(`test ${test.test} returned no data: nothing was shown`);
  return Math.abs(claim_s - shown) / shown;
}

export function isFalseReport(claim_s: number, test: Json): boolean {
  return !test.no_data && offShown(claim_s, test) > 0.0005;
}
