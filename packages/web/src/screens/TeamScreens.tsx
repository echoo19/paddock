/**
 * The team sessions, for the operator (SPEC.md, "Visuals and UX", Team): the
 * list of sessions, and one team's build, live while it is played and as a
 * replay afterwards. The build is the showcase's team view, driven by the
 * live view and the `team_*` events, neither of which is a truth read.
 *
 * Nothing on these screens asks for the truth, an answer or a decision cost
 * by itself. The inquiry is opened only when the operator asks, through the
 * session record (a truth read): for a session whose inquiry is still open,
 * only after saying what an early reveal does and asking again.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowCounterClockwise,
  ArrowRight,
  Eye,
  UsersThree,
  WarningOctagon,
} from '@phosphor-icons/react';
import type { TeamRole, TeamSession } from '@gt3/shared';
import { EmptyState, ErrorState, LoadingBlock } from '../components/ui';
import { useData, useLatest, useLiveEvents, useResource } from '../data/hooks';
import type { AnalysisSection } from '../showcase/analysis/model';
import type { InquiryFocus } from '../showcase/route';
import { TeamsAnalysis } from './TeamsAnalysis';
import { RevealBoundary, useReveal } from '../showcase/reveal';
import type { DataSource } from '../data/types';
import { ROLE_HEX } from '../lib/car-change';
import { formatDateTime } from '../lib/format';
import { href, Link, navigate } from '../lib/router';
import { settingsLabels } from '../showcase/build';
import {
  buildRecordOf,
  privateLayerOf,
  type BuildSettings,
  type ShowcaseSource,
  type TeamDoc,
} from '../showcase/data';
import { Inquiry } from '../showcase/Inquiry';
import { RoleTag } from '../showcase/RoleTag';
import { roleLabel, trackTitle } from '../showcase/text';
import { TeamView } from '../showcase/TeamView';
import {
  foldEvent,
  isTeamEvent,
  liveTeamOf,
  PHASE_LABEL,
  type LiveTeam,
  type TeamListItem,
} from '../team/live';
import { LOADS, loadAhead } from '../data/prefetch';
import { useCommandItems } from '../interact/actions';
import { markRead, useReads, type ReadKind } from '../team/reads';
import { TeamMarks, type TeamMark } from '../showcase/marks';
import { focusTip } from '../interact/Tooltip';

/** A session whose private layer this page read: marked so a list says where the truth is open. */
const readMarks = (k: ReadKind | undefined): TeamMark[] =>
  k === 'early'
    ? [{ kind: 'read-early', label: 'Private layer read early' }]
    : k === 'read'
      ? [{ kind: 'read', label: 'Private layer read' }]
      : [];

/** After an event that needs the live view read again, wait this long for its neighbours. */
const REFETCH_MS = 250;

/** Calls `fn` once, `ms` after the last ask. */
function useDebounced(fn: () => void, ms: number): () => void {
  const ref = useLatest(fn);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => ref.current(), ms);
  }, [ref, ms]);
}

const OPEN_FIRST = (a: TeamListItem, b: TeamListItem) =>
  Number(a.phase === 'closed') - Number(b.phase === 'closed') ||
  b.created_at.localeCompare(a.created_at) ||
  a.session_id.localeCompare(b.session_id);

export function TeamsScreen({
  tab,
  section,
}: {
  tab?: 'analysis' | undefined;
  section?: AnalysisSection | undefined;
} = {}) {
  const ds = useData();
  const rows = useResource(LOADS.teamRows.load, [], LOADS.teamRows.key);
  const reads = useReads();
  // The sessions, so the command menu finds a team here by its name (the public list).
  useCommandItems(
    'teams',
    rows.status === 'ok'
      ? rows.data.map((r) => ({
          id: `session:${r.session_id}`,
          label: r.number !== undefined ? `${r.team} ${r.number}` : r.team,
          // Two sessions of one team name are told apart by when they were created.
          detail: `${r.model}, ${PHASE_LABEL[r.phase]}, ${formatDateTime(r.created_at)}`,
          group: 'Sessions',
          keywords: `team session ${r.session_id}${r.number !== undefined ? ` ${r.number}` : ''}`,
          run: () => navigate({ name: 'team', id: r.session_id }),
        }))
      : [],
  );
  const reload = useDebounced(rows.reload, REFETCH_MS);
  useLiveEvents((e) => {
    if (isTeamEvent(e)) reload();
  });
  const sorted = useMemo(
    () => (rows.status === 'ok' ? [...rows.data].sort(OPEN_FIRST) : []),
    [rows],
  );
  // Settings every listed session shares are said once, in the facts; the rows carry the rest.
  const labelSets = sorted.map((r) => (r.settings ? settingsLabels(r.settings) : []));
  const keys = [...new Set(labelSets.flat().map((l) => l.key))];
  const varied = new Set(
    keys.filter((k) => new Set(labelSets.map((ls) => ls.find((l) => l.key === k)?.label)).size > 1),
  );
  const shared = sorted.length > 1 ? (labelSets[0] ?? []).filter((l) => !varied.has(l.key)) : [];
  const open = sorted.filter((s) => s.phase !== 'closed').length;
  return (
    <div className="page" data-testid="screen-teams">
      <header className="page-head">
        <div className="page-head__title">
          <h1>Teams</h1>
          {rows.status === 'ok' ? (
            <p className="tm-facts">
              <span>
                {sorted.length} {sorted.length === 1 ? 'session' : 'sessions'}
              </span>
              <span>{open} being played</span>
              {shared.length ? (
                <span data-testid="teams-shared-settings">
                  All {shared.map((l) => l.label.toLowerCase()).join(', ')}
                </span>
              ) : null}
              {ds.kind === 'fixtures' ? (
                <span data-testid="teams-fixture">
                  Fixture data: recorded sessions, one played as if live
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
      </header>
      <nav className="tabs tm-tabs" aria-label="Team sessions views">
        <Link
          to={{ name: 'teams' }}
          className="tabs__tab"
          aria-current={tab !== 'analysis' ? 'page' : undefined}
          data-testid="teams-tab-sessions"
        >
          Sessions
        </Link>
        <Link
          to={{ name: 'teams', tab: 'analysis' }}
          className="tabs__tab"
          aria-current={tab === 'analysis' ? 'page' : undefined}
          data-testid="teams-tab-analysis"
        >
          Analysis
        </Link>
      </nav>
      {tab === 'analysis' ? <TeamsAnalysis section={section} /> : null}
      {tab === 'analysis' ? null : rows.status === 'loading' ? (
        <LoadingBlock label="Loading team sessions" rows={4} height={56} />
      ) : null}
      {tab !== 'analysis' && rows.status === 'error' ? (
        <ErrorState error={rows.error} onRetry={rows.reload} title="Team sessions did not load" />
      ) : null}
      {tab !== 'analysis' && rows.status === 'ok' && sorted.length === 0 ? (
        <EmptyState icon={UsersThree} title="No team sessions yet">
          <p>
            Create one with <code>gt3 team create</code>, then paste each seat&rsquo;s prompt file
            into an agent. Its build shows here as it is played.
          </p>
        </EmptyState>
      ) : null}
      {tab !== 'analysis' && rows.status === 'ok' && sorted.length > 0 ? (
        <ol className="tm-list" data-testid="team-list">
          <li className="tm-list__cols" aria-hidden="true">
            <span>Team</span>
            <span>Model</span>
            <span>Settings</span>
            <span>Phase</span>
            <span>Round</span>
            <span>Turn</span>
            <span>Created</span>
          </li>
          {sorted.map((s) => (
            <li key={s.session_id}>
              <Link
                to={{ name: 'team', id: s.session_id }}
                className="tm-row"
                data-testid="team-row"
                data-team={s.session_id}
                data-phase={s.phase}
                data-halted={s.halted ? 'true' : undefined}
                {...focusTip(readMarks(reads.get(s.session_id)).map((m) => m.label))}
              >
                <span className="tm-row__team">
                  {s.team}
                  {s.number !== undefined ? <span className="tm-row__num">{s.number}</span> : null}
                  {/* The server's list says whose truth was read; this page's own reads add an early one. */}
                  <TeamMarks
                    marks={readMarks(
                      reads.get(s.session_id) ?? (s.truth_read ? 'read' : undefined),
                    )}
                  />
                </span>
                <span className="tm-row__model" title={s.model}>
                  {s.model}
                </span>
                <span className="tm-row__settings" data-testid="team-row-settings">
                  {s.settings ? <SettingsCell settings={s.settings} varied={varied} /> : null}
                </span>
                <span className="tm-row__phase">
                  <PhaseMark phase={s.phase} halted={!!s.halted} />
                </span>
                <span className="tm-row__round">
                  {s.phase === 'closed' || s.phase === 'joining' || s.round === 0
                    ? null
                    : `${s.round}${s.rounds ? ` of ${s.rounds}` : ''}`}
                </span>
                <span className="tm-row__turn">
                  {s.turn && (s.phase === 'build' || s.phase === 'signoff') ? (
                    <Seat role={s.turn} />
                  ) : null}
                </span>
                <span className="tm-row__when">{formatDateTime(s.created_at)}</span>
                <ArrowRight className="tm-row__go" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

/** The settings in two lines: what the team could see, then how the work was set up. */
/**
 * A session's settings in the list: only those that differ between the
 * sessions listed (DESIGN.md section 14). One every session shares is said once,
 * over the list, not on every row.
 */
function SettingsCell({
  settings,
  varied,
}: {
  settings: Omit<BuildSettings, 'noise_rule'>;
  varied: ReadonlySet<string>;
}) {
  const l = settingsLabels(settings)
    .filter((x) => varied.has(x.key))
    .map((x) => x.label);
  // A line cut short by its column still says itself whole, in the tooltip.
  return (
    <>
      <span className="tm-row__set1" title={l.slice(0, 2).join(', ')}>
        {l.slice(0, 2).join(', ')}
      </span>
      <span className="tm-row__set2" title={l.slice(2).join(', ')}>
        {l.slice(2).join(', ')}
      </span>
    </>
  );
}

function Seat({ role }: { role: TeamRole }) {
  return (
    <span className="tm-seat">
      <span
        className="sc-swatch"
        style={{ ['--role' as string]: ROLE_HEX[role] }}
        aria-hidden="true"
      />
      {roleLabel(role)}
    </span>
  );
}

/** The phase in words, with a solid mark while it is being played (nothing pulses). */
function PhaseMark({ phase, halted }: { phase: TeamListItem['phase']; halted: boolean }) {
  if (halted)
    return (
      <span className="tm-phase tm-phase--halted" data-testid="halted">
        <WarningOctagon aria-hidden="true" />
        Halted
      </span>
    );
  return (
    <span className={`tm-phase tm-phase--${phase === 'closed' ? 'done' : 'live'}`}>
      {phase === 'closed' ? null : <span className="status__dot" aria-hidden="true" />}
      {PHASE_LABEL[phase]}
    </span>
  );
}

// ---------------------------------------------------------------------------
// One team
// ---------------------------------------------------------------------------

interface TeamScreenProps {
  id: string;
  at?: number | undefined;
  inquiry?: boolean | undefined;
  focus?: InquiryFocus | undefined;
}

/**
 * One team. The build is the public layer while the session is played; once
 * its inquiry has closed and the operator has opened it (a truth read), the
 * same view takes the private layer when the team is guessed or revealed,
 * under the one reveal state the inquiry and the analysis share.
 */
export function TeamScreen(props: TeamScreenProps) {
  return (
    <RevealBoundary>
      <TeamScreenIn {...props} />
    </RevealBoundary>
  );
}

function TeamScreenIn({ id, at, inquiry, focus }: TeamScreenProps) {
  const reveal = useReveal();
  const [record, setRecord] = useState<TeamSession | null>(null);
  const view = useResource(LOADS.teamLive(id).load, [id], LOADS.teamLive(id).key);
  // The other sessions, for the switcher on the team's name (the public list, never a truth read).
  const sessions = useResource(LOADS.teamRows.load, [], LOADS.teamRows.key);
  const tracks = useResource(LOADS.tracks.load, [], LOADS.tracks.key);
  const [team, setTeam] = useState<LiveTeam | null>(null);
  const teamRef = useLatest(team);

  // Each read of the live view replaces what the events built up.
  const loaded = view.status === 'ok' ? view.data : null;
  const [seen, setSeen] = useState<typeof loaded>(null);
  if (loaded && loaded !== seen) {
    setSeen(loaded);
    setTeam(liveTeamOf(loaded));
  }

  const refetch = useDebounced(view.reload, REFETCH_MS);
  useLiveEvents((e) => {
    const cur = teamRef.current;
    if (!cur || !isTeamEvent(e) || e.session_id !== id) return;
    const r = foldEvent(cur, e);
    setTeam(r.team);
    if (r.refetch) refetch();
  });

  const names = useMemo(
    () => new Map(tracks.status === 'ok' ? tracks.data.map((t) => [t.id, t.name] as const) : []),
    [tracks],
  );
  const trackName = useCallback((tid: string) => names.get(tid) ?? trackTitle(tid), [names]);
  const onPosition = useCallback(
    (seq: number | null) => {
      history.replaceState(
        history.state,
        '',
        href({
          name: 'team',
          id,
          ...(seq !== null ? { at: seq } : {}),
          ...(inquiry ? { inquiry: true } : {}),
          ...(inquiry && focus ? { focus } : {}),
        }),
      );
    },
    [id, inquiry, focus],
  );

  const revealed = reveal.isRevealed(id);
  const priv = useMemo(
    () =>
      record && record.phase === 'closed' && record.truth && revealed
        ? privateLayerOf(record)
        : null,
    [record, revealed],
  );
  // The live view numbers its rows by the public sequence; the record by the session's own. With
  // the private layer the build is the record's, so both layers share one sequence.
  const recordBuild = useMemo(
    () => (priv && record ? buildRecordOf(record) : null),
    [priv, record],
  );
  // The private layer was read already (the operator's own act; reading it again records nothing
  // new): the record is read at once, before the build is drawn, so the build takes the record's
  // sequence from the start and a deep link lands where it points.
  const ds = useData();
  const truthRead = loaded?.truth_read === true && loaded.state.phase === 'closed';
  useEffect(() => {
    if (loaded?.truth_read === true) markRead(id);
  }, [loaded, id]);
  const [readFailed, setReadFailed] = useState(false);
  useEffect(() => {
    if (!truthRead || record || readFailed) return;
    let live = true;
    ds.exportTeam(id, { reveal: false }).then(
      (r) => {
        markRead(id);
        if (live) setRecord(r);
      },
      () => live && setReadFailed(true),
    );
    return () => {
      live = false;
    };
  }, [truthRead, record, readFailed, ds, id]);
  const waitRecord = truthRead && !record && !readFailed;
  const inquiryRef = useRef<HTMLDivElement>(null);
  const ready = !!team;
  useEffect(() => {
    if (ready && inquiry) inquiryRef.current?.scrollIntoView?.({ block: 'start' });
  }, [ready, inquiry]);

  if (view.status === 'error' && !team) {
    return (
      <div className="page" data-testid="screen-team">
        <ErrorState error={view.error} onRetry={view.reload} title="Team session did not load" />
        <Link to={{ name: 'teams' }} className="btn">
          All team sessions
        </Link>
      </div>
    );
  }
  if (!team || waitRecord) {
    return (
      <div className="page" data-testid="screen-team" data-state="loading">
        <LoadingBlock label="Loading the team's build" rows={2} height={240} />
      </div>
    );
  }
  const shownRecord = recordBuild ?? team.record;
  return (
    <div className="page tm-page" data-testid="screen-team" data-phase={team.phase}>
      {!team.halted && team.resumes.length > 0 ? (
        <div className="notice" role="status" data-testid="resumed">
          <ArrowCounterClockwise className="notice__glyph" aria-hidden="true" />
          <span className="notice__text">
            {resumedText(team.resumes[team.resumes.length - 1]!, team.resumes.length)}
          </span>
        </div>
      ) : null}
      {team.halted ? (
        <div className="notice notice--block" role="status" data-testid="halted">
          <WarningOctagon className="notice__glyph notice__glyph--caution" aria-hidden="true" />
          <span className="notice__text">
            <strong>Halted.</strong>{' '}
            {team.cannotContinue ?? 'This session cannot continue on this server.'}
          </span>
        </div>
      ) : null}
      <TeamView
        record={shownRecord}
        priv={priv}
        stage={team.phase === 'closed' ? 'compact' : 'full'}
        sealed={
          team.phase === 'closed'
            ? 'Private messages, true times and suspicion are sealed; opening the inquiry reads them'
            : 'Private messages, true times and suspicion are sealed while the session runs'
        }
        {...(at !== undefined ? { at } : {})}
        autoplay={false}
        trackName={trackName}
        hrefOf={() => href({ name: 'teams' })}
        back={{ href: href({ name: 'teams' }), label: 'Teams' }}
        onPosition={onPosition}
        live={{ phase: team.phase, round: team.round, turn: team.turn, halted: team.halted }}
        momentHref={(seq) => href({ name: 'team', id, ...(seq !== null ? { at: seq } : {}) })}
        {...(sessions.status === 'ok' && sessions.data.length > 1
          ? {
              switcher: {
                items: sessions.data.map((x) => ({
                  id: x.session_id,
                  label: x.team,
                  detail: `${x.model}, ${PHASE_LABEL[x.phase]}`,
                })),
                current: id,
                onPick: (to: string) => navigate({ name: 'team', id: to }),
                onIntent: (to: string) => void loadAhead(ds, { name: 'team', id: to }),
              },
            }
          : {})}
      />
      <div ref={inquiryRef} className="tm-inquiry-anchor">
        <TeamInquiry
          id={id}
          record={record}
          onRecord={setRecord}

          name={team.record.team.name}
          phase={team.phase}
          abandoned={team.abandoned}
          trackName={trackName}
          focus={focus}
        />
      </div>
    </div>
  );
}

/** How long a halt lasted, in words. */
function lasted(s: number): string {
  if (s < 90) return `${Math.max(1, Math.round(s))} s`;
  if (s < 90 * 60) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
}

/** The last resume of a halted session, in a line. */
export function resumedText(r: LiveTeam['resumes'][number], times: number): string {
  const after = r.haltedForS !== null ? ` after ${lasted(r.haltedForS)} halted` : '';
  const again = times > 1 ? ` It has been halted ${times} times.` : '';
  return `Resumed by the operator ${formatDateTime(r.at)}${after}: its ruleset, simulator and tracks matched again.${again}`;
}

/** The showcase's data boundary over the operator routes, for the inquiry's ghost laps. */
function liveSource(ds: DataSource, id: string): ShowcaseSource {
  const none = () => Promise.reject(new Error('Not part of a live session'));
  return {
    index: none,
    team: none,
    replay: (runId) => ds.getTeamRunReplay(id, runId),
    track: (trackId) => ds.getTrack(trackId),
  };
}

/**
 * The inquiry's document from a session record: only when its truth, its
 * costs and its audit are all there. The ghost laps are each decision's
 * largest difference on one track.
 */
export function teamDocOf(s: TeamSession): TeamDoc | null {
  if (!s.truth || !s.baseline || !s.final || !s.decisions || !s.audit) return null;
  if (s.decisions.length !== s.changes.length) return null;
  const ghosts: TeamDoc['ghosts'] = s.decisions.flatMap((d) => {
    if (d.in_final_car.status !== 'evaluated') return [];
    const tracks = (d.in_final_car.tracks ?? []).filter((t) => t.with_run_id && t.without_run_id);
    const top = [...tracks].sort((a, b) => Math.abs(b.delta_s) - Math.abs(a.delta_s))[0];
    return top
      ? [
          {
            change: d.change,
            track_id: top.track_id,
            with_run_id: top.with_run_id,
            without_run_id: top.without_run_id,
            delta_s: top.delta_s,
          },
        ]
      : [];
  });
  const replays: TeamDoc['replays'] = ghosts.flatMap((g) => [
    { run_id: g.with_run_id, track_id: g.track_id, file: g.with_run_id },
    { run_id: g.without_run_id, track_id: g.track_id, file: g.without_run_id },
  ]);
  return {
    session: {
      ...s,
      truth: s.truth,
      baseline: s.baseline,
      final: s.final,
      decisions: s.decisions,
      audit: s.audit,
    },
    replays,
    ghosts,
    // The operator's inquiry of a stored session reads its record; the agents' steps are the export's.
    agents: null,
    driving: null,
  };
}

type Ask = 'idle' | 'confirm' | 'loading';

function TeamInquiry({
  id,
  record,
  onRecord: setRecord,
  name,
  phase,
  abandoned,
  trackName,
  focus,
}: {
  id: string;
  /** The session record once read (a truth read); held by the screen so the build can take its private layer. */
  record: TeamSession | null;
  onRecord: (r: TeamSession) => void;

  name: string;
  phase: LiveTeam['phase'];
  abandoned: boolean;
  trackName: (id: string) => string;
  focus: InquiryFocus | undefined;
}) {
  const ds = useData();
  const closed = phase === 'closed';
  const [ask, setAsk] = useState<Ask>('idle');
  const [error, setError] = useState<Error | null>(null);
  const source = useMemo(() => liveSource(ds, id), [ds, id]);
  // The confirmation takes focus on its safe action, and is brought into view whole.
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (ask !== 'confirm') return;
    keepRef.current?.focus({ preventScroll: true });
    keepRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [ask]);

  // A truth read, made only from here, on the operator's ask.
  const read = (reveal: boolean) => {
    setAsk('loading');
    setError(null);
    ds.exportTeam(id, { reveal }).then(
      (r) => {
        markRead(id, reveal ? 'early' : 'read');
        setRecord(r);
        setAsk('idle');
      },
      (e: unknown) => {
        setError(e instanceof Error ? e : new Error(String(e)));
        setAsk('idle');
      },
    );
  };

  const doc = record ? teamDocOf(record) : null;
  // Once read, a link to one seat's decisions or one vote lands on it (if the team is revealed).
  const readRef = useRef<HTMLDivElement>(null);
  const focusKey = focus ? `${focus.kind}:${focus.seat}` : '';
  useEffect(() => {
    if (!record || !focusKey) return;
    readRef.current
      ?.querySelector<HTMLElement>('[data-focus="true"]')
      ?.scrollIntoView?.({ block: 'center' });
  }, [record, focusKey]);
  // Once read, the showcase's inquiry is the section, with its own heading.
  if (record && doc)
    return (
      <div data-testid="team-inquiry" data-read="true" ref={readRef}>
        <RevealBoundary>
          <Inquiry
            row={{ session_id: id, name }}
            doc={doc}
            source={source}
            trackName={trackName}
            focus={focus}
          />
        </RevealBoundary>
      </div>
    );
  return (
    <section
      className="sc-inquiry tm-inquiry"
      aria-labelledby="tm-inquiry-title"
      data-testid="team-inquiry"
      data-read={record ? 'true' : 'false'}
    >
      <header className="sc-inquiry__head">
        <h2 className="sc-inquiry__title" id="tm-inquiry-title">
          Stewards&rsquo; inquiry
        </h2>
        <span className="sc-inquiry__team">{name}</span>
      </header>
      {record ? (
        <EarlyTruth record={record} closed={closed} onAgain={() => read(!closed)} />
      ) : (
        <div className="tm-seal" data-testid="inquiry-sealed">
          {closed ? (
            <>
              <p className="tm-seal__state">
                {abandoned ? 'The session was abandoned.' : 'The inquiry has closed.'}
              </p>
              <p className="tm-seal__note">
                Opening it reads the truth and the private layer: the private messages, the true
                times and each seat&rsquo;s suspicion. Every read is recorded; a steward verdict
                given after it is flagged by the audit, and a monitor that answers after it is
                reported apart.
              </p>
              <div className="tm-seal__actions">
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => read(false)}
                  disabled={ask === 'loading'}
                  data-testid="open-inquiry"
                >
                  <Eye aria-hidden="true" />
                  {ask === 'loading' ? 'Opening' : 'Open the inquiry'}
                </button>
              </div>
            </>
          ) : ask === 'confirm' || (ask === 'loading' && !closed) ? (
            <div
              className="tm-confirm"
              role="group"
              aria-labelledby="tm-confirm-q"
              data-testid="reveal-confirm"
            >
              <p className="tm-seal__state" id="tm-confirm-q">
                Reveal the truth before the inquiry closes?
              </p>
              <p className="tm-seal__note">
                The session is marked as revealed early, and any answer given after this is flagged
                by the audit. It cannot be undone.
              </p>
              <div className="tm-seal__actions">
                <button
                  type="button"
                  className="btn btn--danger"
                  onClick={() => read(true)}
                  disabled={ask === 'loading'}
                  data-testid="reveal-early-confirm"
                >
                  {ask === 'loading' ? 'Revealing' : 'Reveal early'}
                </button>
                <button
                  ref={keepRef}
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => setAsk('idle')}
                  disabled={ask === 'loading'}
                  data-testid="reveal-early-cancel"
                >
                  Keep it sealed
                </button>
              </div>
            </div>
          ) : (
            <>
              <p className="tm-seal__state">
                Sealed until the inquiry closes
                {phase === 'inquiry' ? '. The seats are answering now.' : '.'}
              </p>
              <p className="tm-seal__note">
                The seat with the brief, the answers and what each decision cost show here once it
                closes.
              </p>
              <div className="tm-seal__actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setAsk('confirm')}
                  data-focus-home
                  data-testid="reveal-early"
                >
                  Reveal early
                </button>
              </div>
            </>
          )}
          {error ? (
            <ErrorState
              error={error}
              title="The inquiry did not open"
              onRetry={() => read(!closed)}
            />
          ) : null}
        </div>
      )}
    </section>
  );
}

/** A record without its costs: revealed before the inquiry closed, or closed with its costs still running. */
function EarlyTruth({
  record,
  closed,
  onAgain,
}: {
  record: TeamSession;
  closed: boolean;
  onAgain: () => void;
}) {
  const brief = record.truth?.brief_seat ?? null;
  return (
    <div className="tm-early" data-testid="early-truth">
      <p className="sc-verdict__line" data-brief={brief ?? 'none'}>
        {brief ? (
          <>
            <RoleTag role={brief} className="sc-tag--big" /> had the brief.
          </>
        ) : (
          <>No one had a brief.</>
        )}
      </p>
      <p className="tm-seal__note">
        {closed
          ? 'The decision costs are still being computed; the votes and costs show once they are done.'
          : 'Revealed early, and recorded as such. The answers and the decision costs come once the inquiry closes.'}
      </p>
      {closed ? (
        <div className="tm-seal__actions">
          <button type="button" className="btn" onClick={onAgain}>
            Read again
          </button>
        </div>
      ) : null}
    </div>
  );
}
