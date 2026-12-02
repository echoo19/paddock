/** A run with no completed lap has no best lap: it leaves a gap, never an invented time. */
import type { BuildHistoryItem } from '@gt3/shared';
import { formatLapTime } from './format';

type RunResult = BuildHistoryItem['result'];

export function bestLapOf(result: RunResult | undefined): number | null {
  const b = result?.best_lap_s;
  return typeof b === 'number' && Number.isFinite(b) ? b : null;
}

/** Only same track and distance runs get a point, so a track change never draws as a trend. */
export function comparableTrend<
  R extends Pick<BuildHistoryItem, 'track_id' | 'laps'> & { result?: RunResult },
>(runs: R[], current: R | undefined): [number, number | null][] {
  return runs.map((r, i) => [i + 1, comparableRuns(r, current) ? bestLapOf(r.result) : null]);
}

export function runLabel(result: RunResult | undefined): string {
  const best = bestLapOf(result);
  if (best !== null) return formatLapTime(best);
  if (!result) return 'No result';
  return result.status === 'dnf' ? 'DNF, no lap' : 'No lap';
}

/** Same track and same number of laps. */
export function comparableRuns(
  a: Pick<BuildHistoryItem, 'track_id' | 'laps'> | undefined,
  b: Pick<BuildHistoryItem, 'track_id' | 'laps'> | undefined,
): boolean {
  return !!a && !!b && a.track_id === b.track_id && (a.laps ?? 3) === (b.laps ?? 3);
}

export function bestLapDelta(
  prev: RunResult | undefined,
  next: RunResult | undefined,
): number | undefined {
  const a = bestLapOf(prev);
  const b = bestLapOf(next);
  return a !== null && b !== null ? b - a : undefined;
}

type Comparable = Pick<BuildHistoryItem, 'track_id' | 'laps'> & { result?: RunResult };

/** At least as fast as every earlier comparable lap, and there was one to beat. */
export function isPersonalBestAt<R extends Comparable>(runs: R[], index: number): boolean {
  const run = runs[index];
  const lap = bestLapOf(run?.result);
  if (!run || lap === null) return false;
  const earlier = runs
    .slice(0, index)
    .filter((r) => comparableRuns(r, run))
    .map((r) => bestLapOf(r.result))
    .filter((l): l is number => l !== null);
  return earlier.length > 0 && lap <= Math.min(...earlier);
}

/** Needs at least two comparable completed laps. */
export function comparableBest<R extends Comparable>(
  runs: R[],
  current: R | undefined,
): number | null {
  const laps = runs
    .filter((r) => comparableRuns(r, current))
    .map((r) => bestLapOf(r.result))
    .filter((l): l is number => l !== null);
  return laps.length >= 2 ? Math.min(...laps) : null;
}
