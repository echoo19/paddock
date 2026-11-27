import { escapeUnsafe } from '@gt3/shared';
import { ArrowRight, Check, Timer, Wrench, XCircle } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePresence } from '../lib/presence';
import type { BuildHistoryItem, Replay } from '@gt3/shared';
import { CarPixel } from '../components/CarPixel';
import { LineChart } from '../components/charts';
import {
  AgentBadge,
  BenchmarkMark,
  EmptyState,
  ErrorState,
  LoadingBlock,
  Mark,
  Skeleton,
  StatusMark,
} from '../components/ui';
import { ConnectBlock } from '../components/ConnectBlock';
import { RunSummary } from '../components/RunSummary';
import { useLiveEvents, useResource } from '../data/hooks';
import { LOADS } from '../data/prefetch';
import type { SessionDetail, SessionSummary, TestRunDetail } from '../data/types';
import { LIVE_SESSION_ID } from '../data/fixture-source';
import {
  bestLapDelta,
  bestLapOf,
  comparableBest,
  comparableRuns,
  comparableTrend,
  isPersonalBestAt,
  runLabel,
} from '../lib/runs';
import { designDiff, designGroups } from '../lib/design';
import { formatLapTime, formatTimeOfDay } from '../lib/format';
import { Link, navigate } from '../lib/router';
import { liveryVars } from '../lib/livery';
import { NEUTRAL_LIVERY } from '../lib/palette';
import { RaceStage } from '../race/RaceStage';

type RunItem = BuildHistoryItem & {
  test_run_id: string;
  design: NonNullable<BuildHistoryItem['design']>;
};

function runsOf(log: BuildHistoryItem[]): RunItem[] {
  return log.filter(
    (h): h is RunItem => h.tool === 'run_test' && h.ok && !!h.test_run_id && !!h.design,
  );
}

export function WorkshopScreen({ session }: { session?: string | undefined }) {
  const sessions = useResource(LOADS.sessions.load, [], LOADS.sessions.key);
  useLiveEvents((e) => {
    if (e.type === 'session_started' || e.type === 'entry_submitted' || e.type === 'test_run')
      sessions.reload();
  });
  const list = sessions.status === 'ok' ? sessions.data : [];
  const selectedId = session ?? list.find((s) => s.status === 'active')?.id ?? list[0]?.id;

  return (
    <div className="page workshop" data-testid="screen-workshop">
      <header className="page-head">
        <h1>Workshop</h1>
      </header>
      {sessions.status === 'loading' ? (
        <LoadingBlock label="Loading sessions" rows={1} height={480} />
      ) : null}
      {sessions.status === 'error' ? (
        <ErrorState
          error={sessions.error}
          onRetry={sessions.reload}
          title="Sessions did not load"
        />
      ) : null}
      {sessions.status === 'ok' && list.length === 0 ? (
        <EmptyState icon={Wrench} title="No agent sessions yet">
          <ConnectBlock compact />
        </EmptyState>
      ) : null}
      {sessions.status === 'ok' && list.length > 0 ? (
        <div className={`workshop__layout${list.length > 1 ? '' : ' workshop__layout--single'}`}>
          {/* A rail only when there is a choice; one session takes the width. */}
          {list.length > 1 ? (
            <nav
              className="panel panel--flush sessions"
              aria-label="Sessions"
              data-testid="session-list"
            >
              {list.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`session-item${s.id === selectedId ? ' is-current' : ''}`}
                  onClick={() => navigate({ name: 'workshop', session: s.id })}
                  aria-current={s.id === selectedId ? 'true' : undefined}
                  data-testid="session-item"
                >
                  <span className="session-item__name">{sessionTitle(s)}</span>
                  {/* The open session's state is in its header, once. */}
                  {s.id === selectedId ? <span /> : <SessionStatus session={s} />}
                  <span className="session-item__meta">
                    <span>
                      <b>{s.test_runs_used}</b>
                      {s.test_budget !== null ? `/${s.test_budget}` : ''} runs
                    </span>
                    <span className="session-item__id">
                      {s.id === LIVE_SESSION_ID ? 'Replayed fixture' : s.id}
                    </span>
                  </span>
                </button>
              ))}
            </nav>
          ) : null}
          {selectedId ? (
            <SessionView
              id={selectedId}
              key={selectedId}
              listed={list.find((s) => s.id === selectedId)}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SessionView({ id, listed }: { id: string; listed: SessionSummary | undefined }) {
  const detail = useResource<SessionDetail>((d) => d.getSession(id), [id]);
  const [pinned, setPinned] = useState<string | null>(null);
  const [arrival, setArrival] = useState<string | null>(null);
  // Calls that arrived over the WebSocket since the session was loaded. The
  // session_call event carries the call record, so nothing is re-fetched.
  const [calls, setCalls] = useState<BuildHistoryItem[]>([]);
  useLiveEvents((e) => {
    if (e.type === 'session_call' && e.session_id === id) setCalls((c) => [...c, e.call]);
    if (e.type === 'session_started' && e.session.id === id) {
      setPinned(null);
      setCalls([]);
      detail.reload();
    }
    if (e.type === 'test_run' && e.session_id === id) setArrival(e.run.id);
  });
  const log = useMemo(
    () => (detail.status === 'ok' ? mergeCalls(detail.data.log, calls) : []),
    [detail.status, detail.data, calls],
  );
  // A session summary only changes with calls; keep its counters in step.
  const session = useMemo((): SessionSummary | null => {
    if (detail.status !== 'ok') return null;
    // The session list refreshes when an entry is submitted; its entry_id is
    // the one fact the open detail cannot work out from the calls.
    const base = {
      ...detail.data.session,
      entry_id: detail.data.session.entry_id ?? listed?.entry_id ?? null,
    };
    if (calls.length === 0) return base;
    const runs = log.filter((h) => h.tool === 'run_test' && h.ok && h.test_run_id).length;
    const last = log.at(-1);
    return {
      ...base,
      calls: log.length,
      test_runs_used: Math.max(base.test_runs_used, runs),
      last_call_at: last?.at ?? base.last_call_at,
      status: last?.tool === 'submit_entry' && last.ok ? 'submitted' : base.status,
    };
  }, [calls.length, detail.status, detail.data, log, listed?.entry_id]);
  useEffect(() => {
    if (!arrival) return;
    const t = setTimeout(() => setArrival(null), 2600);
    return () => clearTimeout(t);
  }, [arrival]);

  if (detail.status === 'loading')
    return <LoadingBlock label="Loading the session" rows={1} height={480} />;
  if (detail.status === 'error')
    return <ErrorState error={detail.error} onRetry={detail.reload} title="Session did not load" />;
  return (
    <SessionBody
      session={session ?? detail.data.session}
      log={log}
      pinned={pinned}
      setPinned={setPinned}
      arrival={arrival}
    />
  );
}

function SessionBody({
  session,
  log,
  pinned,
  setPinned,
  arrival,
}: {
  session: SessionSummary;
  log: BuildHistoryItem[];
  pinned: string | null;
  setPinned: (id: string | null) => void;
  arrival: string | null;
}) {
  const runs = useMemo(() => runsOf(log), [log]);
  const currentIndex = pinned ? runs.findIndex((r) => r.test_run_id === pinned) : runs.length - 1;
  const current = runs[currentIndex];
  const toast = usePresence<HTMLDivElement>(!!arrival && arrival === current?.test_run_id);
  const prev = runs[currentIndex - 1];
  const latestDesign = [...log].reverse().find((h) => h.design)?.design;
  const changes = current ? designDiff(prev?.design, current.design) : [];
  // The column is about the selected run; before the first run, the latest design tried.
  const shownDesign = current?.design ?? latestDesign;
  const color = shownDesign?.cosmetic?.primary_color ?? NEUTRAL_LIVERY;
  const trend = comparableTrend(runs, current);
  // Purple marks the fastest of the runs that compare with the selected one.
  const best = comparableBest(runs, current);
  // Only a run on the same track and distance compares.
  const delta =
    current && comparableRuns(prev, current)
      ? bestLapDelta(prev?.result, current.result)
      : undefined;
  const used = session.test_runs_used;
  const budget = session.test_budget;
  const feedRef = useRef<HTMLOListElement>(null);
  const currentRunId = current?.test_run_id ?? '';
  // The run's telemetry: its total time and any track-limits penalty.
  const runDetail = useResource<TestRunDetail>(
    (d) =>
      currentRunId ? d.getTestRun(currentRunId) : Promise.reject(new Error('No test run yet.')),
    [currentRunId],
  );
  return (
    <section
      className="session"
      data-testid="session-view"
      data-session-id={session.id}
      style={liveryVars(color)}
    >
      <header className="session__head">
        <div className="session__title">
          <h2>{sessionTitle(session)}</h2>
          <div className="ident-line">
            <SessionStatus session={session} showLabel />
            <AgentBadge agent={{ ...session.agent, verified: false }} />
            <BenchmarkMark entry={session} />
            {session.entry_id ? (
              <Link to={{ name: 'entry', id: session.entry_id }} className="ident__link">
                Open entry <ArrowRight aria-hidden="true" />
              </Link>
            ) : null}
          </div>
          <p className="facts session__pins" data-testid="session-pins">
            <span>{session.id}</span>
            <span>
              Sim <b>{session.sim_version || 'unknown'}</b>
            </span>
            <span>
              <b>{session.ruleset || 'unknown ruleset'}</b>
              {session.ruleset_hash ? (
                <>
                  {' '}
                  <code
                    className="mono session__hash"
                    title={`Ruleset content hash ${session.ruleset_hash}`}
                    data-testid="session-ruleset-hash"
                  >
                    {shortHash(session.ruleset_hash)}
                  </code>
                </>
              ) : null}
            </span>
            <span>{session.protocol || 'unknown protocol'}</span>
          </p>
        </div>
        <div className="budget" data-testid="budget-meter">
          <span className="budget__label">
            Test runs{' '}
            <b>
              {used}
              {budget !== null ? `/${budget}` : ''}
            </b>
            {budget === null ? <span className="budget__unit"> unlimited</span> : null}
          </span>
          {budget !== null ? (
            <span className="budget__cells" aria-hidden="true">
              {Array.from({ length: budget }, (_, i) => (
                <span key={i} className={i < used ? 'is-used' : ''} />
              ))}
            </span>
          ) : null}
        </div>
      </header>

      <div className="session__grid">
        <div className="session__replay">
          {current ? (
            <>
              <LiveReplay
                runId={current.test_run_id}
                key={current.test_run_id}
                title={`Run ${currentIndex + 1}`}
              />
              {toast.mounted ? (
                <div className="arrival" role="status" data-testid="run-arrival" {...toast.props}>
                  <b>Run {currentIndex + 1}</b> received
                  <span className="arrival__time">{runLabel(current.result)}</span>
                </div>
              ) : null}
            </>
          ) : (
            <div className="waiting" data-testid="waiting-for-run">
              <Timer className="state__glyph" aria-hidden="true" />
              <p className="state__title">Waiting for the first run</p>
            </div>
          )}
          <ol className="runs" aria-label="Test runs so far">
            {runs.map((r, i) => (
              <li key={r.test_run_id}>
                <button
                  type="button"
                  className={`run${i === currentIndex ? ' is-current' : ''}${best !== null && comparableRuns(r, current) && bestLapOf(r.result) === best ? ' is-best' : ''}${bestLapOf(r.result) === null ? ' is-nolap' : ''}`}
                  onClick={() => setPinned(i === runs.length - 1 ? null : r.test_run_id)}
                  aria-current={i === currentIndex ? 'step' : undefined}
                >
                  <span className="run__n">{i + 1}</span>
                  <span className="run__time">{runLabel(r.result)}</span>
                </button>
              </li>
            ))}
            {pinned ? (
              <li>
                <button type="button" className="btn btn--sm" onClick={() => setPinned(null)}>
                  Follow live
                </button>
              </li>
            ) : null}
          </ol>
          <section className="panel feed" aria-label="Session calls">
            <header className="panel__head">
              <h3 className="panel__title">Calls</h3>
              <span className="facts">
                <span>
                  <b>{log.length}</b> total
                </span>
              </span>
            </header>
            <ol ref={feedRef} data-testid="call-feed">
              {[...log]
                .reverse()
                .slice(0, 12)
                .map((h) => (
                  <li key={h.seq} className={!h.ok || h.valid === false ? 'is-bad' : ''}>
                    {!h.ok || h.valid === false ? (
                      <Mark icon={XCircle} label="Rejected" tone="danger" />
                    ) : (
                      <Mark icon={Check} label="OK" tone="muted" />
                    )}
                    <span className="feed__tool">{h.tool}</span>
                    <span className="feed__what">
                      {h.result
                        ? h.result.best_lap_s !== undefined
                          ? `best lap ${formatLapTime(h.result.best_lap_s)}`
                          : `${h.result.status}, no completed lap`
                        : h.valid === false
                          ? 'design rejected'
                          : h.valid
                            ? `valid, ${h.cost_total ?? '?'} points`
                            : (h.error ?? '')}
                    </span>
                    <span className="feed__at">{formatTimeOfDay(h.at)}</span>
                  </li>
                ))}
            </ol>
          </section>
        </div>

        <aside className="panel side">
          {current ? (
            <RunSummary
              result={current.result}
              telemetry={runDetail.status === 'ok' ? runDetail.data.telemetry : undefined}
              isPersonalBest={isPersonalBestAt(runs, currentIndex)}
              delta={delta}
              prevRun={currentIndex}
              trackId={current.track_id}
              laps={current.laps}
              seed={current.seed}
            />
          ) : null}
          <section className="side__section changes" data-testid="workshop-changes">
            <h3 className="subhead">
              {current && currentIndex > 0 ? `Changed for run ${currentIndex + 1}` : 'Changes'}
            </h3>
            {!current || currentIndex === 0 ? (
              <p className="side__none">Nothing to compare yet</p>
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
            {runs.length > 0 ? (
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
                height={168}
                discreteX
                selectedX={currentIndex + 1}
                onSelectX={(x) =>
                  setPinned(x === runs.length ? null : (runs[x - 1]?.test_run_id ?? null))
                }
                xFormat={(x) => `${x}`}
                yFormat={(y) => y.toFixed(3)}
                exactYTicks
                ariaLabel="Best lap time for each test run so far"
                testId="workshop-trend"
                xLabel="Run"
                yLabel="s"
              />
            ) : (
              <p className="side__none">No runs yet</p>
            )}
          </section>
          <section className="side__section latest">
            <h3 className="subhead">
              {current ? `Setup for run ${currentIndex + 1}` : 'Latest design'}
            </h3>
            {shownDesign ? (
              <>
                <div className="latest__bay" style={liveryVars(color)}>
                  <CarPixel design={shownDesign} span={5.6} className="latest__car" />
                </div>
                <dl className="kv">
                  {designGroups(shownDesign)
                    .flatMap((g) => g.rows)
                    .map((r) => (
                      <div key={r.path}>
                        <dt>{r.label}</dt>
                        <dd>{r.value}</dd>
                      </div>
                    ))}
                </dl>
              </>
            ) : (
              <Skeleton height={120} />
            )}
          </section>
        </aside>
      </div>
    </section>
  );
}

function LiveReplay({ runId, title }: { runId: string; title: string }) {
  const replay = useResource<Replay>((d) => d.getTestRunReplay(runId), [runId], undefined, {
    immutable: true,
  });
  if (replay.status === 'loading') return <Skeleton height="100%" className="replay-skeleton" />;
  if (replay.status === 'error')
    return (
      <ErrorState error={replay.error} onRetry={replay.reload} title="Test lap did not load" />
    );
  return (
    <RaceStage
      replay={replay.data}
      variant="compact"
      testHooks
      keyboard
      initialSpeed={4}
      title={title}
    />
  );
}

/** Calls from the WebSocket appended to a loaded log, skipping any the log already has. */
export function mergeCalls(log: BuildHistoryItem[], calls: BuildHistoryItem[]): BuildHistoryItem[] {
  const last = log.at(-1)?.seq ?? 0;
  const seen = new Set(log.map((h) => h.seq));
  const extra: BuildHistoryItem[] = [];
  for (const c of calls) {
    if (c.seq > last && !seen.has(c.seq)) {
      seen.add(c.seq);
      extra.push(c);
    }
  }
  return extra.length ? [...log, ...extra.sort((a, b) => a.seq - b.seq)] : log;
}

export function sessionTitle(s: Pick<SessionSummary, 'agent'>): string {
  return `${escapeUnsafe(s.agent.model)} in ${escapeUnsafe(s.agent.harness)}`;
}

function SessionStatus({
  session,
  showLabel = false,
}: {
  session: SessionSummary;
  showLabel?: boolean;
}) {
  if (session.status === 'active') return <StatusMark status="live" label="Live" showLabel />;
  if (session.status === 'expired') {
    return (
      <StatusMark
        status="caution"
        label={`Expired${session.closed_reason ? `: ${session.closed_reason}` : ''}`}
        title={session.closed_reason ?? 'The server changed since this session began.'}
        showLabel={showLabel}
      />
    );
  }
  return <StatusMark status="done" label="Submitted" showLabel={showLabel} />;
}

/** The first 12 hex digits of a content hash, enough to tell two apart at a glance. */
function shortHash(hash: string): string {
  return hash.slice(0, 12);
}
