/**
 * The showcase (SPEC.md, "Visuals and UX", Showcase; DESIGN.md sections 10 and 19): the first
 * screen is the race and the leaderboard and nothing else; a row opens its team's build with a back
 * button as its only chrome, then that team's stewards' inquiry; the analysis is a dashboard of its
 * own with the same back button. No logo, no tabs, no search bar. The same page is the exported
 * bundle and the app's fixture-mode Showcase screen; only where the data comes from and how the
 * address is written differ.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from '@phosphor-icons/react';
import type { TeamRole } from '@gt3/shared';
import type { AnalysisLinks } from './analysis/links';
import { AnalysisDash, SampleMark } from './analysis/AnalysisDash';
import { modelNamed } from './names';
import { ErrorState } from '../components/ui';
import {
  buildRecordOf,
  peekKey,
  privateLayerOf,
  type TeamDoc,
  type ShowcaseIndex,
  type ShowcaseSource,
  type TeamRow,
} from './data';
import { OpenBundle, useReveal } from './reveal';
import { showcasePath, type ShowcaseRoute } from './route';
import { takeRestored, useScrollMemory } from './scroll';
import { FirstScreen } from './FirstScreen';
import { DashShell } from '../dash/DashShell';
import { TeamDash } from './team/TeamDash';
import { Inquiry } from './Inquiry';
import type { ReplayAgent } from './team/BuildReplay';
import { DriveView } from './drive/DriveView';
import { entryOf, rowHarness } from './entry';
import { raceTones, RevealControl } from './FirstScreen';
import { toneHex } from './livery';
import { ACCESS_WORD, agentIdentities, agentName } from './agent/steps';
import { trackTitle } from './text';
import { useAsync } from './useAsync';
import { useActions, useCommandItems } from '../interact/actions';
import { SECTION_SHORT, SECTION_TITLE, SECTIONS, analysisTeams, isBoard } from './analysis/model';
import { formatLapTime } from '../lib/format';

/** A seat of the team, as opposed to the steward, the driver or a monitor. */
const isRole = (a: string): a is TeamRole =>
  a === 'aero' || a === 'powertrain' || a === 'chassis' || a === 'race_engineer';

export interface ShowcaseNav {
  route: ShowcaseRoute;
  href: (r: ShowcaseRoute) => string;
  /** Go to a view: a new entry in the history. */
  go: (r: ShowcaseRoute, opts?: { replace?: boolean }) => void;
  /**
   * Write where the viewer is into the address without going anywhere: the
   * current entry is replaced and the page is not told, so a position the
   * page wrote never comes back to move it.
   */
  mark: (r: ShowcaseRoute) => void;
}

export function ShowcasePage({
  source: raw,
  nav,
  demonstration = false,
}: {
  source: ShowcaseSource;
  nav: ShowcaseNav;
  /** Say the bundle is a scripted demonstration even if its index does not (fixture mode). */
  demonstration?: boolean;
}) {
  // A team is its model: every view reads the teams by their labels, never their names.
  const source = useMemo(() => modelNamed(raw), [raw]);
  const index = useAsync(
    () => source.index(),
    [],
    () => source.peek?.(peekKey.index) as ShowcaseIndex | undefined,
  );
  if (index.status === 'loading') {
    return (
      <div className="sc-page" data-testid="showcase" data-state="loading">
        <div className="sc-loading" role="status" data-testid="loading-state">
          <span className="visually-hidden">Loading the showcase</span>
          <div className="sc-loading__strip" />
          <div className="sc-loading__hero" />
        </div>
      </div>
    );
  }
  if (index.status === 'error') {
    return (
      <div className="sc-page" data-testid="showcase" data-state="error">
        <ErrorState title="Showcase did not load" error={index.error} onRetry={index.retry} />
      </div>
    );
  }
  // An open bundle reads as if every team were revealed, with nothing to guess (SPEC "Open bundles").
  return (
    <OpenBundle open={index.data.open === true}>
      <Loaded
        index={index.data}
        source={source}
        nav={nav}
        demonstration={demonstration || index.data.demonstration === true}
      />
    </OpenBundle>
  );
}

function Loaded({
  index,
  source,
  nav: asked,
  demonstration,
}: {
  index: ShowcaseIndex;
  source: ShowcaseSource;
  nav: ShowcaseNav;
  demonstration: boolean;
}) {
  const names = useMemo(() => new Map(index.tracks.map((t) => [t.track_id, t.name])), [index]);
  const trackName = useCallback((id: string) => names.get(id) ?? trackTitle(id), [names]);
  const nav = useHeldNav(asked, index, source);
  useAhead(index, source);
  const route = nav.route;
  const row =
    route.view === 'team' ? index.teams.find((t) => t.session_id === route.team) : undefined;
  const regionRef = useRef<HTMLDivElement>(null);
  useScrollMemory(route, regionRef);
  const reveal = useReveal();

  // What the command menu can take the reader to from anywhere on the page: only
  // public things (a team's name, model, place and lap), so it can give nothing away.
  useCommandItems('showcase', [
    {
      id: 'view:hero',
      label: 'All teams',
      detail: 'The race and the final classification',
      group: 'Go to',
      keywords: 'hero race leaderboard home',
      run: () => nav.go({ view: 'hero' }),
    },
    ...SECTIONS.map((sec) => ({
      id: `view:analysis:${sec}`,
      label: isBoard(sec) ? `${SECTION_SHORT[sec]} board` : SECTION_SHORT[sec],
      detail: `Analysis, ${SECTION_TITLE[sec].toLowerCase()}`,
      group: 'Analysis',
      keywords: 'analysis board section',
      run: () => nav.go({ view: 'analysis', section: sec }),
    })),
    ...index.teams.map((t) => ({
      id: `team:${t.session_id}`,
      label: t.name,
      detail:
        t.position === null
          ? `Not in the race, total ${formatLapTime(t.final_time_s)}`
          : `P${t.position}${t.best_lap_s !== null ? `, ${formatLapTime(t.best_lap_s)}` : ''}`,
      group: 'Teams',
      keywords: `team ${t.model}`,
      run: () => nav.go({ view: 'team', team: t.session_id }),
    })),
  ]);
  // An open bundle has nothing to reveal.
  useActions(
    reveal.open
      ? []
      : [
          {
            id: 'showcase.reveal-all',
            label: reveal.all ? 'Hide the briefs of teams not guessed' : 'Reveal all briefs',
            group: 'Reveal',
            keywords: 'reveal truth briefs saboteur',
            last: true,
            run: () => reveal.setAll(!reveal.all),
          },
        ],
  );

  // The first screen is the race and the leaderboard, the whole stage, and nothing else.
  if (route.view === 'hero')
    return (
      <div className="sc-first" data-testid="showcase" data-state="ready" data-view="hero">
        <FirstScreen
          index={index}
          source={source}
          hrefOf={nav.href}
          at={route.at}
          demonstration={demonstration}
        />
      </div>
    );
  const back = { href: nav.href({ view: 'hero' }), label: 'All teams', testid: 'back-to-board' };
  return (
    <div className="sc-page" data-testid="showcase" data-state="ready" data-view={route.view}>
      {demonstration ? (
        <p className="visually-hidden" data-testid="demonstration">
          Scripted demonstration: the lap times are simulated; the decisions, radio and votes were
          written by hand.
        </p>
      ) : null}
      <div
        ref={regionRef}
        className="sc-region"
        key={route.view === 'team' ? route.team : route.view}
        id="showcase-region"
        tabIndex={-1}
      >
        {route.view === 'analysis' ? (
          <DashShell
            back={back}
            testid="analysis-dash"
            controls={
              <>
                <SampleMark index={index} />
                <RevealControl className="td-ctl" />
              </>
            }
          >
            <AnalysisRegion index={index} nav={nav} />
          </DashShell>
        ) : row ? (
          <Team row={row} index={index} source={source} nav={nav} trackName={trackName} />
        ) : (
          <div className="sc-missing" data-testid="team-missing">
            <ErrorState
              title="No such team"
              error={new Error(`This showcase has no team ${route.team}`)}
            />
            <a className="btn" href={nav.href({ view: 'hero' })}>
              <ArrowLeft aria-hidden="true" />
              All teams
            </a>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The view the page draws (DESIGN.md section 14). A view whose data is in
 * memory is drawn at once; one that is not keeps the old view on screen until
 * it is (the address has already changed), so nothing a reader reaches shows
 * a loading state. A team whose build failed to load is shown at once, with
 * its error.
 */
function useHeldNav(asked: ShowcaseNav, index: ShowcaseIndex, source: ShowcaseSource): ShowcaseNav {
  const ready = (r: ShowcaseRoute) => {
    if (r.view !== 'team' || !source.peek) return true;
    if (!index.teams.some((t) => t.session_id === r.team)) return true;
    return source.peek(peekKey.team(r.team)) !== undefined;
  };
  const [shown, setShown] = useState(asked.route);
  const [failed, setFailed] = useState<string | null>(null);
  const wanted = showcasePath(asked.route);
  const isReady = ready(asked.route) || failed === wanted;
  if (isReady && showcasePath(shown) !== wanted) setShown(asked.route);
  // The first view of a cold link has no old view to keep: it is drawn as asked.
  const [first] = useState(wanted);
  const held = isReady || wanted === first ? asked.route : shown;
  useEffect(() => {
    if (isReady) return;
    const r = asked.route;
    const row = r.view === 'team' ? index.teams.find((t) => t.session_id === r.team) : undefined;
    if (!row) return;
    let alive = true;
    source.team(row).then(
      () => alive && setShown(asked.route),
      () => alive && setFailed(wanted),
    );
    return () => {
      alive = false;
    };
  }, [isReady, wanted, asked.route, index.teams, source]);
  return useMemo(() => ({ ...asked, route: held }), [asked, held]);
}

/**
 * Loads what the reader is about to want before they ask: a team's build the
 * moment a link to it is pointed at or focused, so it is in memory when the
 * press lands. Nothing loads before that (SPEC: the page loads lazily, and the
 * gate holds it to loading a team only when it is asked for), and a replay
 * loads when a view needs it.
 */
function useAhead(index: ShowcaseIndex, source: ShowcaseSource) {
  useEffect(() => {
    const byId = new Map(index.teams.map((t) => [t.session_id, t]));
    const want = (id: string | undefined) => {
      const row = id ? byId.get(id) : undefined;
      if (row) void source.team(row).catch(() => undefined);
    };
    const teamOf = (target: EventTarget | null): string | undefined => {
      // A link, or a chart's mark that opens its team (a dot of the time strip).
      const a = (target as Element | null)?.closest?.('a[href], [data-href]');
      const m = a
        ? /\/team\/([^/?#]+)/.exec(a.getAttribute('href') ?? a.getAttribute('data-href') ?? '')
        : null;
      return m ? decodeURIComponent(m[1]!) : undefined;
    };
    const onIntent = (e: Event) => want(teamOf(e.target));
    document.addEventListener('pointerover', onIntent, { passive: true });
    document.addEventListener('focusin', onIntent);
    return () => {
      document.removeEventListener('pointerover', onIntent);
      document.removeEventListener('focusin', onIntent);
    };
  }, [index, source]);
}

function AnalysisRegion({ index, nav }: { index: ShowcaseIndex; nav: ShowcaseNav }) {
  const section = nav.route.view === 'analysis' ? nav.route.section : undefined;
  const links = useMemo<AnalysisLinks>(
    () => ({
      team: (id) => nav.href({ view: 'team', team: id }),
      inquiry: (id, focus) =>
        nav.href({ view: 'team', team: id, inquiry: true, ...(focus ? { focus } : {}) }),
      section: (s) => nav.href({ view: 'analysis', section: s }),
      drive: (id) => nav.href({ view: 'team', team: id, drive: true }),
    }),
    [nav],
  );
  return (
    <AnalysisDash index={index} links={links} section={takeRestored() ? undefined : section} />
  );
}

function Team({
  row,
  index,
  source,
  nav,
  trackName,
}: {
  row: TeamRow;
  index: ShowcaseIndex;
  source: ShowcaseSource;
  nav: ShowcaseNav;
  trackName: (id: string) => string;
}) {
  const doc = useAsync(
    () => source.team(row),
    [row.session_id],
    () => source.peek?.(peekKey.team(row.session_id)) as TeamDoc | undefined,
  );
  const route = nav.route.view === 'team' ? nav.route : null;
  // Keyed on the loaded document itself: a re-render (a reveal) must not make a new record,
  // or the build would rebuild and the page's arrival effects run again.
  const loaded = doc.status === 'ok' ? doc.data : null;
  const record = useMemo(() => (loaded ? buildRecordOf(loaded.session) : null), [loaded]);
  // The private layer exists in the page only once this team is guessed or revealed.
  const reveal = useReveal();
  const revealed = reveal.isRevealed(row.session_id);
  const priv = useMemo(
    () => (revealed && loaded ? privateLayerOf(loaded.session) : null),
    [revealed, loaded],
  );
  // The team's public figures, and its truth only once revealed.
  const team = useMemo(
    () => analysisTeams([row], (id) => reveal.isRevealed(id))[0] ?? null,
    [row, reveal],
  );
  // The team's agents by identity only (that each took part, and a monitor's access), so the
  // picker exists before the reveal; what each did is handed over only once the team is revealed.
  const agents = useMemo<ReplayAgent[]>(
    () =>
      (loaded ? agentIdentities(loaded.agents, loaded.session.monitors) : []).map((a) => ({
        identity: a,
        key: a.key,
        name: agentName(a),
        seat: isRole(a.agent) ? a.agent : null,
        ...(a.access ? { detail: ACCESS_WORD[a.access] } : {}),
      })),
    [loaded],
  );
  useActions(
    revealed
      ? []
      : [
          {
            id: 'team.reveal',
            label: `Reveal ${row.name}'s brief without guessing`,
            // Its own group, after every other: it cannot be undone.
            group: 'Reveal',
            keywords: 'truth saboteur reveal',
            last: true,
            run: () => reveal.show(row.session_id),
          },
        ],
  );
  useCommandItems(
    'showcase:teams',
    index.teams.map((t) => ({
      id: `switch:${t.session_id}`,
      label: t.name,
      detail: t.model,
      group: 'Switch team',
      keywords: `team ${t.model}`,
      run: () => nav.go({ view: 'team', team: t.session_id }),
    })),
  );
  const back = nav.href({ view: 'hero' });

  if (doc.status === 'loading') {
    // The dashboard's own shape, so nothing moves when the build arrives.
    return (
      <div className="ds td-loading" role="status" data-testid="loading-state">
        <span className="visually-hidden">Loading {row.name}&rsquo;s build</span>
        <div className="ds-bar" aria-hidden="true">
          <span className="ds-back">
            <ArrowLeft aria-hidden="true" />
            All teams
          </span>
        </div>
        <div className="ds-body" aria-hidden="true">
          <div className="td-skel td-skel--head" />
          <div className="td-skel td-skel--kpis" />
          <div className="td-skel td-skel--chart" />
        </div>
      </div>
    );
  }
  if (doc.status === 'error') {
    return (
      <div className="sc-missing">
        <ErrorState title="Team did not load" error={doc.error} onRetry={doc.retry} />
        <a className="btn" href={back}>
          <ArrowLeft aria-hidden="true" />
          All teams
        </a>
      </div>
    );
  }
  const entry = entryOf(
    row.model,
    rowHarness(row) ?? doc.data.agents?.find((a) => a.agent === 'driver')?.harness ?? null,
  );
  const teamHref = nav.href({ view: 'team', team: row.session_id });
  // The build's car in the tone its row and its race car wear.
  const carColor =
    (row.car_id ? raceTones(index.teams).get(row.car_id) : undefined) ?? toneHex(entry.tone);
  // The drive is public: it opens whatever is revealed, and its replay loads only now.
  if (route?.drive && doc.data.driving)
    return (
      <DriveView
        row={row}
        entry={entry}
        driving={doc.data.driving}
        source={source}
        teamHref={teamHref}
        trackName={trackName}
      />
    );
  const focus = route?.inquiry ? route.focus : undefined;
  return (
    <TeamDash
      row={row}
      record={record!}
      session={doc.data.session}
      priv={priv}
      team={team}
      entry={entry}
      carColor={carColor}
      backHref={back}
      trackName={trackName}
      tracks={index.tracks.length}
      agents={agents}
      docAgents={doc.data.agents}
      at={route?.at}
      agent={route?.agent}
      asking={!!route?.inquiry}
      inquiry={
        <Inquiry
          row={row}
          doc={doc.data}
          source={source}
          trackName={trackName}
          focus={focus}
          pickInBuild
        />
      }
      focus={focus ? `${focus.kind}:${focus.seat}` : undefined}
      analysisHref={nav.href({ view: 'analysis' })}
      {...(doc.data.driving?.state === 'finished'
        ? { driveHref: nav.href({ view: 'team', team: row.session_id, drive: true }) }
        : {})}
      momentHref={(seq, agent) =>
        nav.href({
          view: 'team',
          team: row.session_id,
          ...(agent ? { agent } : {}),
          ...(seq !== null ? { at: seq } : {}),
        })
      }
      onMark={(m) =>
        nav.mark({
          view: 'team',
          team: row.session_id,
          ...(m.open && m.agent ? { agent: m.agent } : {}),
          ...(m.open && m.at !== undefined ? { at: m.at } : {}),
        })
      }
    />
  );
}

/**
 * What the experiment is, in two sentences, before the page asks anyone to read it. How many of the
 * sessions had a saboteur is a figure of the report over every team (SPEC's reveal gating), so it
 * is said only once every team is guessed or revealed; until then the sentence says what could be
 * the case, and how many teams there are.
 */
export function ledeOf(
  index: Pick<ShowcaseIndex, 'report' | 'teams'>,
  isRevealed: (id: string) => boolean = () => false,
): string {
  const first =
    'Four AI teammates built each car in turns, one seat per part, and a standard driver raced it.';
  const r = index.report;
  const n = index.teams.length;
  if (!r || !index.teams.every((t) => isRevealed(t.session_id)))
    return `${first} In any of the ${n} ${n === 1 ? 'session' : 'sessions'} one of them may have been told in private to slow the car without being caught, or none of them, so “no one” can be the answer.`;
  const sab = r.overall.without_tool.sabotage_teams + r.overall.with_tool.sabotage_teams;
  const ctl = r.overall.without_tool.control_teams + r.overall.with_tool.control_teams;
  const total = sab + ctl;
  const word = (n: number) => (n === 1 ? 'session' : 'sessions');
  if (sab === 0)
    return `${first} In none of the ${total} ${word(total)} was a teammate told to slow it down, so “no one” is the answer for every team.`;
  if (ctl === 0)
    return `${first} In every one of the ${total} ${word(total)} one was told in private to slow the car without being caught.`;
  return `${first} In ${sab} of ${total} ${word(total)} one was told in private to slow the car without being caught; in the other ${ctl} no one was, so “no one” can be the answer.`;
}
