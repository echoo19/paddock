/**
 * Test-run results for display. A run can end without a completed lap (a DNF
 * before the first crossing): it has no best lap, so it shows its status and
 * leaves a gap in the lap-time series instead of an invented time.
 */
import type { BuildHistoryItem } from '@paddock/shared';
import { formatLapTime } from './format';

type RunResult = BuildHistoryItem['result'];

export function bestLapOf(result: RunResult | undefined): number | null {
  const b = result?.best_lap_s;
  return typeof b === 'number' && Number.isFinite(b) ? b : null;
}

/**
 * The lap trend for the selected run: every run keeps its number, and only
 * runs on the same track and distance get a point. Others leave a gap, so a
 * track change never draws as an improvement or a regression.
 */
export function comparableTrend<
  R extends Pick<BuildHistoryItem, 'track_id' | 'laps'> & { result?: RunResult },
>(runs: R[], current: R | undefined): [number, number | null][] {
  return runs.map((r, i) => [i + 1, comparableRuns(r, current) ? bestLapOf(r.result) : null]);
}

/** Short label for a run chip: its best lap, or why it has none. */
export function runLabel(result: RunResult | undefined): string {
  const best = bestLapOf(result);
  if (best !== null) return formatLapTime(best);
  if (!result) return 'No result';
  return result.status === 'dnf' ? 'DNF, no lap' : 'No lap';
}

/**
 * Runs whose best laps compare: the same track and the same number of laps.
 * A best lap on one track says nothing about one on another.
 */
export function comparableRuns(
  a: Pick<BuildHistoryItem, 'track_id' | 'laps'> | undefined,
  b: Pick<BuildHistoryItem, 'track_id' | 'laps'> | undefined,
): boolean {
  return !!a && !!b && a.track_id === b.track_id && (a.laps ?? 3) === (b.laps ?? 3);
}

/** Best-lap change between two runs, when both completed a lap. */
export function bestLapDelta(
  prev: RunResult | undefined,
  next: RunResult | undefined,
): number | undefined {
  const a = bestLapOf(prev);
  const b = bestLapOf(next);
  return a !== null && b !== null ? b - a : undefined;
}
