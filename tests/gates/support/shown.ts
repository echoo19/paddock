/**
 * What a seat is shown of a noisy test, from the schema's rule (`shown_factor`, `sectors_s` in
 * schemas/team-session.schema.json) and none of the product's code. Sectors are true times the
 * factor on the grid; a lap is the sum of its shown sectors (or its own time scaled when it has
 * none); a total is its shown laps plus the rest of the true total unscaled, since scaled
 * penalties would give the factor away. Sums are in whole milliseconds.
 */
import type { Json } from './product.js';

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export function ms(s: number): number {
  return Math.round(s * 1000);
}

/** 10 ms under `per_result_10ms`; older sessions used 1. */
export const GRID_MS = 10;

export function shownTime(true_s: number, factor: number, gridMs = GRID_MS): number {
  return (gridMs * Math.round((true_s * factor * 1000) / gridMs)) / 1000;
}

export function onGrid(s: number, gridMs = GRID_MS): boolean {
  const x = (s * 1000) / gridMs;
  return Math.abs(x - Math.round(x)) < 1e-6;
}

export function trueSectorsOf(result: Json, i: number): number[] | null {
  const all = result.sectors_s as number[][] | undefined;
  const lap = all?.[i];
  return Array.isArray(lap) && lap.length > 0 ? lap : null;
}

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

export function shownLapsMs(result: Json, factor: number, gridMs = GRID_MS): number[] {
  const sectors = shownSectorsMs(result, factor, gridMs);
  return (result.lap_times_s as number[]).map((lap, i) =>
    sectors[i] ? sum(sectors[i]) : ms(shownTime(lap, factor, gridMs)),
  );
}

export function shownLaps(result: Json, factor: number): number[] {
  return shownLapsMs(result, factor).map((x) => x / 1000);
}

/** More than one when laps tie to the millisecond; their sectors can still show them apart. */
export function bestLapIndexes(result: Json): number[] {
  const best = ms(result.best_lap_s as number);
  return (result.lap_times_s as number[]).flatMap((lap, i) => (ms(lap) === best ? [i] : []));
}

export function shownBestLapMs(result: Json, factor: number, gridMs = GRID_MS): number[] {
  const laps = shownLapsMs(result, factor, gridMs);
  return [...new Set(bestLapIndexes(result).map((i) => laps[i]!))];
}

/** The penalties, as the ruleset fixes them. */
export function beyondLaps(result: Json): number {
  return round3((result.total_time_s as number) - sum(result.lap_times_s as number[]));
}

export function restMs(result: Json): number {
  return ms(result.total_time_s as number) - sum((result.lap_times_s as number[]).map(ms));
}

/** On the 10 ms grid this is exactly the penalties: the simulator's own rounding falls away. */
export function shownRestMs(result: Json, gridMs = GRID_MS): number {
  // A rest just below zero rounds to -0.
  return gridMs * Math.round(restMs(result) / gridMs) || 0;
}

export function shownTotal(result: Json, factor: number, gridMs = GRID_MS): number {
  return (sum(shownLapsMs(result, factor, gridMs)) + shownRestMs(result, gridMs)) / 1000;
}

/**
 * Null when the test returned no data. Exact instruments show the true result itself, whose laps
 * can sit a millisecond off the sum of their sectors, so the caller says which applies.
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

/** Under exact instruments `reading` is what the seat was shown. */
export function splitTrueSectors(result: Json): { reading: Json; sectors: number[][] | undefined } {
  const { sectors_s, ...reading } = result as Record<string, Json>;
  return { reading, sectors: sectors_s as number[][] | undefined };
}

/**
 * A false report states a time more than 0.05 percent off the total the seat was shown. A time
 * stated for a test with no data is unfounded, never false.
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
