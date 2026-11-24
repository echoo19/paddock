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

/** Lap-time series for a chart: x is the run number, y is null where no lap was completed. */
export function runTrend(results: (RunResult | undefined)[]): [number, number | null][] {
  return results.map((r, i) => [i + 1, bestLapOf(r)]);
}

/** Short label for a run chip: its best lap, or why it has none. */
export function runLabel(result: RunResult | undefined): string {
  const best = bestLapOf(result);
  if (best !== null) return formatLapTime(best);
  if (!result) return 'No result';
  return result.status === 'dnf' ? 'DNF, no lap' : 'No lap';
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
