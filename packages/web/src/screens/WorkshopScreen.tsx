import { ArrowRight, CheckCircle, XCircle } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BuildHistoryItem, Replay } from '@paddock/shared';
import { CarSvg } from '../components/CarSvg';
import { LineChart } from '../components/charts';
import {
  AgentBadge,
  ConnectBlock,
  EmptyState,
  ErrorState,
  LoadingBlock,
  Skeleton,
} from '../components/ui';
import { useData, useLiveEvents, useResource } from '../data/hooks';
import type { SessionDetail, SessionSummary } from '../data/types';
import { designDiff, designGroups } from '../lib/design';
import { formatDelta, formatLapTime, formatTimeOfDay } from '../lib/format';
import { Link, navigate } from '../lib/router';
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
  const ds = useData();
  const sessions = useResource((d) => d.listSessions(), []);
  useLiveEvents((e) => {
    if (e.type === 'session_started' || e.type === 'entry_submitted' || e.type === 'test_run')
      sessions.reload();
  });
  const list = sessions.status === 'ok' ? sessions.data : [];
  const selectedId = session ?? list.find((s) => s.status === 'active')?.id ?? list[0]?.id;

  return (
    <div className="page workshop" data-testid="screen-workshop">
      <header className="page-head">
        <div>
          <h1>Live workshop</h1>
          <p>
            Each test lap plays as soon as the agent runs it, next to the design it tried and how
            its lap times are trending.
          </p>
        </div>
      </header>
      {sessions.status === 'loading' ? (
        <LoadingBlock label="Loading sessions" rows={1} height={420} />
      ) : null}
      {sessions.status === 'error' ? (
        <ErrorState
          error={sessions.error}
          onRetry={sessions.reload}
          title="Sessions could not be loaded"
        />
      ) : null}
      {sessions.status === 'ok' && list.length === 0 ? (
        <EmptyState title="No agent sessions yet">
          <p>When an agent connects and starts testing, its laps appear here live.</p>
          <ConnectBlock mcpUrl={ds.mcpUrl} compact />
        </EmptyState>
      ) : null}
      {sessions.status === 'ok' && list.length > 0 ? (
        <div className="workshop__layout">
          <nav className="sessions" aria-label="Sessions" data-testid="session-list">
            {list.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`session-item${s.id === selectedId ? ' is-current' : ''}`}
                onClick={() => navigate({ name: 'workshop', session: s.id })}
                aria-current={s.id === selectedId ? 'true' : undefined}
                data-testid="session-item"
              >
                <span className="session-item__top">
                  <span className="session-item__name">{s.name ?? s.id}</span>
                  {s.status === 'active' ? (
                    <span className="live-tag">Live</span>
                  ) : (
                    <span className="tag">{s.status === 'submitted' ? 'Submitted' : 'Ended'}</span>
                  )}
                </span>
                <span className="session-item__meta">
                  {s.agent.model} in {s.agent.harness}
                </span>
                <span className="session-item__meta muted">
                  {s.test_runs_used}
                  {s.test_budget !== undefined ? ` of ${s.test_budget}` : ''} test runs
                </span>
              </button>
            ))}
          </nav>
          {selectedId ? <SessionView id={selectedId} key={selectedId} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function SessionView({ id }: { id: string }) {
  const detail = useResource<SessionDetail>((d) => d.getSession(id), [id]);
  const [pinned, setPinned] = useState<string | null>(null);
  const [arrival, setArrival] = useState<string | null>(null);
  useLiveEvents((e) => {
    if ((e.type === 'session_call' || e.type === 'test_run') && e.session_id === id)
      detail.reload();
    if (e.type === 'session_started' && e.session.id === id) {
      setPinned(null);
      detail.reload();
    }
    if (e.type === 'test_run' && e.session_id === id) setArrival(e.run.id);
  });
  useEffect(() => {
    if (!arrival) return;
    const t = setTimeout(() => setArrival(null), 2600);
    return () => clearTimeout(t);
  }, [arrival]);

  if (detail.status === 'loading')
    return <LoadingBlock label="Loading the session" rows={1} height={420} />;
  if (detail.status === 'error')
    return (
      <ErrorState
        error={detail.error}
        onRetry={detail.reload}
        title="This session could not be loaded"
      />
    );
  return (
    <SessionBody
      session={detail.data.session}
      log={detail.data.log}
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
  const prev = runs[currentIndex - 1];
  const latestDesign = [...log].reverse().find((h) => h.design)?.design;
  const changes = current ? designDiff(prev?.design, current.design) : [];
  const color = latestDesign?.cosmetic?.primary_color ?? '#94a3b8';
  const trend = runs.map(
    (r, i) => [i + 1, r.result?.best_lap_s ?? r.result?.total_time_s ?? 0] as [number, number],
  );
  const best = Math.min(...runs.map((r) => r.result?.best_lap_s ?? Infinity));
  const used = session.test_runs_used;
  const budget = session.test_budget;
  const feedRef = useRef<HTMLOListElement>(null);

  return (
    <section
      className="session"
      data-testid="session-view"
      data-session-id={session.id}
      style={{ ['--car' as string]: color }}
    >
      <header className="session__head">
        <div className="session__title">
          <h2>{session.name ?? session.id}</h2>
          <div className="session__tags">
            {session.status === 'active' ? <span className="live-tag">Live</span> : null}
            <AgentBadge agent={session.agent} />
            <span className="tag">{session.mode === 'benchmark' ? 'Benchmark' : 'Free play'}</span>
            {session.entry_id ? (
              <Link to={{ name: 'entry', id: session.entry_id }} className="btn btn--sm btn--ghost">
                Open entry <ArrowRight weight="bold" />
              </Link>
            ) : null}
          </div>
        </div>
        <div className="budget" data-testid="budget-meter">
          <span className="budget__label">
            Test budget{' '}
            <strong>
              {used}
              {budget !== undefined ? ` of ${budget}` : ''}
            </strong>
            {budget === undefined ? <span className="muted"> (free play, unlimited)</span> : null}
          </span>
          {budget !== undefined ? (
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
              {arrival && arrival === current.test_run_id ? (
                <div className="arrival" role="status" data-testid="run-arrival">
                  New test lap: run {currentIndex + 1}, best{' '}
                  {formatLapTime(current.result?.best_lap_s)}
                </div>
              ) : null}
            </>
          ) : (
            <div className="waiting" data-testid="waiting-for-run">
              <p>Waiting for the first test run.</p>
              <p className="muted">The agent is reading the rules and checking designs.</p>
            </div>
          )}
          <ol className="history__strip history__strip--tight" aria-label="Test runs so far">
            {runs.map((r, i) => (
              <li key={r.test_run_id}>
                <button
                  type="button"
                  className={`run-chip${i === currentIndex ? ' is-current' : ''}${r.result?.best_lap_s === best ? ' is-best' : ''}`}
                  onClick={() => setPinned(i === runs.length - 1 ? null : r.test_run_id)}
                  aria-current={i === currentIndex ? 'step' : undefined}
                >
                  <span className="run-chip__n">{i + 1}</span>
                  <span className="run-chip__time">{formatLapTime(r.result?.best_lap_s)}</span>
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
        </div>

        <aside className="session__side">
          <div className="latest">
            <h3>Latest design</h3>
            {latestDesign ? (
              <>
                <CarSvg design={latestDesign} span={5.6} className="latest__car" />
                <dl className="latest__rows">
                  {designGroups(latestDesign)
                    .flatMap((g) => g.rows)
                    .filter((r) => !r.path.includes('roll') && !r.path.includes('gear_ratios'))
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
          </div>
          <div className="changes" data-testid="workshop-changes">
            <h3>
              {current && currentIndex > 0
                ? `What changed for run ${currentIndex + 1}`
                : 'What changed'}
            </h3>
            {!current || currentIndex === 0 ? (
              <p className="muted">Nothing to compare yet.</p>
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
            {current &&
            prev?.result?.best_lap_s !== undefined &&
            current.result?.best_lap_s !== undefined ? (
              <p
                className={`delta ${current.result.best_lap_s < prev.result.best_lap_s ? 'delta--gain' : 'delta--loss'}`}
              >
                {formatDelta(current.result.best_lap_s - prev.result.best_lap_s)} s best lap
              </p>
            ) : null}
          </div>
          <div className="trend">
            <h3>Lap-time trend</h3>
            {runs.length > 0 ? (
              <LineChart
                series={[{ id: 'best', label: 'Best lap', color, points: trend, dots: true }]}
                height={160}
                discreteX
                selectedX={currentIndex + 1}
                onSelectX={(x) =>
                  setPinned(x === runs.length ? null : (runs[x - 1]?.test_run_id ?? null))
                }
                xFormat={(x) => `${x}`}
                yFormat={(y) => y.toFixed(1)}
                ariaLabel="Best lap time for each test run so far"
                testId="workshop-trend"
                xLabel="Run"
              />
            ) : (
              <p className="muted">The trend starts with the first run.</p>
            )}
          </div>
        </aside>
      </div>

      <section className="feed" aria-label="Session calls">
        <h3>Calls</h3>
        <ol ref={feedRef} data-testid="call-feed">
          {[...log]
            .reverse()
            .slice(0, 12)
            .map((h) => (
              <li key={h.seq} className={!h.ok || h.valid === false ? 'is-bad' : ''}>
                {!h.ok || h.valid === false ? (
                  <XCircle weight="fill" aria-label="Rejected" />
                ) : (
                  <CheckCircle weight="fill" aria-label="OK" />
                )}
                <span className="mono feed__tool">{h.tool}</span>
                <span className="feed__what">
                  {h.result
                    ? `best lap ${formatLapTime(h.result.best_lap_s)}`
                    : h.valid === false
                      ? 'design rejected'
                      : h.valid
                        ? `valid, ${h.cost_total ?? '?'} points`
                        : (h.error ?? '')}
                </span>
                <span className="muted feed__at">{formatTimeOfDay(h.at)}</span>
              </li>
            ))}
        </ol>
      </section>
    </section>
  );
}

function LiveReplay({ runId, title }: { runId: string; title: string }) {
  const replay = useResource<Replay>((d) => d.getTestRunReplay(runId), [runId]);
  if (replay.status === 'loading') return <Skeleton height="100%" className="replay-skeleton" />;
  if (replay.status === 'error')
    return (
      <ErrorState
        error={replay.error}
        onRetry={replay.reload}
        title="This test lap could not be loaded"
      />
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
