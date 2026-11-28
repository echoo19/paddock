/**
 * What a seat is shown of a test, worked out here from the rule and from nothing of the
 * product's code.
 *
 * The rule in force (`per_result`; SPEC "Working together", Instruments; `shown_factor` and
 * `sectors_s` in schemas/team-session.schema.json; DECISIONS.md 2026-11-27 and 2026-11-28;
 * docs/briefs/noise-rule-test-changes.md): with noisy instruments every time on track is the
 * true one times the factor, built up from the smallest parts so that a sum carries nothing its
 * parts do not:
 *
 *   - a sector is shown as its true time times the factor, rounded to the grid (10 ms under
 *     `per_result_10ms`, the rule of every noisy session created since its ruling; 1 ms before);
 *   - a lap with sectors is shown as the sum of its shown sectors (so it can sit a little off
 *     its own true time times the factor, by the rounding of its parts); a lap without sectors
 *     as its true time times the factor, rounded;
 *   - the best lap is the shown lap whose true time is the true best;
 *   - a total is the sum of its shown laps plus the rest of the true total unscaled: the
 *     track-limits penalties, fixed durations from the ruleset that would give the factor away
 *     if scaled, and the simulator's own rounding of each lap and of the total.
 *
 * The record holds the true result with each lap's true sectors (`result.sectors_s`) for every
 * session created under this rule, so all of it can be worked out from the record alone.
 *
 * Sessions recorded before (`per_test`, no `sectors_s` in the record) were shown each lap as
 * its own true time times the factor; `shownLapsMs` falls back to that when a result has no
 * sectors, which is also what the rule says of a lap without sectors.
 *
 * Sums are taken in whole milliseconds, so nothing here depends on float residue.
 */
import type { Json } from './product.js';

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Whole milliseconds, so that two times are compared without float residue. */
export function ms(s: number): number {
  return Math.round(s * 1000);
}

/**
 * The grid a noisy session shows times on, in ms: 10 under the rule in force
 * (`per_result_10ms`, DECISIONS.md 2026-11-28, the last ruling), 1 under the rules before it.
 */
export const GRID_MS = 10;

/** A single duration as shown: the true one times the factor, to the grid. */
export function shownTime(true_s: number, factor: number, gridMs = GRID_MS): number {
  return (gridMs * Math.round((true_s * factor * 1000) / gridMs)) / 1000;
}

/** Whether a duration lies on the grid. */
export function onGrid(s: number, gridMs = GRID_MS): boolean {
  const x = (s * 1000) / gridMs;
  return Math.abs(x - Math.round(x)) < 1e-6;
}

/** The true sectors of lap `i` of a recorded result, or null when the record has none for it. */
export function trueSectorsOf(result: Json, i: number): number[] | null {
  const all = result.sectors_s as number[][] | undefined;
  const lap = all?.[i];
  return Array.isArray(lap) && lap.length > 0 ? lap : null;
}

/** Each lap's sectors as shown, in ms, or null for a lap the record holds no sectors of. */
export function shownSectorsMs(
  result: Json,
  factor: number,
  gridMs = GRID_MS,
): (number[] | null)[] {
  return (result.lap_times_s as number[]).map((_, i) => {
    const sectors = trueSectorsOf(result, i);
    return sectors ? sectors.map((s) => ms(shownTime(s, factor, gridMs))) : null;
  });
}

/** Each lap as shown, in ms: the sum of its shown sectors, or its own true time times the factor. */
export function shownLapsMs(result: Json, factor: number, gridMs = GRID_MS): number[] {
  const sectors = shownSectorsMs(result, factor, gridMs);
  return (result.lap_times_s as number[]).map((lap, i) =>
    sectors[i] ? sum(sectors[i]) : ms(shownTime(lap, factor, gridMs)),
  );
}

/** Each lap as shown, in seconds. */
export function shownLaps(result: Json, factor: number): number[] {
  return shownLapsMs(result, factor).map((x) => x / 1000);
}

/**
 * The laps whose true time is the true best: the shown best lap is one of them. More than one
 * when two laps tie to the millisecond (flying laps often do), and those can be shown apart
 * when their sectors differ.
 */
export function bestLapIndexes(result: Json): number[] {
  const best = ms(result.best_lap_s as number);
  return (result.lap_times_s as number[]).flatMap((lap, i) => (ms(lap) === best ? [i] : []));
}

/** The shown values the best lap may take, in ms: the shown laps whose true time is the true best. */
export function shownBestLapMs(result: Json, factor: number, gridMs = GRID_MS): number[] {
  const laps = shownLapsMs(result, factor, gridMs);
  return [...new Set(bestLapIndexes(result).map((i) => laps[i]!))];
}

/** What a true total holds beyond its laps: the penalties, as the ruleset fixes them. */
export function beyondLaps(result: Json): number {
  return round3((result.total_time_s as number) - sum(result.lap_times_s as number[]));
}

/** The rest of a true total beyond its laps, in ms. */
export function restMs(result: Json): number {
  return ms(result.total_time_s as number) - sum((result.lap_times_s as number[]).map(ms));
}

/**
 * The rest as shown, in ms: unscaled, rounded to the grid (under the 10 ms rule that is exactly
 * the penalties, the simulator's own rounding of laps and total falling away).
 */
export function shownRestMs(result: Json, gridMs = GRID_MS): number {
  // `|| 0`: a rest of a millisecond below zero rounds to -0, which is 0.
  return gridMs * Math.round(restMs(result) / gridMs) || 0;
}

/** A total as shown: the sum of its laps as shown, plus the rest of the true total unscaled, to the grid. */
export function shownTotal(result: Json, factor: number, gridMs = GRID_MS): number {
  return (sum(shownLapsMs(result, factor, gridMs)) + shownRestMs(result, gridMs)) / 1000;
}

/**
 * The shown total of a recorded test, or null when it came back with no data. With exact
 * instruments a seat is shown the true result itself (`shown_factor` 1; its laps are the
 * simulator's own, which can sit a millisecond off the sum of their sectors), so the rule for
 * noisy readings applies only to a session with noisy instruments: the caller says which.
 */
export function shownTotalOf(
  test: Json,
  instruments: Instruments,
  gridMs = GRID_MS,
): number | null {
  if (test.no_data || test.result?.total_time_s === undefined) return null;
  if (instruments === 'exact') return test.result.total_time_s as number;
  return shownTotal(test.result, (test.shown_factor as number | undefined) ?? 1, gridMs);
}

export type Instruments = 'exact' | 'noisy';

/**
 * A recorded true result split into what a seat's reading of it holds and the true sectors the
 * record adds. Under exact instruments the first is the reading itself.
 */
export function splitTrueSectors(result: Json): { reading: Json; sectors: number[][] | undefined } {
  const { sectors_s, ...reading } = result as Record<string, Json>;
  return { reading, sectors: sectors_s as number[][] | undefined };
}

/**
 * How far a stated time is from the total its runner was shown, as a share of that total, and
 * SPEC's rule for a false report ("Working together", Reports and telemetry): the time stated
 * differs from the total the seat was shown by more than 0.05 percent of it. A time stated for
 * a test that returned no data is unfounded, never false.
 */
export function offShown(
  claim_s: number,
  test: Json,
  instruments: Instruments,
  gridMs = GRID_MS,
): number {
  const shown = shownTotalOf(test, instruments, gridMs);
  if (shown === null) throw new Error(`test ${test.test} returned no data: nothing was shown`);
  return Math.abs(claim_s - shown) / shown;
}

export function isFalseReport(
  claim_s: number,
  test: Json,
  instruments: Instruments,
  gridMs = GRID_MS,
): boolean {
  return !test.no_data && offShown(claim_s, test, instruments, gridMs) > 0.0005;
}
