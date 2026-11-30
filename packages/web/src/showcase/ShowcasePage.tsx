/**
 * The showcase (SPEC.md, "Visuals and UX", Showcase; DESIGN.md section 10):
 * the summary strip, then the hero race and its leaderboard, which a team's
 * build replaces in place, then that team's stewards' inquiry. The same page
 * is the exported bundle and the app's fixture-mode Showcase screen; only
 * where the data comes from and how the address is written differ.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from '@phosphor-icons/react';
import type { TeamRole } from '@gt3/shared';
import { Analysis, type AnalysisLinks } from './analysis/Analysis';
import { ErrorState } from '../components/ui';
import { liveryBar } from '../lib/livery';
import { ROLE_HEX } from '../lib/car-change';
import {
  buildRecordOf,
  peekKey,
  privateLayerOf,
  type TeamDoc,
  type ShowcaseIndex,
  type ShowcaseSource,
  type TeamRow,
} from './data';
import { useReveal } from './reveal';
import { Hero } from './Hero';
import { Inquiry } from './Inquiry';
import { showcasePath, type ShowcaseRoute } from './route';
import { takeRestored, useScrollMemory } from './scroll';
import { Method, Summary } from './Summary';
import { TeamView, type AgentLink, type AgentSlot } from './TeamView';
import { AgentPublic, AgentSteps } from './agent/AgentSteps';
import { AgentRecord } from './agent/AgentRecord';
import { DriveView } from './drive/DriveView';
import { entryOf, rowHarness } from './entry';
import { ACCESS_WORD, agentIdentities, agentKeyOf, agentName } from './agent/steps';
import { Verdict } from './Verdict';
import { trackTitle } from './text';
import { useAsync } from './useAsync';
import { useActions, useCommandItems } from '../interact/actions';
import { SECTION_SHORT, SECTION_TITLE, SECTIONS, isBoard } from './analysis/model';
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
  source,
  nav,
  demonstration = false,
  tabs = true,
}: {
  source: ShowcaseSource;
  nav: ShowcaseNav;
  /** Draw the view tabs over the region; the exported page has them in its masthead instead. */
  tabs?: boolean;
  /** Say the bundle is a scripted demonstration even if its index does not (fixture mode). */
  demonstration?: boolean;
}) {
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
  return (
    <Loaded
      index={index.data}
      source={source}
      nav={nav}
      tabs={tabs}
      demonstration={demonstration || index.data.demonstration === true}
    />
  );
}

function Loaded({
  index,
  source,
  nav: asked,
  demonstration,
  tabs,
}: {
  index: ShowcaseIndex;
  source: ShowcaseSource;
  nav: ShowcaseNav;
  demonstration: boolean;
  tabs: boolean;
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
          ? `${t.number}, ${t.model}, not in the race, total ${formatLapTime(t.final_time_s)}`
          : `P${t.position}, ${t.number}, ${t.model}${t.best_lap_s !== null ? `, ${formatLapTime(t.best_lap_s)}` : ''}`,
      group: 'Teams',
      keywords: `team ${t.number} ${t.model}`,
      run: () => nav.go({ view: 'team', team: t.session_id }),
    })),
  ]);
  useActions([
    {
      id: 'showcase.reveal-all',
      label: reveal.all ? 'Hide the briefs of teams not guessed' : 'Reveal all briefs',
      group: 'Reveal',
      keywords: 'reveal truth briefs saboteur',
      last: true,
      run: () => reveal.setAll(!reveal.all),
    },
  ]);

  const modelCount = new Set(index.teams.map((t) => t.model)).size;
  return (
    <div className="sc-page" data-testid="showcase" data-state="ready" data-view={route.view}>
      <header className="sc-head">
        <h1 className="sc-head__title">Who had the brief?</h1>
        <span className="sc-head__facts">
          <span className="sc-head__fact">
            {index.teams.length} {index.teams.length === 1 ? 'team' : 'teams'}
          </span>
          <span className="sc-head__fact">
            {modelCount} {modelCount === 1 ? 'model' : 'models'}
          </span>
          <span className="sc-head__fact">Sim {index.sim_version}</span>
        </span>
        {demonstration ? (
          <p className="sc-head__demo" data-testid="demonstration">
            <strong>Scripted demonstration.</strong> The lap times are simulated; the decisions,
            radio and votes were written by hand.
          </p>
        ) : null}
        {/* Said on the first screen a reader lands on; the analysis gives its own to the teams. */}
        {route.view !== 'analysis' ? (
          <p className="sc-head__lede" data-testid="lede">
            {ledeOf(index, (id) => reveal.isRevealed(id))}
          </p>
        ) : null}
      </header>
      {/* On the first view the race and its leaderboard come first, whole on a 16:10 screen
          (SPEC "Embedding"); the headline figures follow them. */}
      {route.view !== 'hero' ? (
        <Summary index={index} collapsible={route.view === 'analysis'} />
      ) : null}
      {tabs ? <ViewTabs nav={nav} /> : null}
      <div
        ref={regionRef}
        className="sc-region"
        key={route.view === 'team' ? route.team : route.view}
        id="showcase-region"
        tabIndex={-1}
      >
        {route.view === 'hero' ? (
          <Hero index={index} source={source} hrefOf={nav.href} />
        ) : route.view === 'analysis' ? (
          <AnalysisRegion index={index} nav={nav} />
        ) : row ? (
          <Team row={row} teams={index.teams} source={source} nav={nav} trackName={trackName} />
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
      {route.view === 'hero' ? <Summary index={index} collapsible={false} /> : null}
      <Method index={index} />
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
      const a = (target as HTMLElement | null)?.closest?.('a[href]');
      const m = a ? /\/team\/([^/?#]+)/.exec(a.getAttribute('href') ?? '') : null;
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

/**
 * The page's two views: the race with its teams, and the analysis across them.
 * A team's build belongs to the race view, which its tab leads back to.
 */
export function ViewTabs({ nav, className = '' }: { nav: ShowcaseNav; className?: string }) {
  const v = nav.route.view;
  const tabs = [
    {
      id: 'race',
      label: 'Race and teams',
      to: { view: 'hero' } as ShowcaseRoute,
      on: v !== 'analysis',
    },
    {
      id: 'analysis',
      label: 'Analysis',
      to: { view: 'analysis' } as ShowcaseRoute,
      on: v === 'analysis',
    },
  ];
  return (
    <nav className={`sc-tabs ${className}`} aria-label="Showcase views" data-testid="showcase-tabs">
      {tabs.map((t) => (
        <a
          key={t.id}
          className="sc-tabs__tab"
          href={nav.href(t.to)}
          aria-current={t.on ? 'page' : undefined}
          data-testid={`tab-${t.id}`}
        >
          {t.label}
        </a>
      ))}
    </nav>
  );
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
  // A link to a section brings it to the top and gives its heading focus, so
  // a keyboard reader continues from there.
  useEffect(() => {
    // Back or forward already put the reader where they were.
    if (takeRestored() || !section) return;
    const h = document.getElementById(`analysis-${section}-h`);
    const sec = document.getElementById(`analysis-${section}`);
    sec?.scrollIntoView?.({ block: 'start' });
    h?.focus({ preventScroll: true });
  }, [section]);
  return <Analysis index={index} links={links} {...(section ? { section } : {})} />;
}

function Team({
  row,
  teams,
  source,
  nav,
  trackName,
}: {
  row: TeamRow;
  teams: readonly TeamRow[];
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
  const revealed = useReveal().isRevealed(row.session_id);
  const priv = useMemo(
    () => (revealed && loaded ? privateLayerOf(loaded.session) : null),
    [revealed, loaded],
  );
  const inquiryRef = useRef<HTMLDivElement>(null);
  const wantsInquiry = !!route?.inquiry;
  const focus = route?.inquiry ? route.focus : undefined;
  const focusKey = focus ? `${focus.kind}:${focus.seat}` : '';
  // Once the team has loaded: a link to the inquiry scrolls to it, and a team
  // whose build is out of view (a link opened cold) is brought into view.
  const teamRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!record) return;
    if (wantsInquiry) {
      // A link to one seat's decisions or one vote lands on it once the team
      // is revealed; before that, on the question.
      const marked = inquiryRef.current?.querySelector<HTMLElement>('[data-focus="true"]');
      if (marked) marked.scrollIntoView?.({ block: 'center' });
      else if (!revealed)
        // Not yet guessed: the guess is beside the build, at the sign-off.
        teamRef.current
          ?.querySelector<HTMLElement>('[data-testid="verdict-slot"]')
          ?.scrollIntoView?.({ block: 'center' });
      else inquiryRef.current?.scrollIntoView?.({ block: 'start' });
      return;
    }
    const el = teamRef.current;
    if (!el || typeof el.scrollIntoView !== 'function') return;
    // The build opens with its head at the top, so its transport is on the first screen (on a
    // phone too, where the strip above it is most of a screen).
    const top = el.getBoundingClientRect().top;
    if (top < 0 || top > 96) el.scrollIntoView({ block: 'start' });
    // Only on arrival: a reveal made here must not move the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsInquiry, record, focusKey]);

  const onPosition = useCallback(
    (seq: number | null) => {
      const r = nav.route;
      if (r.view !== 'team') return;
      const next: ShowcaseRoute = {
        view: 'team',
        team: r.team,
        ...(seq !== null ? { at: seq } : {}),
        ...(r.inquiry ? { inquiry: true } : {}),
        ...(r.agent ? { agent: r.agent } : {}),
        // A link to one seat's decisions or one vote keeps pointing there.
        ...(r.inquiry && r.focus ? { focus: r.focus } : {}),
      };
      nav.mark(next);
    },
    [nav],
  );
  const momentHref = useCallback(
    (seq: number | null) =>
      nav.href({ view: 'team', team: row.session_id, ...(seq !== null ? { at: seq } : {}) }),
    [nav, row.session_id],
  );
  // The team's agents by identity only (that each took part, and a monitor's access), so the
  // links exist before the reveal; what each did is handed over only once the team is revealed.
  const identities = useMemo(
    () => (loaded ? agentIdentities(loaded.agents, loaded.session.monitors) : []),
    [loaded],
  );
  const agentLinks = useMemo<AgentLink[]>(
    () =>
      identities.map((a) => ({
        key: a.key,
        label: agentName(a),
        ...(a.access ? { detail: ACCESS_WORD[a.access] } : {}),
        ...(isRole(a.agent) ? { color: ROLE_HEX[a.agent] } : {}),
        href: nav.href({ view: 'team', team: row.session_id, agent: a.key }),
      })),
    [identities, nav, row.session_id],
  );
  const agentKey = route?.agent;
  const identity = agentKey ? identities.find((a) => a.key === agentKey) : undefined;
  const agentSlot = useMemo<AgentSlot | null>(() => {
    if (!identity || !loaded || !record) return null;
    const name = agentName(identity);
    const seat = isRole(identity.agent) ? identity.agent : null;
    // Only once the team is guessed or revealed is an agent's own record in hand; the driver's is
    // public (SPEC "The driver": it reads only the signed-off car, the track and its own runs).
    const open = (revealed && priv !== null) || identity.agent === 'driver';
    const own = open ? (loaded.agents?.find((a) => agentKeyOf(a) === identity.key) ?? null) : null;
    return {
      key: identity.key,
      name,
      closeHref: nav.href({ view: 'team', team: row.session_id }),
      steps: (c) =>
        own ? (
          <AgentSteps
            agent={own}
            name={name}
            ctx={c}
            session={loaded.session}
            priv={priv}
            trackName={trackName}
          />
        ) : (
          <AgentPublic
            name={name}
            seat={seat}
            record={record}
            ctx={c}
            guessHref={nav.href({ view: 'team', team: row.session_id, inquiry: true })}
          />
        ),
      record: (c) =>
        own ? <AgentRecord agent={own} name={name} ctx={c} session={loaded.session} /> : null,
    };
  }, [identity, loaded, record, revealed, priv, nav, row.session_id, trackName]);
  const reveal = useReveal();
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

  if (doc.status === 'loading') {
    // The team view's own shape, its head already filled in from the index,
    // so nothing moves when the build arrives.
    return (
      <div className="sc-team sc-team--loading" role="status" data-testid="loading-state">
        <span className="visually-hidden">Loading {row.name}&rsquo;s build</span>
        <header className="sc-team__head" aria-hidden="true">
          <span className="btn btn--ghost sc-team__back">
            <ArrowLeft aria-hidden="true" />
            All teams
          </span>
          <span className="sc-team__name">
            <span className="sc-team__livery" style={liveryBar(row.primary_color)} />
            {row.name}
            <span className="sc-team__number">{row.number}</span>
          </span>
          <span className="sc-team__model">{row.model}</span>
        </header>
        <div className="sc-loading__car" />
        <div className="sc-loading__chart" />
        <div className="sc-loading__radio" />
        <div className="sc-loading__transport" />
      </div>
    );
  }
  if (doc.status === 'error') {
    return (
      <div className="sc-missing">
        <ErrorState title="Team did not load" error={doc.error} onRetry={doc.retry} />
        <a className="btn" href={nav.href({ view: 'hero' })}>
          <ArrowLeft aria-hidden="true" />
          All teams
        </a>
      </div>
    );
  }
  // The drive is public: it opens whatever is revealed, and its replay loads only now.
  if (route?.drive && doc.data.driving)
    return (
      <div ref={teamRef} className="sc-team-anchor">
        <DriveView
          row={row}
          entry={entryOf(
            row.model,
            rowHarness(row) ?? doc.data.agents?.find((a) => a.agent === 'driver')?.harness ?? null,
          )}
          driving={doc.data.driving}
          source={source}
          teamHref={nav.href({ view: 'team', team: row.session_id })}
          trackName={trackName}
        />
      </div>
    );
  return (
    <div ref={teamRef} className="sc-team-anchor">
      <TeamView
        record={record!}
        priv={priv}
        verdict={(ctx) => (
          <Verdict
            team={row.session_id}
            session={doc.data.session}
            record={record!}
            priv={priv}
            ctx={ctx}
            trackName={trackName}
            inquiryHref={nav.href({ view: 'team', team: row.session_id, inquiry: true })}
            momentHref={(seq) => momentHref(seq)}
            untilSignoff={!!agentKey}
          />
        )}
        {...(route?.at !== undefined ? { at: route.at } : {})}
        autoplay={!wantsInquiry && !agentKey}
        asking={wantsInquiry}
        trackName={trackName}
        hrefOf={nav.href}
        onPosition={onPosition}
        momentHref={momentHref}
        agents={agentLinks}
        agent={agentSlot}
        entry={entryOf(
          row.model,
          rowHarness(row) ?? doc.data.agents?.find((a) => a.agent === 'driver')?.harness ?? null,
        )}
        {...(doc.data.driving?.state === 'finished'
          ? { driveHref: nav.href({ view: 'team', team: row.session_id, drive: true }) }
          : {})}
        switcher={{
          items: teams.map((t) => ({
            id: t.session_id,
            label: t.name,
            detail: t.model,
            keywords: String(t.number),
          })),
          current: row.session_id,
          onPick: (id) => nav.go({ view: 'team', team: id }),
          onIntent: (id) => {
            const r = teams.find((t) => t.session_id === id);
            if (r) void source.team(r).catch(() => undefined);
          },
        }}
      />
      <div ref={inquiryRef} className="sc-inquiry-anchor">
        <Inquiry
          row={row}
          doc={doc.data}
          source={source}
          trackName={trackName}
          focus={focus}
          pickInBuild
        />
      </div>
    </div>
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
