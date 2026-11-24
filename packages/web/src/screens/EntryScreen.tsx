import { escapeUnsafe } from '@paddock/shared';
import {
  ArrowLeft,
  ArrowRight,
  CaretLeft,
  CaretRight,
  DownloadSimple,
  XCircle,
} from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import type { BuildHistoryItem, Entry, Replay, Ruleset } from '@paddock/shared';
import { CarSvg } from '../components/CarSvg';
import { DivergingBars, LineChart } from '../components/charts';
import {
  AgentBadge,
  BaselineTag,
  BenchmarkMark,
  EmptyState,
  ErrorState,
  LoadingBlock,
  Skeleton,
} from '../components/ui';
import { useData, useLiveEvents, useResource } from '../data/hooks';
import { bestLapOn, known, type EntryStats, type TestRunDetail } from '../data/types';
import { bestLapDelta, bestLapOf, runLabel, runTrend } from '../lib/runs';
import { costBreakdown, designDiff, designGroups } from '../lib/design';
import { formatDate, formatDateTime, formatDelta, formatLapTime, titleCase } from '../lib/format';
import { Link, navigate } from '../lib/router';
import { RaceStage } from '../race/RaceStage';

/** Test runs that produced a result, in the order the agent tried them. */
export function testRuns(entry: Entry): (BuildHistoryItem & { test_run_id: string })[] {
  return entry.build_history.filter(
    (h): h is BuildHistoryItem & { test_run_id: string } =>
      h.tool === 'run_test' && h.ok && !!h.test_run_id && !!h.design,
  );
}

export function EntryScreen({ id, run }: { id: string; run?: string | undefined }) {
  const detail = useResource((d) => d.getEntry(id), [id]);
  useLiveEvents((e) => {
    if (e.type !== 'entry_updated' || e.entry.id !== id) return;
    const s = e.entry;
    detail.mutate((d) => ({
      ...d,
      stats: s.stats,
      archived: s.archived,
      benchmark_run: s.benchmark_run,
      trusted_baseline: s.trusted_baseline,
    }));
  });
  const rules = useResource((d) => d.rules(), []);

  if (detail.status === 'loading') {
    return (
      <div className="page" data-testid="screen-entry" data-state="loading">
        <LoadingBlock label="Loading the entry" rows={2} height={220} />
      </div>
    );
  }
  if (detail.status === 'error') {
    return (
      <div className="page" data-testid="screen-entry" data-state="error">
        <ErrorState
          error={detail.error}
          onRetry={detail.reload}
          title="This entry could not be loaded"
        />
      </div>
    );
  }
  const { entry, stats, archived, benchmark_run: benchmarkRun } = detail.data;
  return (
    <div
      className="page entry"
      data-testid="screen-entry"
      data-state="ready"
      style={{ ['--car' as string]: entry.design.cosmetic?.primary_color ?? '#94a3b8' }}
    >
      <EntryHeader entry={entry} archived={archived} stats={stats} benchmarkRun={benchmarkRun} />
      <div className="entry__top">
        <DesignPanel
          entry={entry}
          ruleset={rules.status === 'ok' ? rules.data.ruleset : undefined}
        />
        <section className="panel notes" aria-labelledby="notes-h">
          <h2 id="notes-h" className="section-title">
            Design notes
          </h2>
          {entry.notes ? (
            <blockquote className="notes__text">{escapeUnsafe(entry.notes, true)}</blockquote>
          ) : (
            <p className="muted">The agent left no notes.</p>
          )}
          <dl className="notes__meta">
            <div>
              <dt>Mode</dt>
              <dd>{entry.mode === 'benchmark' ? 'Benchmark' : 'Free play'}</dd>
            </div>
            <div>
              <dt>Test runs</dt>
              <dd>
                {entry.test_runs_used ?? testRuns(entry).length}
                {entry.test_budget !== undefined ? ` of ${entry.test_budget}` : ''}
              </dd>
            </div>
            <div>
              <dt>Ruleset</dt>
              <dd>{entry.ruleset}</dd>
            </div>
            <div>
              <dt>Simulator</dt>
              <dd>{entry.sim_version}</dd>
            </div>
            <div>
              <dt>Session started</dt>
              <dd>{formatDateTime(entry.created_at)}</dd>
            </div>
            <div>
              <dt>Submitted</dt>
              <dd>{formatDateTime(entry.submitted_at)}</dd>
            </div>
          </dl>
        </section>
      </div>
      <BuildHistory entry={entry} run={run} />
    </div>
  );
}

function EntryHeader({
  entry,
  archived,
  stats,
  benchmarkRun,
}: {
  entry: Entry;
  archived: boolean;
  stats: EntryStats;
  benchmarkRun: boolean;
}) {
  const ds = useData();
  const exportIt = async () => {
    const data = await ds.exportEntry(entry.id);
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `${entry.id}.paddock-entry.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const best = bestLapOn(stats);
  return (
    <header className="entry-head">
      <Link to={{ name: 'garage' }} className="back-link">
        <ArrowLeft weight="bold" /> Garage
      </Link>
      <div className="entry-head__main">
        <div className="entry-head__car">
          <CarSvg design={entry.design} span={5.6} />
        </div>
        <div className="entry-head__text">
          <div className="entry-head__title">
            {entry.design.cosmetic?.number !== undefined ? (
              <span className="entry-head__number">{entry.design.cosmetic.number}</span>
            ) : null}
            <h1>{escapeUnsafe(entry.name)}</h1>
          </div>
          <div className="entry-head__tags">
            {entry.kind === 'baseline' && entry.baseline ? (
              <BaselineTag kind={entry.baseline} />
            ) : null}
            <AgentBadge agent={entry.agent} />
            <BenchmarkMark entry={{ mode: entry.mode, benchmark_run: benchmarkRun }} />
            {archived ? <span className="tag tag--warn">Archived</span> : null}
            <span className="muted">Submitted {formatDate(entry.submitted_at)}</span>
          </div>
          <dl className="entry-head__stats">
            <div>
              <dt>Best lap{best ? `, ${best.track_id}` : ''}</dt>
              <dd>{best ? formatLapTime(best.best_lap_s) : 'None yet'}</dd>
            </div>
            <div>
              <dt>Race rating</dt>
              <dd>{known(stats.race_rating) ? Math.round(stats.race_rating) : 'Unrated'}</dd>
            </div>
            <div>
              <dt>Body</dt>
              <dd>{titleCase(entry.design.cosmetic?.body_style ?? 'open_wheel')}</dd>
            </div>
          </dl>
        </div>
        <div className="entry-head__actions">
          <button
            type="button"
            className="btn"
            onClick={() => void exportIt()}
            data-testid="entry-export"
          >
            <DownloadSimple weight="bold" /> Export
          </button>
        </div>
      </div>
    </header>
  );
}

function DesignPanel({ entry, ruleset }: { entry: Entry; ruleset: Ruleset | undefined }) {
  const groups = designGroups(entry.design);
  const cost = ruleset ? costBreakdown(entry.design, ruleset) : null;
  const maxLine = cost ? Math.max(...cost.lines.map((l) => l.points), 1) : 1;
  return (
    <section className="panel design" aria-labelledby="design-h" data-testid="entry-design">
      <h2 id="design-h" className="section-title">
        Design
      </h2>
      <div className="design__grid">
        {groups.map((g) => (
          <div key={g.area} className="design__group">
            <h3>{g.area}</h3>
            <dl>
              {g.rows.map((r) => (
                <div key={r.path}>
                  <dt>{r.label}</dt>
                  <dd>{r.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
      <div className="cost" data-testid="entry-cost">
        <div className="cost__head">
          <h3>Budget</h3>
          {cost ? (
            <span className="cost__total">
              <strong>{cost.total}</strong> of {cost.cap} points
            </span>
          ) : (
            <span className="muted">Loading the cost table</span>
          )}
        </div>
        {cost ? (
          <>
            <div className="cost__stack" aria-hidden="true">
              {cost.lines
                .filter((l) => l.points > 0)
                .map((l) => (
                  <span
                    key={l.item}
                    style={{ width: `${(l.points / cost.cap) * 100}%` }}
                    title={`${l.label}: ${l.points}`}
                  />
                ))}
            </div>
            <ul className="cost__lines">
              {cost.lines.map((l) => (
                <li key={l.item}>
                  <span className="cost__label">{l.label}</span>
                  <span className="cost__choice muted">{l.choice}</span>
                  <span className="cost__bar" aria-hidden="true">
                    <span style={{ width: `${(l.points / maxLine) * 100}%` }} />
                  </span>
                  <span className="cost__pts">{l.points}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <Skeleton height={140} />
        )}
      </div>
    </section>
  );
}

function BuildHistory({ entry, run }: { entry: Entry; run: string | undefined }) {
  const runs = useMemo(() => testRuns(entry), [entry]);
  const rejected = entry.build_history.filter((h) => !h.ok || h.valid === false);
  const initial = Math.max(0, run ? runs.findIndex((r) => r.test_run_id === run) : runs.length - 1);
  const [index, setIndex] = useState(initial);
  const current = runs[index];

  const select = (i: number) => {
    const next = Math.max(0, Math.min(runs.length - 1, i));
    setIndex(next);
    const r = runs[next];
    if (r) navigate({ name: 'entry', id: entry.id, run: r.test_run_id }, { replace: true });
  };

  if (runs.length === 0 || !current) {
    return (
      <section className="history" data-testid="build-history">
        <h2 className="section-title">Build history</h2>
        <EmptyState title="No test runs">
          <p>
            This entry was submitted without any recorded test laps, so there is no build to replay.
          </p>
        </EmptyState>
      </section>
    );
  }

  const prev = runs[index - 1];
  const changes = designDiff(prev?.design, current.design!);
  const trend = runTrend(runs.map((r) => r.result));
  const bestSoFar = Math.min(
    ...runs.slice(0, index + 1).map((r) => bestLapOf(r.result) ?? Infinity),
  );
  const currentBest = bestLapOf(current.result);
  const isPersonalBest = currentBest !== null && currentBest <= bestSoFar;
  const color = entry.design.cosmetic?.primary_color ?? '#94a3b8';
  const delta = bestLapDelta(prev?.result, current.result);

  return (
    <section className="history" data-testid="build-history" aria-labelledby="history-h">
      <header className="history__head">
        <div>
          <h2 id="history-h" className="section-title">
            Build history
          </h2>
          <p className="muted">
            Every design the agent tested, in order.{' '}
            {rejected.length > 0
              ? `${rejected.length} rejected ${rejected.length === 1 ? 'call' : 'calls'} along the way.`
              : ''}
          </p>
        </div>
        <div className="stepper" data-testid="history-stepper">
          <button
            type="button"
            className="icon-btn"
            onClick={() => select(index - 1)}
            disabled={index === 0}
            aria-label="Previous test run"
            data-testid="history-prev"
          >
            <CaretLeft weight="bold" />
          </button>
          <span className="stepper__label" data-testid="history-position">
            Run <strong>{index + 1}</strong> of {runs.length}
          </span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => select(index + 1)}
            disabled={index === runs.length - 1}
            aria-label="Next test run"
            data-testid="history-next"
          >
            <CaretRight weight="bold" />
          </button>
        </div>
      </header>

      <ol className="history__strip" aria-label="Test runs">
        {runs.map((r, i) => (
          <li key={r.test_run_id}>
            <button
              type="button"
              className={`run-chip${i === index ? ' is-current' : ''}${bestLapOf(r.result) === null ? ' is-nolap' : ''}`}
              onClick={() => select(i)}
              aria-current={i === index ? 'step' : undefined}
              data-testid="history-step"
            >
              <span className="run-chip__n">{i + 1}</span>
              <span className="run-chip__time">{runLabel(r.result)}</span>
            </button>
          </li>
        ))}
      </ol>

      <div className="history__body">
        <div className="history__replay">
          <RunReplay runId={current.test_run_id} key={current.test_run_id} />
        </div>
        <aside className="history__side">
          <div className="run-summary">
            <div className="run-summary__time">
              <span className="muted">Best lap</span>
              <strong className={isPersonalBest ? 'is-best' : ''} data-testid="run-best">
                {runLabel(current.result)}
              </strong>
              {delta !== undefined ? (
                <span
                  className={`delta ${delta < 0 ? 'delta--gain' : delta > 0 ? 'delta--loss' : ''}`}
                >
                  {formatDelta(delta)} vs run {index}
                </span>
              ) : index === 0 ? (
                <span className="muted">First run</span>
              ) : null}
            </div>
            <p className="run-summary__meta muted">
              {current.track_id}, {current.laps ?? 3} laps, seed {current.seed ?? 0}. Laps:{' '}
              {(current.result?.lap_times_s ?? []).map((t) => formatLapTime(t)).join(', ')}
            </p>
          </div>
          <div className="changes" data-testid="history-changes">
            <h3>{index === 0 ? 'Starting design' : `Changed from run ${index}`}</h3>
            {index === 0 ? (
              <p className="muted">The first design the agent tested.</p>
            ) : changes.length === 0 ? (
              <p className="muted">Same design, run again.</p>
            ) : (
              <ul>
                {changes.map((c) => (
                  <li key={c.path}>
                    <span className="changes__label">{c.label}</span>
                    <span className="changes__from">{c.from}</span>
                    <ArrowRight aria-hidden="true" />
                    <span className="changes__to">{c.to}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="trend">
            <h3>Lap time by run</h3>
            <LineChart
              series={[{ id: 'best', label: 'Best lap', color, points: trend, dots: true }]}
              height={170}
              discreteX
              selectedX={index + 1}
              onSelectX={(x) => select(x - 1)}
              xFormat={(x) => `${x}`}
              yFormat={(y) => y.toFixed(1)}
              ariaLabel="Best lap time for each test run"
              testId="lap-trend"
              xLabel="Run"
            />
          </div>
        </aside>
      </div>

      <RunTelemetry runId={current.test_run_id} color={color} />

      <CallLog history={entry.build_history} currentRun={current.test_run_id} />
    </section>
  );
}

function RunReplay({ runId }: { runId: string }) {
  const replay = useResource<Replay>((d) => d.getTestRunReplay(runId), [runId]);
  if (replay.status === 'loading') return <Skeleton height="100%" className="replay-skeleton" />;
  if (replay.status === 'error')
    return (
      <ErrorState
        error={replay.error}
        onRetry={replay.reload}
        title="The replay for this run could not be loaded"
      />
    );
  return (
    <RaceStage
      replay={replay.data}
      variant="compact"
      testHooks
      keyboard
      initialSpeed={4}
      title="Test run"
    />
  );
}

function RunTelemetry({ runId, color }: { runId: string; color: string }) {
  const res = useResource<TestRunDetail>((d) => d.getTestRun(runId), [runId]);
  const [hover, setHover] = useState<number | null>(null);
  if (res.status === 'loading')
    return <LoadingBlock label="Loading telemetry" rows={1} height={260} />;
  if (res.status === 'error')
    return (
      <ErrorState error={res.error} onRetry={res.reload} title="Telemetry could not be loaded" />
    );
  const tel = res.data.telemetry;
  const trace = tel.trace;
  const dist = (i: number) => i * (trace?.ds_m ?? 1);
  const series = (arr: number[] | undefined) =>
    (arr ?? []).map((v, i) => [dist(i), v] as [number, number]);
  const corners = tel.corners;
  const sync = { hoverX: hover, onHoverX: setHover };
  return (
    <section className="telemetry" data-testid="run-telemetry" aria-labelledby="tel-h">
      <header className="telemetry__head">
        <h3 id="tel-h">Telemetry, best lap{trace ? ` (lap ${trace.lap})` : ''}</h3>
        <dl className="telemetry__facts">
          <div>
            <dt>Top speed</dt>
            <dd>{tel.top_speed_kph.toFixed(1)} km/h</dd>
          </div>
          <div>
            <dt>Peak lateral</dt>
            <dd>{tel.peak.lateral_g.toFixed(2)} g</dd>
          </div>
          <div>
            <dt>Peak braking</dt>
            <dd>{tel.peak.braking_g.toFixed(2)} g</dd>
          </div>
          <div>
            <dt>Tire wear</dt>
            <dd>
              {Math.round(
                ((tel.tire_wear.fl + tel.tire_wear.fr + tel.tire_wear.rl + tel.tire_wear.rr) / 4) *
                  100,
              )}
              %
            </dd>
          </div>
          {tel.theoretical_lap_s !== undefined ? (
            <div>
              <dt>Theoretical</dt>
              <dd>{formatLapTime(tel.theoretical_lap_s)}</dd>
            </div>
          ) : null}
        </dl>
      </header>
      {trace ? (
        <div className="telemetry__traces">
          <LineChart
            series={[{ id: 'speed', label: 'Speed', color, points: series(trace.speed_kph) }]}
            height={190}
            yLabel="km/h"
            xFormat={(x) => `${Math.round(x)} m`}
            yFormat={(y) => `${Math.round(y)}`}
            ariaLabel="Speed by distance"
            testId="trace-speed"
            {...sync}
          />
          <LineChart
            series={[
              {
                id: 'throttle',
                label: 'Throttle',
                color: 'var(--quick)',
                points: series(trace.throttle_pct),
              },
              {
                id: 'brake',
                label: 'Brake',
                color: 'var(--slow)',
                points: series(trace.brake_pct),
              },
            ]}
            height={130}
            yDomain={[0, 100]}
            yLabel="%"
            xFormat={(x) => `${Math.round(x)} m`}
            yFormat={(y) => `${Math.round(y)}`}
            ariaLabel="Throttle and brake by distance"
            testId="trace-pedals"
            {...sync}
          />
          <LineChart
            series={[
              {
                id: 'gear',
                label: 'Gear',
                color: 'var(--ink-2)',
                points: series(trace.gear),
                step: true,
              },
            ]}
            height={100}
            yLabel="gear"
            xFormat={(x) => `${Math.round(x)} m`}
            yFormat={(y) => `${Math.round(y)}`}
            ariaLabel="Gear by distance"
            testId="trace-gear"
            {...sync}
          />
          <LineChart
            series={[
              {
                id: 'lat',
                label: 'Lateral',
                color: 'var(--edge-glow)',
                points: series(trace.lateral_g),
              },
              {
                id: 'lon',
                label: 'Longitudinal',
                color: 'var(--warn)',
                points: series(trace.longitudinal_g),
                dashed: true,
              },
            ]}
            height={140}
            yLabel="g"
            xFormat={(x) => `${Math.round(x)} m`}
            yFormat={(y) => y.toFixed(1)}
            ariaLabel="Lateral and longitudinal g by distance"
            testId="trace-g"
            xLabel="Distance"
            {...sync}
          />
        </div>
      ) : (
        <p className="muted">This run has no detailed trace.</p>
      )}
      <div className="telemetry__corners" data-testid="corner-loss">
        <h3>
          Time per corner
          {tel.reference
            ? ` vs ${tel.reference.label} (${formatLapTime(tel.reference.best_lap_s)})`
            : ''}
        </h3>
        {corners.length === 0 ? (
          <p className="muted">No complete corner traversals on the best lap.</p>
        ) : corners.some((c) => c.time_lost_s !== undefined) ? (
          <DivergingBars
            bars={corners.map((c) => ({
              id: String(c.corner_id),
              label: `T${c.corner_id}`,
              value: c.time_lost_s ?? 0,
            }))}
            format={(v) => formatDelta(v, 2)}
            ariaLabel="Time lost or gained in each corner against the reference lap"
            posLabel="Slower than reference"
            negLabel="Faster than reference"
            height={190}
          />
        ) : (
          <p className="muted">The server has not filled in a reference for this run.</p>
        )}
        <table className="corner-table">
          <thead>
            <tr>
              <th scope="col">Corner</th>
              <th scope="col">Entry</th>
              <th scope="col">Min</th>
              <th scope="col">Exit</th>
              <th scope="col">Time</th>
              <th scope="col">Vs ref</th>
            </tr>
          </thead>
          <tbody>
            {corners.map((c) => (
              <tr key={c.corner_id}>
                <th scope="row">T{c.corner_id}</th>
                <td>{Math.round(c.entry_speed_kph)}</td>
                <td>{Math.round(c.min_speed_kph)}</td>
                <td>{Math.round(c.exit_speed_kph)}</td>
                <td>{c.time_s.toFixed(3)}</td>
                <td
                  className={
                    c.time_lost_s !== undefined ? (c.time_lost_s > 0 ? 'is-loss' : 'is-gain') : ''
                  }
                >
                  {c.time_lost_s !== undefined ? formatDelta(c.time_lost_s) : 'n/a'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function CallLog({ history, currentRun }: { history: BuildHistoryItem[]; currentRun: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="calllog"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      data-testid="call-log"
    >
      <summary>Full session log, {history.length} calls</summary>
      <ol>
        {history.map((h) => (
          <li
            key={h.seq}
            className={`${h.test_run_id === currentRun ? 'is-current' : ''}${!h.ok || h.valid === false ? ' is-bad' : ''}`}
          >
            <span className="calllog__seq">{h.seq}</span>
            <span className="calllog__tool mono">{h.tool}</span>
            <span className="calllog__what">
              {!h.ok ? (
                <>
                  <XCircle weight="fill" aria-hidden="true" /> {h.error ?? 'Rejected'}
                </>
              ) : h.valid === false ? (
                <>
                  <XCircle weight="fill" aria-hidden="true" /> Design rejected by the validator
                  {h.rejected_design !== undefined ? ' (not a valid design document)' : ''}
                </>
              ) : h.result ? (
                `Best lap ${formatLapTime(h.result.best_lap_s)}, ${h.result.status}`
              ) : h.valid === true ? (
                `Valid, ${h.cost_total ?? '?'} points`
              ) : (
                ''
              )}
            </span>
            <span className="calllog__at muted">{formatDateTime(h.at)}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
