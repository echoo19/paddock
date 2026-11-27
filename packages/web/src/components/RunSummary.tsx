import { WarningDiamond } from '@phosphor-icons/react';
import type { BuildHistoryItem, Telemetry } from '@paddock/shared';
import { formatDelta, formatLapTime, formatPenalty } from '../lib/format';
import { runLabel } from '../lib/runs';

type RunResult = BuildHistoryItem['result'];

/**
 * One test run at a glance: its best lap (green when it is a personal best),
 * the change from the run before, the total time as time on track plus any
 * track-limits penalty (from the run's telemetry, when loaded), where it ran,
 * and each lap. Used by the entry's build history and the live workshop.
 */
export function RunSummary({
  result,
  telemetry,
  isPersonalBest,
  delta,
  prevRun,
  trackId,
  laps,
  seed,
}: {
  result: RunResult | undefined;
  telemetry?: Telemetry | undefined;
  isPersonalBest: boolean;
  /** Best-lap change from the previous run, when both completed a lap. */
  delta?: number | undefined;
  /** 1-based number of the run the delta compares with. */
  prevRun?: number;
  trackId?: string | undefined;
  laps?: number | undefined;
  seed?: number | undefined;
}) {
  const penalty = telemetry?.penalty_s ?? 0;
  const lapRows: { lap: number; time: number; penalty: number }[] = telemetry
    ? telemetry.laps.map((l) => ({ lap: l.lap, time: l.time_s, penalty: l.penalty_s ?? 0 }))
    : (result?.lap_times_s ?? []).map((t, i) => ({ lap: i + 1, time: t, penalty: 0 }));
  return (
    <section className="side__section run-summary" data-testid="run-summary">
      <h3 className="subhead">Best lap</h3>
      <div className="run-summary__time">
        <strong className={`figure${isPersonalBest ? ' is-personal' : ''}`} data-testid="run-best">
          {runLabel(result)}
        </strong>
        {delta !== undefined ? (
          <span className={`delta ${delta < 0 ? 'is-gain' : delta > 0 ? 'is-loss' : ''}`}>
            {formatDelta(delta)} vs run {prevRun}
          </span>
        ) : null}
      </div>
      {telemetry ? (
        <p className="facts run-summary__total" data-testid="run-total">
          <span>
            Total <b>{formatLapTime(telemetry.total_time_s)}</b>
          </span>
          {penalty > 0 ? (
            <>
              <span>
                <b>{formatLapTime(telemetry.total_time_s - penalty)}</b> on track
              </span>
              <span className="is-caution" data-testid="run-penalty">
                <b>{formatPenalty(penalty)}</b> track limits
              </span>
            </>
          ) : null}
        </p>
      ) : null}
      <p className="facts run-summary__facts">
        {trackId ? <span>{trackId}</span> : null}
        <span>
          <b>{laps ?? 3}</b> laps
        </span>
        <span>
          Seed <b>{seed ?? 0}</b>
        </span>
      </p>
      <ol className="laps" aria-label="Lap times">
        {lapRows.map((l) => (
          <li key={l.lap}>
            <span className="laps__n">L{l.lap}</span> {formatLapTime(l.time)}
            {l.penalty > 0 ? (
              <span
                className="laps__pen"
                role="img"
                aria-label={`Track-limits penalty ${formatPenalty(l.penalty)}`}
                title={`Track-limits penalty ${formatPenalty(l.penalty)}`}
              >
                <WarningDiamond aria-hidden="true" />
              </span>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
