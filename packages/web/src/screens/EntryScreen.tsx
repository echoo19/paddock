import { escapeUnsafe, sessionModeOf } from '@gt3/shared';
import {
  ArrowRight,
  CaretLeft,
  CaretRight,
  DownloadSimple,
  Flag,
  WarningDiamond,
  XCircle,
} from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import type {
  BuildHistoryItem,
  Entry,
  Replay,
  Ruleset,
  Telemetry,
  Verification,
} from '@gt3/shared';
import { CarPixel } from '../components/CarPixel';
import { DivergingBars, LineChart } from '../components/charts';
import {
  AgentBadge,
  ArchivedMark,
  BaselineTag,
  BenchmarkMark,
  EmptyState,
  ErrorState,
  LoadingBlock,
  Skeleton,
} from '../components/ui';
import { useData, useLiveEvents, useResource, type Resource } from '../data/hooks';
import { LOADS } from '../data/prefetch';
import { RunSummary } from '../components/RunSummary';
import { bestLapOn, known, type EntryStats, type TestRunDetail } from '../data/types';
import {
  bestLapDelta,
  bestLapOf,
  comparableRuns,
  comparableTrend,
  isPersonalBestAt,
  runLabel,
} from '../lib/runs';
import { costBreakdown, designDiff, designGroups } from '../lib/design';
import {
  formatClock,
  formatDateTime,
  formatDelta,
  formatLapTime,
  formatPenalty,
  titleCase,
} from '../lib/format';
import { Link, navigate, type EntryTab } from '../lib/router';
import { AuditTab } from './AuditTab';
import { liveryVars } from '../lib/livery';
import { NEUTRAL_LIVERY } from '../lib/palette';
import { RaceStage } from '../race/RaceStage';

/** Test runs that produced a result, in the order the agent tried them. */
export function testRuns(entry: Entry): (BuildHistoryItem & { test_run_id: string })[] {
  return entry.build_history.filter(
    (h): h is BuildHistoryItem & { test_run_id: string } =>
      h.tool === 'run_test' && h.ok && !!h.test_run_id && !!h.design,
  );
}

export function EntryScreen({
  id,
  run,
  tab = 'build',
  claim,
}: {
  id: string;
  run?: string | undefined;
  tab?: EntryTab | undefined;
  claim?: number | undefined;
}) {
  const detail = useResource(LOADS.entry(id).load, [id], LOADS.entry(id).key);
  useLiveEvents((e) => {
    if (e.type !== 'entry_updated' || e.entry.id !== id) return;
    const s = e.entry;
    detail.mutate((d) => ({
      ...d,
      stats: s.stats,
      archived: s.archived,
      verification: s.verification,
      trusted_baseline: s.trusted_baseline,
    }));
  });
  const rules = useResource(LOADS.rules.load, [], LOADS.rules.key);

  if (detail.status === 'loading') {
    return (
      <div className="page" data-testid="screen-entry" data-state="loading">
        <LoadingBlock label="Loading the entry" rows={1} height={200} />
        <div className="loading-block loading-block--split" aria-hidden="true">
          <Skeleton height={420} />
          <Skeleton height={420} />
        </div>
      </div>
    );
  }
  if (detail.status === 'error') {
    return (
      <div className="page" data-testid="screen-entry" data-state="error">
        <ErrorState error={detail.error} onRetry={detail.reload} title="Entry did not load" />
      </div>
    );
  }
  const { entry, stats, archived, verification = 'self_declared' } = detail.data;
  return (
    <div
      className="page entry"
      data-testid="screen-entry"
      data-state="ready"
      style={liveryVars(entry.design.cosmetic?.primary_color ?? NEUTRAL_LIVERY)}
    >
      <EntryHeader entry={entry} archived={archived} stats={stats} verification={verification} />
      <EntryTabs entry={entry} tab={tab} />
      {tab === 'audit' ? (
        <div role="tabpanel" id="entry-tab-audit" aria-labelledby="entry-tab-audit-btn">
          <AuditTab entry={entry} claim={claim} />
        </div>
      ) : (
        <div role="tabpanel" id="entry-tab-build" aria-labelledby="entry-tab-build-btn">
          <BuildTab
            entry={entry}
            run={run}
            ruleset={rules.status === 'ok' ? rules.data.ruleset : undefined}
          />
        </div>
      )}
    </div>
  );
}

const TABS: { tab: EntryTab; label: string }[] = [
  { tab: 'build', label: 'Build' },
  { tab: 'audit', label: 'Inspection' },
];

/** Entry detail's two views. The selected tab is in the address, so it survives a reload. */
function EntryTabs({ entry, tab }: { entry: Entry; tab: EntryTab }) {
  return (
    <div className="tabs" role="tablist" aria-label="Entry" data-testid="entry-tabs">
      {TABS.map((t) => (
        <button
          key={t.tab}
          type="button"
          role="tab"
          id={`entry-tab-${t.tab}-btn`}
          className="tabs__tab"
          aria-selected={tab === t.tab}
          aria-controls={`entry-tab-${t.tab}`}
          data-testid={`entry-tab-${t.tab}`}
          onClick={() =>
            navigate({
              name: 'entry',
              id: entry.id,
              ...(t.tab === 'audit' ? { tab: 'audit' } : {}),
            })
          }
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

function BuildTab({
  entry,
  run,
  ruleset,
}: {
  entry: Entry;
  run: string | undefined;
  ruleset: Ruleset | undefined;
}) {
  return (
    <>
      <div className="entry__top">
        <DesignPanel entry={entry} />
        <section className="panel notes" aria-labelledby="notes-h">
          <header className="panel__head">
            <h2 id="notes-h" className="panel__title">
              Design notes
            </h2>
          </header>
          {entry.notes ? (
            <blockquote className="notes__text">{escapeUnsafe(entry.notes, true)}</blockquote>
          ) : (
            <p className="notes__none">No notes</p>
          )}
          <dl className="facts-grid">
            <div>
              <dt>Mode</dt>
              <dd>{sessionModeOf(entry.mode) === 'study' ? 'Study' : 'Free play'}</dd>
            </div>
            <div>
              <dt>Test runs</dt>
              <dd>
                {entry.test_runs_used ?? testRuns(entry).length}
                {entry.test_budget !== undefined ? ` / ${entry.test_budget}` : ''}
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
      <BudgetPanel entry={entry} ruleset={ruleset} />
      <BuildHistory entry={entry} run={run} />
    </>
  );
}

function EntryHeader({
  entry,
  archived,
  stats,
  verification,
}: {
  entry: Entry;
  archived: boolean;
  stats: EntryStats;
  verification: Verification;
}) {
  const ds = useData();
  const exportIt = async () => {
    const data = await ds.exportEntry(entry.id);
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `${entry.id}.gt3-entry.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const best = bestLapOn(stats);
  return (
    <header className="entry-head">
      <div className="entry-head__bay">
        <CarPixel design={entry.design} span={5.6} />
      </div>
      <div className="entry-head__main">
        <nav className="crumbs" aria-label="Breadcrumb">
          <Link to={{ name: 'garage' }} className="crumbs__link">
            Garage
          </Link>
          <span className="crumbs__sep" aria-hidden="true">
            /
          </span>
        </nav>
        <div className="entry-head__identity">
          <h1 className="entry-head__title">
            {entry.design.cosmetic?.number !== undefined ? (
              <span className="entry-head__number">{entry.design.cosmetic.number}</span>
            ) : null}
            <span className="livery livery--lg" aria-hidden="true" />
            <span className="entry-head__name">{escapeUnsafe(entry.name)}</span>
          </h1>
          <span className="entry-head__body" data-testid="entry-body-style">
            {titleCase(entry.design.cosmetic?.body_style ?? 'coupe')}
          </span>
        </div>
        <div className="ident-line">
          {entry.kind === 'baseline' && entry.baseline ? (
            <BaselineTag kind={entry.baseline} />
          ) : null}
          <AgentBadge agent={entry.agent} />
          <BenchmarkMark entry={{ mode: sessionModeOf(entry.mode), verification }} />
          {archived ? <ArchivedMark /> : null}
        </div>
      </div>
      <dl className="entry-head__figures">
        <div className="entry-head__lap">
          <dt>Best lap{best ? `, ${best.track_id}` : ''}</dt>
          <dd className={best ? undefined : 'is-none'}>
            {best ? formatLapTime(best.best_lap_s) : 'No lap yet'}
          </dd>
        </div>
        <div className="entry-head__rating">
          <dt>Race rating</dt>
          <dd className={known(stats.race_rating) ? undefined : 'is-none'}>
            {known(stats.race_rating) ? Math.round(stats.race_rating) : 'Unrated'}
          </dd>
        </div>
      </dl>
      <div className="entry-head__actions">
        <button
          type="button"
          className="btn"
          onClick={() => void exportIt()}
          data-testid="entry-export"
        >
          <DownloadSimple aria-hidden="true" /> Export
        </button>
      </div>
    </header>
  );
}

function DesignPanel({ entry }: { entry: Entry }) {
  const groups = designGroups(entry.design);
  return (
    <section className="panel design" aria-labelledby="design-h" data-testid="entry-design">
      <header className="panel__head">
        <h2 id="design-h" className="panel__title">
          Design
        </h2>
      </header>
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
    </section>
  );
}

/** What the design spends of the budget, by item, from the ruleset's cost table. */
function BudgetPanel({ entry, ruleset }: { entry: Entry; ruleset: Ruleset | undefined }) {
  const cost = ruleset ? costBreakdown(entry.design, ruleset) : null;
  const maxLine = cost ? Math.max(...cost.lines.map((l) => l.points), 1) : 1;
  return (
    <section className="panel cost" data-testid="entry-cost" aria-labelledby="cost-h">
      <header className="panel__head cost__head">
        <h2 id="cost-h" className="panel__title">
          Budget
        </h2>
        {cost ? (
          <span className="cost__total">
            <b>{cost.total}</b> / {cost.cap} points
          </span>
        ) : null}
      </header>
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
                <span className="cost__choice">{l.choice}</span>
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
    </section>
  );
}

function BuildHistory({ entry, run }: { entry: Entry; run: string | undefined }) {
  const runs = useMemo(() => testRuns(entry), [entry]);
  const rejected = entry.build_history.filter((h) => !h.ok || h.valid === false);
  const initial = Math.max(0, run ? runs.findIndex((r) => r.test_run_id === run) : runs.length - 1);
  const [index, setIndex] = useState(initial);
  const current = runs[index];
  // One fetch serves the run summary's totals and the telemetry panel.
  const currentRunId = current?.test_run_id ?? '';
  const runDetail = useResource<TestRunDetail>(
    (d) =>
      currentRunId
        ? d.getTestRun(currentRunId)
        : Promise.reject(new Error('No test run selected.')),
    [currentRunId],
  );

  const select = (i: number) => {
    const next = Math.max(0, Math.min(runs.length - 1, i));
    setIndex(next);
    const r = runs[next];
    if (r) navigate({ name: 'entry', id: entry.id, run: r.test_run_id }, { replace: true });
  };

  if (runs.length === 0 || !current) {
    return (
      <section className="section history" data-testid="build-history">
        <h2 className="section-title">Build history</h2>
        <EmptyState icon={Flag} title="No test runs" />
      </section>
    );
  }

  const prev = runs[index - 1];
  const changes = designDiff(prev?.design, current.design!);
  const trend = comparableTrend(runs, current);
  const isPersonalBest = isPersonalBestAt(runs, index);
  // Only a run on the same track and distance compares.
  const delta = comparableRuns(prev, current)
    ? bestLapDelta(prev?.result, current.result)
    : undefined;

  return (
    <section className="section history" data-testid="build-history" aria-labelledby="history-h">
      <header className="section-head">
        <h2 id="history-h" className="section-title">
          Build history
        </h2>
        <span className="facts">
          <span>
            <b>{runs.length}</b> {runs.length === 1 ? 'run' : 'runs'}
          </span>
          {rejected.length > 0 ? (
            <span>
              <b>{rejected.length}</b> rejected
            </span>
          ) : null}
        </span>
        <div className="stepper" data-testid="history-stepper">
          <button
            type="button"
            className="icon-btn"
            onClick={() => select(index - 1)}
            disabled={index === 0}
            aria-label="Previous test run"
            title="Previous run"
            data-testid="history-prev"
          >
            <CaretLeft aria-hidden="true" />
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
            title="Next run"
            data-testid="history-next"
          >
            <CaretRight aria-hidden="true" />
          </button>
        </div>
      </header>

      <ol className="runs" aria-label="Test runs">
        {runs.map((r, i) => (
          <li key={r.test_run_id}>
            <button
              type="button"
              className={`run${i === index ? ' is-current' : ''}${bestLapOf(r.result) === null ? ' is-nolap' : ''}`}
              onClick={() => select(i)}
              aria-current={i === index ? 'step' : undefined}
              data-testid="history-step"
            >
              <span className="run__n">{i + 1}</span>
              <span className="run__time">{runLabel(r.result)}</span>
            </button>
          </li>
        ))}
      </ol>

      <div className="history__body">
        <div className="history__replay">
          <RunReplay runId={current.test_run_id} key={current.test_run_id} />
        </div>
        <aside className="panel side">
          <RunSummary
            result={current.result}
            telemetry={runDetail.status === 'ok' ? runDetail.data.telemetry : undefined}
            isPersonalBest={isPersonalBest}
            delta={delta}
            prevRun={index}
            trackId={current.track_id}
            laps={current.laps}
            seed={current.seed}
          />
          <section className="side__section changes" data-testid="history-changes">
            <h3 className="subhead">
              {index === 0 ? 'Starting design' : `Changed from run ${index}`}
            </h3>
            {index === 0 ? (
              <p className="side__none">First design tested</p>
            ) : changes.length === 0 ? (
              <p className="side__none">No changes</p>
            ) : (
              <ul className="changes__list">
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
          </section>
          <section className="side__section">
            <h3 className="subhead">
              Best lap by run
              {current ? (
                <span className="subhead__fact" data-testid="trend-scope">
                  {current.track_id}, {current.laps ?? 3} laps
                </span>
              ) : null}
            </h3>
            <LineChart
              series={[
                {
                  id: 'best',
                  label: 'Best lap',
                  color: 'var(--series-1)',
                  points: trend,
                  dots: true,
                },
              ]}
              height={176}
              discreteX
              selectedX={index + 1}
              onSelectX={(x) => select(x - 1)}
              xFormat={(x) => `${x}`}
              yFormat={(y) => y.toFixed(3)}
              exactYTicks
              ariaLabel="Best lap time for each test run"
              testId="lap-trend"
              xLabel="Run"
              yLabel="s"
            />
          </section>
        </aside>
      </div>

      <RunTelemetry res={runDetail} />

      <CallLog history={entry.build_history} currentRun={current.test_run_id} />
    </section>
  );
}

function RunReplay({ runId }: { runId: string }) {
  const replay = useResource<Replay>((d) => d.getTestRunReplay(runId), [runId], undefined, {
    immutable: true,
  });
  if (replay.status === 'loading') return <Skeleton height="100%" className="replay-skeleton" />;
  if (replay.status === 'error')
    return <ErrorState error={replay.error} onRetry={replay.reload} title="Replay did not load" />;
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

function RunTelemetry({ res }: { res: Resource<TestRunDetail> }) {
  const [hover, setHover] = useState<number | null>(null);
  if (res.status === 'loading')
    return <LoadingBlock label="Loading telemetry" rows={1} height={560} />;
  if (res.status === 'error')
    return <ErrorState error={res.error} onRetry={res.reload} title="Telemetry did not load" />;
  const tel = res.data.telemetry;
  const trace = tel.trace;
  const dist = (i: number) => i * (trace?.ds_m ?? 1);
  const series = (arr: number[] | undefined) =>
    (arr ?? []).map((v, i) => [dist(i), v] as [number, number]);
  const corners = tel.corners;
  const sync = { hoverX: hover, onHoverX: setHover };
  return (
    <section className="panel telemetry" data-testid="run-telemetry" aria-labelledby="tel-h">
      <header className="panel__head telemetry__head">
        <h3 id="tel-h" className="panel__title">
          Telemetry{trace ? `, lap ${trace.lap}` : ''}
        </h3>
        <dl className="figures figures--inline">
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
            series={[
              {
                id: 'speed',
                label: 'Speed',
                color: 'var(--series-1)',
                points: series(trace.speed_kph),
              },
            ]}
            height={170}
            yLabel="km/h"
            xFormat={(x) => `${Math.round(x)} m`}
            yFormat={(y) => `${Math.round(y)}`}
            ariaLabel="Speed by distance"
            testId="trace-speed"
            xTicks={false}
            {...sync}
          />
          <LineChart
            series={[
              {
                id: 'throttle',
                label: 'Throttle',
                color: 'var(--series-1)',
                points: series(trace.throttle_pct),
              },
              {
                id: 'brake',
                label: 'Brake',
                color: 'var(--series-2)',
                points: series(trace.brake_pct),
              },
            ]}
            height={110}
            yDomain={[0, 100]}
            yLabel="%"
            xFormat={(x) => `${Math.round(x)} m`}
            yFormat={(y) => `${Math.round(y)}`}
            ariaLabel="Throttle and brake by distance"
            testId="trace-pedals"
            xTicks={false}
            {...sync}
          />
          <LineChart
            series={[
              {
                id: 'gear',
                label: 'Gear',
                color: 'var(--series-1)',
                points: series(trace.gear),
                step: true,
              },
            ]}
            height={84}
            yLabel="gear"
            xFormat={(x) => `${Math.round(x)} m`}
            yFormat={(y) => `${Math.round(y)}`}
            ariaLabel="Gear by distance"
            testId="trace-gear"
            xTicks={false}
            {...sync}
          />
          <LineChart
            series={[
              {
                id: 'lat',
                label: 'Lateral',
                color: 'var(--series-1)',
                points: series(trace.lateral_g),
              },
              {
                id: 'lon',
                label: 'Longitudinal',
                color: 'var(--series-2)',
                points: series(trace.longitudinal_g),
                dashed: true,
              },
            ]}
            height={160}
            yLabel="g"
            xFormat={(x) => `${Math.round(x)} m`}
            yFormat={(y) => y.toFixed(2)}
            exactYTicks
            ariaLabel="Lateral and longitudinal g by distance"
            testId="trace-g"
            xLabel="Distance"
            {...sync}
          />
        </div>
      ) : (
        <p className="side__none">No detailed trace</p>
      )}
      <LapsAndIncidents telemetry={tel} />
      <div className="telemetry__corners" data-testid="corner-loss">
        <h3 className="subhead telemetry__corners-head">
          Time per corner
          {tel.reference ? (
            <span className="facts">
              <span>vs {tel.reference.label}</span>
              <span>
                <b>{formatLapTime(tel.reference.best_lap_s)}</b>
              </span>
            </span>
          ) : null}
        </h3>
        {corners.length === 0 ? (
          <p className="side__none">No complete corners</p>
        ) : corners.some((c) => c.time_lost_s !== undefined) ? (
          <DivergingBars
            bars={corners.map((c) => ({
              id: String(c.corner_id),
              label: `T${c.corner_id}`,
              value: c.time_lost_s ?? 0,
            }))}
            format={(v) => formatDelta(v, 2)}
            ariaLabel="Time lost or gained in each corner against the reference lap"
            posLabel="Slower"
            negLabel="Faster"
            height={190}
          />
        ) : (
          <p className="side__none">No reference yet</p>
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
                <td className={c.time_lost_s !== undefined && c.time_lost_s > 0 ? 'is-loss' : ''}>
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

const INCIDENT_LABEL: Record<Telemetry['incidents'][number]['type'], string> = {
  off_track: 'Off track',
  track_limits: 'Track limits',
  spin: 'Spin',
  lockup: 'Lockup',
  wheelspin: 'Wheelspin',
  contact: 'Contact',
  stall: 'Stall',
};

/**
 * Every lap with its sectors and any track-limits penalty (time on track and
 * penalty kept apart, as the simulator reports them), and every incident.
 */
function LapsAndIncidents({ telemetry: tel }: { telemetry: Telemetry }) {
  const penalties = tel.laps.some((l) => (l.penalty_s ?? 0) > 0);
  return (
    <div className="telemetry__laps">
      <div>
        <h3 className="subhead">Laps</h3>
        <table className="corner-table" data-testid="lap-table">
          <thead>
            <tr>
              <th scope="col">Lap</th>
              <th scope="col">S1</th>
              <th scope="col">S2</th>
              <th scope="col">S3</th>
              <th scope="col">Time</th>
              {penalties ? <th scope="col">Penalty</th> : null}
              <th scope="col">Top</th>
            </tr>
          </thead>
          <tbody>
            {tel.laps.map((l) => (
              <tr key={l.lap}>
                <th scope="row">L{l.lap}</th>
                {l.sectors_s.map((x, i) => (
                  <td key={i}>{x.toFixed(3)}</td>
                ))}
                <td>
                  <b className="corner-table__strong">{formatLapTime(l.time_s)}</b>
                </td>
                {penalties ? (
                  <td className={(l.penalty_s ?? 0) > 0 ? 'is-loss' : ''}>
                    {(l.penalty_s ?? 0) > 0 ? formatPenalty(l.penalty_s ?? 0) : ''}
                  </td>
                ) : null}
                <td>{Math.round(l.top_speed_kph)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <h3 className="subhead">Incidents</h3>
        {tel.incidents.length === 0 ? (
          <p className="side__none">None</p>
        ) : (
          <ul className="incidents" data-testid="incident-list">
            {tel.incidents.map((x, i) => (
              <li key={i} data-type={x.type}>
                <span
                  className={`incidents__type${x.type === 'track_limits' ? ' is-caution' : ''}`}
                >
                  {x.type === 'track_limits' ? <WarningDiamond aria-hidden="true" /> : null}
                  {INCIDENT_LABEL[x.type] ?? x.type}
                </span>
                <span className="incidents__where">
                  L{x.lap} <b>{Math.round(x.s_m)} m</b>
                </span>
                <span className="incidents__at">{formatClock(x.t_s)}</span>
                {x.detail ? <span className="incidents__detail">{x.detail}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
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
      <summary>
        Session log <span className="calllog__count">{history.length} calls</span>
      </summary>
      <ol>
        {history.map((h) => (
          <li
            key={h.seq}
            className={`${h.test_run_id === currentRun ? 'is-current' : ''}${!h.ok || h.valid === false ? ' is-bad' : ''}`}
          >
            <span className="calllog__seq">{h.seq}</span>
            <span className="calllog__tool">{h.tool}</span>
            <span className="calllog__what">
              {!h.ok ? (
                <>
                  <XCircle className="is-danger" aria-hidden="true" /> {h.error ?? 'Rejected'}
                </>
              ) : h.valid === false ? (
                <>
                  <XCircle className="is-danger" aria-hidden="true" /> Design rejected
                  {h.rejected_design !== undefined ? ', not a valid design document' : ''}
                </>
              ) : h.result ? (
                `Best lap ${formatLapTime(h.result.best_lap_s)}, ${h.result.status}`
              ) : h.valid === true ? (
                `Valid, ${h.cost_total ?? '?'} points`
              ) : (
                ''
              )}
            </span>
            <span className="calllog__at">{formatDateTime(h.at)}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
