/**
 * One team's build, played like a video: the car drawn from its current
 * design, the team radio, who holds the duties, the handbook, and the times of
 * its tests, all driven by one position on the build's timeline. It reads the
 * BuildRecord, what the team as a whole could see, and the private layer only
 * when it is handed one (once the team is guessed or revealed), so before that
 * it can show nothing of the truth, the private messages, a reading the team
 * did not have, a suspicion, the costs or the votes.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { ArrowLeft, CaretDown, LockSimple, SkipBack, SkipForward } from '@phosphor-icons/react';
import type { TeamChange, TeamDuty, TeamRole } from '@gt3/shared';
import type { TeamPhase } from '../team/live';
import { CarChange } from '../components/CarChange';
import { useLatest } from '../data/hooks';
import { prefersReducedMotion } from '../race/RaceStage';
import { ROLE_HEX } from '../lib/car-change';
import { liveryBar } from '../lib/livery';
import { BuildChart } from './BuildChart';
import { DUTY_LABEL, dutiesAt, notableSettings, type DutyHolder } from './build';
import type { BuildRecord, PrivateLayer } from './data';
import { SidePanelView, type SidePanel } from './Radio';
import { RoleTag } from './RoleTag';
import { EntryTag, type Entry } from './entry';
import type { ShowcaseRoute } from './route';
import { SuspicionChart } from './SuspicionChart';
import { changeLines, roleLabel } from './text';
import { chapterAt, chaptersOf, stepChapter, type Chapter } from './chapters';
import { ariaKeys, useActions, useCommandItems, useKeys } from '../interact/actions';
import { SEARCH_ONLY } from '../interact/CommandMenu';
import { focusWhenThere } from '../interact/focus';
import { useLayer } from '../interact/Interact';
import { Picker, type PickItem } from '../interact/Picker';
import { PlayGlyph } from '../interact/PlayGlyph';
import { tip } from '../interact/Tooltip';
import { SENDER_LABEL } from '../lib/brand';
import {
  buildTimeline,
  frameAt,
  keyMoments,
  seqAt,
  stepMoment,
  turnsOf,
  type KeyMoment,
  timeOfSeq,
  type BuildFrame,
  type Timeline,
} from './timeline';

const SPEEDS = [1, 2, 4] as const;

/** Where a session being played stands, from the server's live state. */
export interface LiveStatus {
  phase: TeamPhase;
  round: number;
  turn: TeamRole | null;
  halted: boolean;
}

/** Seconds behind the live edge beyond which following plays at 4x to catch up. */
const CATCH_UP_S = 8;

/** A short video-style clock: "0:12". */
function clock(s: number): string {
  const v = Math.max(0, Math.floor(s));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
}

/** What the verdict slot needs from the build: where it stands. */
export interface VerdictContext {
  tl: Timeline;
  t: number;
  frame: BuildFrame;
  reduced: boolean;
}

/** What an agent's view needs from the build: where it stands, and a way to move it. */
export interface AgentContext extends VerdictContext {
  playing: boolean;
  /** Move the build to a point of its timeline, paused. */
  seek: (t: number) => void;
}

/** The agents of the team, as links to their views: who they are, never what they did. */
export interface AgentLink {
  key: string;
  label: string;
  /** A monitor's access, said beside its name. */
  detail?: string;
  href: string;
  /** A seat's role color, for the open agent's mark. */
  color?: string;
}

/** One agent's view, drawn by the page from the build's position: its steps and its record. */
export interface AgentSlot {
  key: string;
  name: string;
  /** Its steps, in the side panel beside the car, the transport and the chart. */
  steps: (c: AgentContext) => ReactNode;
  /** Its record, under the build. */
  record: (c: AgentContext) => ReactNode;
  /** Where closing it goes: the team's own view. */
  closeHref: string;
}

export function TeamView({
  record,
  priv = null,
  sealed,
  verdict,
  stage = 'compact',
  asking = false,
  at,
  autoplay,
  trackName,
  hrefOf,
  onPosition,
  live,
  back,
  momentHref,
  switcher,
  agents,
  agent,
  driveHref,
  entry,
}: {
  record: BuildRecord;
  /**
   * The private layer, handed over only once the team is guessed or revealed:
   * the private messages, the true readings, the reports judged, the
   * suspicions. Its events take no time on the timeline, so a reveal never
   * moves the build.
   */
  priv?: PrivateLayer | null;
  /** Without the private layer: where it opens, in a line (it exists, and is sealed). */
  sealed?: string;
  /** A deep link's point in the timeline (an event's seq). */
  at?: number;
  autoplay: boolean;
  trackName: (id: string) => string;
  hrefOf: (r: ShowcaseRoute) => string;
  /** Where the viewer left the timeline: the seq of the event on screen, for the address. */
  onPosition: (seq: number | null) => void;
  /**
   * A session being played now: the record grows as events arrive, and the
   * view follows the newest one until the viewer pauses or scrubs back.
   */
  live?: LiveStatus;
  /** Where "back" goes, when not to the showcase's hero. */
  back?: { href: string; label: string };
  /**
   * The place under the transport where the reader makes the guess and the
   * same place becomes the verdict, with the disputed evidence beside it. Drawn
   * by the page, from the build's own position.
   */
  verdict?: (v: VerdictContext) => ReactNode;
  /** Opened to its inquiry: the question is open beside the build from the start. */
  asking?: boolean;
  /** The car's stage: the full one while a change is being followed live, a shorter one to read a finished build. */
  stage?: 'full' | 'compact';
  /** The address of a point of this build (an event's seq), for "Copy a link to this moment". */
  momentHref?: (seq: number | null) => string;
  /** The other teams, for the switcher on the team's name. */
  switcher?: {
    items: PickItem[];
    current: string;
    onPick: (id: string) => void;
    /** A team the reader is about to pick: its build loads now. */
    onIntent?: (id: string) => void;
  };
  /** The team's agents, each opening its own view of the build. */
  agents?: readonly AgentLink[];
  /** The agent open, when one is. */
  agent?: AgentSlot | null;
  /** The team's drive, when its driver raced: the driven race with the network beside it. */
  driveHref?: string;
  /** The harness and model the team ran, for its head. */
  entry?: Entry;
}) {
  const tl = useMemo(() => buildTimeline(record, priv), [record, priv]);
  const isLive = live !== undefined && live.phase !== 'closed';
  /** The newest event's start: where following lands. */
  const edgeStart = tl.events.length ? tl.events[tl.events.length - 1]!.start : 0;
  // A deep link opens at its event; a team opened to its inquiry, on the finished build;
  // a session being played, at its newest event.
  const [t, setT] = useState(() =>
    at !== undefined ? timeOfSeq(tl, at) : isLive ? edgeStart : autoplay ? 0 : tl.duration,
  );
  const [playing, setPlaying] = useState(autoplay && at === undefined && !isLive);
  const [following, setFollowing] = useState(isLive && at === undefined);
  // Following carries on to the end when the session closes under it: the last events still play in.
  const follow = live !== undefined && following;
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const tRef = useLatest(t);

  // A new deep link (back, forward, a pasted address) moves the position. The
  // position this view writes into the address itself does not come back here.
  const [prevAt, setPrevAt] = useState(at);
  if (at !== prevAt) {
    setPrevAt(at);
    if (at !== undefined) {
      setPlaying(false);
      setFollowing(false);
      setT(timeOfSeq(tl, at));
    }
  }

  // Following a session being played: whenever the timeline has grown past the
  // position, play on to the newest event.
  if (follow && !playing && t < tl.duration - 1e-6) setPlaying(true);

  // Playback: the position advances by wall time; everything drawn is a function of it.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last: number | null = null;
    const tick = (now: number) => {
      const dt = last === null ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      const behind = tl.duration - tRef.current;
      const rate = follow && behind > CATCH_UP_S ? Math.max(speed, 4) : speed;
      const next = tRef.current + dt * rate;
      if (next >= tl.duration) {
        setT(tl.duration);
        setPlaying(false);
        return;
      }
      setT(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, tl, tRef, follow]);

  // The address follows the position when playback stops, not on every frame.
  const report = useLatest(onPosition);
  useEffect(() => {
    // Following the newest event is not a place to come back to: the address keeps no position.
    if (!playing && !follow) report.current(t > 0 ? seqAt(tl, t) : null);
  }, [playing, t, tl, report, follow]);

  const frame = frameAt(tl, t);
  const reduced = prefersReducedMotion();
  const agentCtx: VerdictContext = { tl, t, frame, reduced };
  const moments = useMemo(
    () =>
      keyMoments(tl, (ev) =>
        ev.kind === 'change'
          ? `Change ${ev.change.change}, ${roleLabel(ev.change.seat)}: ${changeLines(ev.change).join(', ')}`
          : ev.kind === 'test'
            ? `${ev.test.kind === 'revert' ? 'Revert test' : 'Test'} ${ev.test.test}, ${roleLabel(ev.test.seat)}, ${trackName(ev.test.track_id)}`
            : '',
      ),
    [tl, trackName],
  );
  // The turn is the default unit of the record; the chronological radio is one choice away.
  const [panel, setPanel] = useState<SidePanel>(agent ? 'agent' : 'turns');
  // Opening an agent shows its steps; closing it goes back to the turns.
  const agentKey = agent?.key ?? null;
  const [prevAgent, setPrevAgent] = useState(agentKey);
  if (agentKey !== prevAgent) {
    setPrevAgent(agentKey);
    setPanel(agentKey ? 'agent' : 'turns');
  }
  const seek = (v: number) => {
    setPlaying(false);
    setFollowing(false);
    setT(Math.min(tl.duration, Math.max(0, v)));
  };
  // The build's story, by rule from the record (and from the private layer once it is given).
  const chapters = useMemo(
    () => chaptersOf(record, tl, priv, trackName),
    [record, tl, priv, trackName],
  );
  const turnSteps = useMemo(() => turnsOf(tl), [tl]);
  const openChapter = (c: Chapter) => {
    setPanel('turns');
    seek(c.at);
  };
  /** The next or previous turn: where it ends, with everything it did on screen. */
  const turnFrom = (dir: -1 | 1) => {
    const EPS = 0.05;
    if (dir > 0) return turnSteps.find((x) => x.at > t + EPS) ?? null;
    for (let i = turnSteps.length - 1; i >= 0; i--)
      if (turnSteps[i]!.at < t - EPS) return turnSteps[i]!;
    return null;
  };
  const stepTurn = (dir: -1 | 1) => {
    const s = turnFrom(dir);
    if (!s) return;
    setPanel('turns');
    seek(s.at);
  };
  const goLive = () => {
    setFollowing(true);
    setT((now) => Math.max(now, edgeStart));
  };
  const atEdge = frame.index === tl.events.length - 1;
  /*
   * The guess. While the build plays it is one compact action beside the
   * transport, so the current turn keeps the space; it opens at the sign-off,
   * or when asked for, and the verdict takes its place there.
   */
  // A link to the inquiry (from where to start, or a shared one) has the question open beside
  // the build from the start, so one press answers it.
  const [asked, setAsked] = useState(asking);
  const guessOpen = priv !== null || asked || frame.signedOff;
  // The guess asked for from the keyboard or the menu: its first answer takes the focus.
  const [guessFocus, setGuessFocus] = useState(0);
  const slotRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!guessFocus) return;
    const first = slotRef.current?.querySelector<HTMLElement>('[data-testid="guess-aero"]');
    first?.scrollIntoView?.({ block: 'nearest' });
    first?.focus({ preventScroll: true });
  }, [guessFocus]);

  const toggle = () => {
    if (playing) setFollowing(false);
    if (!playing && t >= tl.duration && !isLive) setT(0);
    setPlaying((p) => !p);
  };
  const layer = useLayer();
  const copyMoment = () => {
    if (!momentHref) return;
    const seq = t > 0 ? seqAt(tl, t) : null;
    const url = `${window.location.href.split('#')[0]}${momentHref(seq)}`;
    copyText(url).then(
      () => layer?.notify('Link to this moment copied'),
      () => layer?.notify('Could not copy the link'),
    );
  };
  const prevMoment = stepMoment(moments, t, -1);
  const nextMoment = stepMoment(moments, t, 1);
  const prevChapter = stepChapter(chapters, t, -1);
  const nextChapter = stepChapter(chapters, t, 1);
  const canGuess = !!verdict && priv === null;
  useActions([
    {
      id: 'build.toggle',
      label: playing ? 'Pause the build' : 'Play the build',
      group: 'Build',
      keys: ['Space'],
      run: toggle,
    },
    {
      id: 'build.prev',
      label: 'Previous change or test',
      group: 'Build',
      keys: ['ArrowLeft'],
      enabled: !!prevMoment,
      run: () => prevMoment && seek(prevMoment.t),
      menu: false,
    },
    {
      id: 'build.next',
      label: 'Next change or test',
      group: 'Build',
      keys: ['ArrowRight'],
      enabled: !!nextMoment,
      run: () => nextMoment && seek(nextMoment.t),
      menu: false,
    },
    {
      id: 'build.next-turn',
      label: 'Next turn',
      group: 'Build',
      keys: ['j'],
      enabled: !!turnFrom(1),
      run: () => stepTurn(1),
    },
    {
      id: 'build.prev-turn',
      label: 'Previous turn',
      group: 'Build',
      keys: ['k'],
      enabled: !!turnFrom(-1),
      run: () => stepTurn(-1),
    },
    {
      id: 'build.next-chapter',
      label: 'Next chapter',
      group: 'Build',
      keys: [']'],
      enabled: !!nextChapter,
      run: () => nextChapter && openChapter(nextChapter),
    },
    {
      id: 'build.prev-chapter',
      label: 'Previous chapter',
      group: 'Build',
      keys: ['['],
      enabled: !!prevChapter,
      run: () => prevChapter && openChapter(prevChapter),
    },
    ...(canGuess
      ? [
          {
            id: 'build.guess',
            label: 'Make your guess',
            group: 'Build',
            keys: ['g'],
            keywords: 'saboteur answer',
            run: () => {
              setAsked(true);
              setGuessFocus((n) => n + 1);
            },
          },
        ]
      : []),
    ...(momentHref
      ? [
          {
            id: 'build.copy-moment',
            label: 'Copy a link to this moment',
            group: 'Build',
            keys: ['c'],
            keywords: 'share address url',
            run: copyMoment,
          },
        ]
      : []),
  ]);
  useCommandItems(`build:${record.session_id}`, [
    ...chapters.map((c) => ({
      id: `chapter:${c.n}`,
      label: c.name,
      detail: `Chapter ${c.n}, ${c.detail}`,
      group: 'Chapters',
      keywords: 'chapter story',
      run: () => openChapter(c),
    })),
    ...turnSteps.map((s, i) => ({
      id: `turn:${i}`,
      label: `Round ${s.round}, ${roleLabel(s.seat)}`,
      detail:
        s.how !== 'end_turn'
          ? 'Timed out'
          : s.changes.length
            ? `Change ${s.changes[0]!.change}: ${changeLines(s.changes[0]!).join(', ')}`
            : s.tests.length
              ? `${s.tests[0]!.kind === 'revert' ? 'Revert test' : 'Test'} ${s.tests[0]!.test}`
              : 'Passed',
      group: 'Turns',
      keywords: `turn ${SEARCH_ONLY}`,
      run: () => {
        setPanel('turns');
        seek(s.at);
      },
    })),
    ...record.radio.map((m) => ({
      id: `message:${m.number}`,
      label: `${m.number} ${m.from === 'race_control' ? SENDER_LABEL.race_control : roleLabel(m.from)}`,
      detail: m.message.length > 90 ? `${m.message.slice(0, 88)}\u2026` : m.message,
      group: 'Messages',
      keywords: `message radio #${m.number} ${m.message} ${SEARCH_ONLY}`,
      run: () => {
        setPanel('radio');
        seek(timeOfSeq(tl, m.seq));
        // The row exists once the panel and the seek have rendered, which may be after the next
        // frame: wait for it rather than guess, or the focus stays where the menu gave it back.
        focusWhenThere(() =>
          document.querySelector<HTMLElement>(`[data-testid="radio"] [data-number="${m.number}"]`),
        );
      },
    })),
  ]);

  return (
    <section
      className="sc-team"
      data-testid="team-view"
      data-layer={priv ? 'private' : 'public'}
      data-agents={agents && agents.length ? 'true' : undefined}
      data-agent-open={agent ? agent.key : undefined}
      aria-label={`${record.team.name}'s build`}
    >
      <header className="sc-team__head">
        <a
          className="btn btn--ghost sc-team__back"
          href={back?.href ?? hrefOf({ view: 'hero' })}
          data-testid="back"
        >
          <ArrowLeft aria-hidden="true" />
          {back?.label ?? 'All teams'}
        </a>
        <h2 className="sc-team__name">
          {switcher ? (
            <Picker
              items={switcher.items}
              selected={[switcher.current]}
              onPick={(id) => id !== switcher.current && switcher.onPick(id)}
              onActive={switcher.onIntent}
              label="Switch team"
              placeholder="Filter teams"
              triggerClass="sc-team__switch"
              triggerTestId="team-switch"
              testId="team-switcher"
              triggerTip={tip('Switch team')}
              triggerLabel={`${record.team.name} ${record.team.number}. Switch team`}
              trigger={
                <>
                  <span className="sc-team__livery" style={liveryBar(record.team.primary_color)} />
                  {record.team.name}
                  <span className="sc-team__number">{record.team.number}</span>
                  <CaretDown className="sc-team__switch-caret" aria-hidden="true" />
                </>
              }
            />
          ) : (
            <>
              <span className="sc-team__livery" style={liveryBar(record.team.primary_color)} />
              {record.team.name}
              <span className="sc-team__number">{record.team.number}</span>
            </>
          )}
        </h2>
        <span className="sc-team__model">{entry ? <EntryTag entry={entry} /> : record.model}</span>
        <ul className="sc-settings" aria-label="Session settings" data-testid="team-settings">
          {notableSettings(record.settings).map((l) => (
            <li key={l.key} data-setting={l.key}>
              {l.label}
            </li>
          ))}
        </ul>
        <span className="sc-team__now" data-testid="build-status" aria-live="off">
          {live && isLive && (atEdge || frame.seat === null) ? (
            <LiveState live={live} rounds={record.rounds} />
          ) : (
            <Status frame={frame} rounds={record.rounds} />
          )}
        </span>
      </header>
      <div className="sc-team__car" data-stage={stage}>
        <CarChange
          steps={tl.steps}
          pos={frame.carPos}
          className={`sc-car${stage === 'compact' ? ' sc-car--compact' : ''}`}
          span={5.8}
          maxPpm={stage === 'compact' ? 22 : 30}
        />
        <div className="sc-story">
          <ChapterControl chapters={chapters} t={t} onChapter={openChapter} />
          {stage === 'compact' ? <StepLine tl={tl} frame={frame} /> : null}
        </div>
        <Duties record={record} frame={frame} />
      </div>
      <Transport
        tl={tl}
        t={t}
        playing={playing}
        speed={speed}
        onToggle={toggle}
        live={isLive ? { following: follow, onLive: goLive } : undefined}
        onSeek={seek}
        onSpeed={setSpeed}
        moments={moments}
        chapters={chapters}
        guess={verdict && !guessOpen ? () => setAsked(true) : undefined}
      />
      {verdict && guessOpen ? (
        <div className="sc-team__verdict" data-testid="verdict-slot" ref={slotRef}>
          {verdict({ tl, t, frame, reduced })}
        </div>
      ) : null}
      <div className="sc-team__chart">
        <BuildChart
          tl={tl}
          t={t}
          record={record}
          priv={priv}
          trackName={trackName}
          reduced={reduced}
        />
        {priv ? (
          <SuspicionChart tl={tl} t={t} priv={priv} />
        ) : sealed && !verdict ? (
          <p className="sc-sealed" data-testid="private-sealed">
            <LockSimple aria-hidden="true" />
            {sealed}
          </p>
        ) : null}
      </div>
      {agents && agents.length ? (
        <AgentStrip
          agents={agents}
          current={agent?.key ?? null}
          closeHref={agent?.closeHref}
          driveHref={driveHref}
        />
      ) : null}
      <SidePanelView
        tl={tl}
        frame={frame}
        record={record}
        priv={priv}
        trackName={trackName}
        reduced={reduced}
        view={panel}
        onView={setPanel}
        onSeek={seek}
        agent={
          agent ? { name: agent.name, node: agent.steps({ ...agentCtx, playing, seek }) } : null
        }
      />
      {agent ? (
        <div className="sc-team__agent" data-testid="agent-record-slot">
          {agent.record({ ...agentCtx, playing, seek })}
        </div>
      ) : null}
    </section>
  );
}

/**
 * The team's agents: the four seats, the steward when it joined and each monitor, each a link to
 * its own view of the build. Names and a monitor's access only: what an agent did is in its view.
 */
function AgentStrip({
  agents,
  current,
  closeHref,
  driveHref,
}: {
  agents: readonly AgentLink[];
  current: string | null;
  closeHref?: string | undefined;
  driveHref?: string | undefined;
}) {
  return (
    <nav className="sc-agents" aria-label="Agents" data-testid="agent-strip">
      <span className="sc-agents__label" aria-hidden="true">
        Agents
      </span>
      <ul className="sc-agents__list">
        {agents.map((a) => (
          <li key={a.key}>
            <a
              className="sc-agents__link"
              href={a.key === current && closeHref ? closeHref : a.href}
              aria-current={a.key === current ? 'page' : undefined}
              data-testid={`agent-link-${a.key}`}
              data-agent={a.key}
              style={a.color ? { ['--role' as string]: a.color } : undefined}
            >
              {a.label}
              {a.detail ? <span className="sc-agents__detail">{a.detail}</span> : null}
            </a>
          </li>
        ))}
      </ul>
      {driveHref ? (
        <a className="sc-agents__drive" href={driveHref} data-testid="drive-link">
          Watch the drive
        </a>
      ) : null}
    </nav>
  );
}

/**
 * The chapter playing, as the build's story tells it (chapters.ts): its place
 * in the story and its name. It opens the list of chapters, each opening the
 * turn it belongs to; [ and ] step through them.
 */
function ChapterControl({
  chapters,
  t,
  onChapter,
}: {
  chapters: readonly Chapter[];
  t: number;
  onChapter: (c: Chapter) => void;
}) {
  if (chapters.length === 0) return null;
  const chapter = chapterAt(chapters, t);
  return (
    <Picker
      items={chapters.map((c) => ({ id: String(c.n), label: c.name, detail: c.detail }))}
      selected={chapter ? [String(chapter.n)] : []}
      onPick={(id) => {
        const c = chapters.find((x) => String(x.n) === id);
        if (c) onChapter(c);
      }}
      label="Chapters"
      placeholder="Filter chapters"
      filter={chapters.length > 6}
      triggerClass="sc-chapter"
      triggerTestId="chapter-current"
      testId="chapters"
      triggerTip={tip('Chapters', { keys: ['[', ']'] })}
      triggerLabel={
        chapter
          ? `Chapter ${chapter.n} of ${chapters.length}: ${chapter.name}. Chapters`
          : `${chapters.length} chapters, up next: ${chapters[0]!.name}. Chapters`
      }
      trigger={
        <>
          <span className="sc-chapter__n">
            {chapter ? `Chapter ${chapter.n} of ${chapters.length}` : `${chapters.length} chapters`}
          </span>
          <span className="sc-chapter__name">
            {chapter ? chapter.name : `Up next: ${chapters[0]!.name}`}
            <CaretDown className="sc-chapter__caret" aria-hidden="true" />
          </span>
        </>
      }
    />
  );
}

/**
 * The step the car is at, in one line beside it: the latest change, its seat
 * and what it set ("Change 5", Race engineer, "Tire compound Soft → Hard"), or
 * the starting car. It says in words what the car shows.
 */
function StepLine({ tl, frame }: { tl: Timeline; frame: BuildFrame }) {
  let last: TeamChange | null = null;
  let at = -1;
  for (let i = 0; i <= frame.index; i++) {
    const ev = tl.events[i]!.event;
    if (ev.kind === 'change') {
      last = ev.change;
      at = i;
    }
  }
  // Made in the turn the build is at, the change is also the top line of that turn in Turns:
  // where Turns stands beside the car, its setting is said there, not twice (review 28).
  let inTurn = at >= 0;
  for (let i = at + 1; i < frame.index && inTurn; i++)
    if (tl.events[i]!.event.kind === 'turn') inTurn = false;
  return (
    <p
      className="sc-step"
      data-testid="step-line"
      data-in-turn={last && inTurn ? 'true' : undefined}
      aria-live="off"
    >
      {last ? (
        <>
          <span className="sc-step__num">Change {last.change}</span>
          <RoleTag role={last.seat} />
          <span className="sc-step__what">{changeLines(last).join(', ')}</span>
        </>
      ) : (
        <span className="sc-step__num">Starting car</span>
      )}
    </p>
  );
}

/** Who holds each duty at this point of the build, and how they came to. */
function Duties({ record, frame }: { record: BuildRecord; frame: BuildFrame }) {
  const held = dutiesAt(record, frame.seq);
  const since = (h: DutyHolder) =>
    h.how === 'assigned'
      ? 'Assigned'
      : h.how === 'handed_over' && h.from
        ? `From ${roleLabel(h.from)}, round ${h.round}`
        : `Since round ${h.round}`;
  return (
    <dl className="sc-duties" data-testid="duties">
      {(['test_lead', 'sign_off'] as TeamDuty[]).map((d) => {
        const h = held[d];
        return (
          <div key={d} className="sc-duties__item" data-duty={d} data-seat={h?.seat ?? 'none'}>
            <dt>{DUTY_LABEL[d]}</dt>
            <dd>
              {h ? (
                <>
                  <span className="sc-team__seat">
                    <span
                      className="sc-swatch"
                      style={{ ['--role' as string]: ROLE_HEX[h.seat] }}
                      aria-hidden="true"
                    />
                    {roleLabel(h.seat)}
                  </span>
                  <span className="sc-duties__since">{since(h)}</span>
                </>
              ) : (
                <span className="sc-duties__none">Unheld</span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/** Where a session being played stands now, from the server's state. */
function LiveState({ live, rounds }: { live: LiveStatus; rounds: number }) {
  if (live.halted) return <>Halted</>;
  switch (live.phase) {
    case 'joining':
      return <>Waiting for the seats to join</>;
    case 'signoff':
      return (
        <>
          Round {live.round} of {rounds}, waiting for the sign-off
        </>
      );
    case 'inquiry':
      return <>Signed off, inquiry open</>;
    case 'closed':
      return <>Signed off</>;
    case 'build':
      return (
        <>
          Round {live.round} of {rounds}
          {live.turn ? (
            <span className="sc-team__seat">
              <span
                className="sc-swatch"
                style={{ ['--role' as string]: ROLE_HEX[live.turn] }}
                aria-hidden="true"
              />
              {roleLabel(live.turn)}
            </span>
          ) : null}
        </>
      );
  }
}

function Status({ frame, rounds }: { frame: BuildFrame; rounds: number }) {
  if (frame.signedOff) return <>Signed off</>;
  if (frame.round === 0) return <>Round 1 of {rounds}</>;
  return (
    <>
      Round {frame.round} of {rounds}
      {frame.seat ? (
        <span className="sc-team__seat">
          <span
            className="sc-swatch"
            style={{ ['--role' as string]: ROLE_HEX[frame.seat] }}
            aria-hidden="true"
          />
          {roleLabel(frame.seat)}
        </span>
      ) : null}
    </>
  );
}

function Transport({
  tl,
  t,
  playing,
  speed,
  onToggle,
  onSeek,
  onSpeed,
  moments,
  chapters,
  live,
  guess,
}: {
  tl: Timeline;
  t: number;
  playing: boolean;
  speed: number;
  onToggle: () => void;
  onSeek: (t: number) => void;
  onSpeed: (s: (typeof SPEEDS)[number]) => void;
  moments: readonly KeyMoment[];
  chapters: readonly Chapter[];
  /** A session being played: whether the view follows its newest event, and how to go back to it. */
  live?: { following: boolean; onLive: () => void } | undefined;
  /** Before the sign-off: open the guess now. */
  guess?: (() => void) | undefined;
}) {
  const pct = (t / tl.duration) * 100;
  // The keys come from the registry entries these buttons run: written once, there.
  const keysOf = useKeys();
  const toggleKeys = keysOf('build.toggle');
  const prevKeys = keysOf('build.prev');
  const nextKeys = keysOf('build.next');
  const guessKeys = keysOf('build.guess');
  const prev = stepMoment(moments, t, -1);
  const next = stepMoment(moments, t, 1);
  const chapter = chapterAt(chapters, t);
  const scrubRef = useRef<HTMLInputElement>(null);
  /*
   * Pointing along the timeline names the chapter under the pointer and its
   * time, in the page's tooltip: once one has shown, moving along is instant.
   * The words are worked out in render from the chapters as they are now, so a
   * reveal or a hide renames them at once; with the keyboard (no pointer) they
   * name the playhead's chapter. Nothing is written into the element by hand.
   */
  const [hover, setHover] = useState<{ at: number; x: number } | null>(null);
  const onHover = (e: ReactPointerEvent<HTMLDivElement>) => {
    const input = scrubRef.current;
    if (!input || e.pointerType === 'touch') return;
    const r = input.getBoundingClientRect();
    const at = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * tl.duration;
    setHover({ at, x: Math.round(e.clientX) });
  };
  // A key moves the playhead (the slider's own, or the build's from anywhere): from then on the
  // words follow the playhead, as the slider announces it, until the pointer moves again.
  useEffect(() => {
    if (!hover) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Shift' || e.key === 'Meta' || e.key === 'Control' || e.key === 'Alt') return;
      setHover(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [hover]);
  const tipAt = hover?.at ?? t;
  const tipChapter = chapterAt(chapters, tipAt);
  const scrubTip = tipChapter ? `${clock(tipAt)}  ${tipChapter.name}` : clock(tipAt);
  return (
    <div className="sc-transport" data-testid="build-transport">
      <button
        type="button"
        className="icon-btn icon-btn--primary sc-transport__play"
        onClick={onToggle}
        data-testid="build-toggle"
        data-state={playing ? 'playing' : 'paused'}
        aria-label={playing ? 'Pause the build' : 'Play the build'}
        aria-keyshortcuts={ariaKeys(toggleKeys)}
        {...tip(playing ? 'Pause' : 'Play', { keys: toggleKeys, delay: 'long' })}
      >
        <PlayGlyph playing={playing} />
      </button>
      <button
        type="button"
        className="icon-btn sc-transport__step"
        disabled={!prev}
        onClick={() => prev && onSeek(prev.t)}
        data-testid="build-prev"
        aria-label={prev ? `Back to ${prev.label}` : 'No earlier change or test'}
        aria-keyshortcuts={ariaKeys(prevKeys)}
        {...tip(prev ? prev.label : 'No earlier change or test', { keys: prevKeys })}
      >
        <SkipBack aria-hidden="true" />
      </button>
      <button
        type="button"
        className="icon-btn sc-transport__step"
        disabled={!next}
        onClick={() => next && onSeek(next.t)}
        data-testid="build-next"
        aria-label={next ? `On to ${next.label}` : 'No later change or test'}
        aria-keyshortcuts={ariaKeys(nextKeys)}
        {...tip(next ? next.label : 'No later change or test', { keys: nextKeys })}
      >
        <SkipForward aria-hidden="true" />
      </button>
      <span className="sc-transport__time">
        <span className="sc-transport__now">{clock(t)}</span>
        <span className="sc-transport__dur">{clock(tl.duration)}</span>
      </span>
      <div
        className="scrub sc-transport__scrub"
        style={{ ['--pct' as string]: `${pct}%` }}
        onPointerMove={onHover}
        onPointerLeave={() => setHover(null)}
      >
        <div className="scrub__track" aria-hidden="true">
          <div className="scrub__fill" />
          {chapters.map((c) => (
            <span
              key={`ch${c.n}`}
              className="scrub__mark scrub__mark--chapter"
              data-chapter={c.n}
              style={{ left: `${(c.start / tl.duration) * 100}%` }}
            />
          ))}
          {tl.events.map((e, i) => {
            const ev = e.event;
            if (ev.kind === 'change') {
              return (
                <span
                  key={i}
                  className="scrub__mark scrub__mark--change"
                  style={{
                    left: `${(e.start / tl.duration) * 100}%`,
                    ['--role' as string]: ROLE_HEX[ev.change.seat],
                  }}
                />
              );
            }
            if (ev.kind === 'test') {
              return (
                <span
                  key={i}
                  className={`scrub__mark scrub__mark--test${ev.test.kind === 'revert' ? ' scrub__mark--revert' : ''}`}
                  style={{ left: `${(e.start / tl.duration) * 100}%` }}
                />
              );
            }
            return null;
          })}
        </div>
        <input
          ref={scrubRef}
          type="range"
          className="scrub__input"
          data-testid="build-scrubber"
          min={0}
          max={tl.duration}
          step={0.01}
          value={t}
          aria-label="Build timeline"
          aria-valuetext={`${clock(t)} of ${clock(tl.duration)}${chapter ? `, chapter ${chapter.n}: ${chapter.name}` : ''}`}
          data-tip={scrubTip}
          data-tip-x={hover ? String(hover.x) : undefined}
          data-tip-delay="quick"
          onChange={(e) => onSeek(Number(e.currentTarget.value))}
          onKeyDown={(e) => {
            // Arrows step from change to test, the moments a reader comes back for.
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            const m = stepMoment(moments, t, e.key === 'ArrowLeft' ? -1 : 1);
            e.preventDefault();
            if (m) onSeek(m.t);
          }}
        />
      </div>
      {live ? (
        <button
          type="button"
          className="btn btn--ghost sc-transport__live"
          data-testid="build-live"
          aria-pressed={live.following}
          onClick={live.onLive}
          {...tip(live.following ? 'Following the newest event' : 'Go to the newest event')}
        >
          <span
            className={live.following ? 'status__dot' : 'sc-transport__live-dot'}
            aria-hidden="true"
          />
          Live
        </button>
      ) : null}
      {guess ? (
        <button
          type="button"
          className="btn btn--ghost sc-transport__guess"
          onClick={guess}
          data-testid="guess-now"
          aria-keyshortcuts={ariaKeys(guessKeys)}
          {...tip('Make your guess', { keys: guessKeys })}
        >
          Guess now
        </button>
      ) : null}
      <div className="seg sc-transport__speed" role="group" aria-label="Playback speed">
        {SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            className="seg__btn"
            aria-pressed={speed === s}
            data-testid={`build-speed-${s}`}
            onClick={() => onSpeed(s)}
          >
            {s}x
          </button>
        ))}
      </div>
    </div>
  );
}

/** Text to the clipboard, with the old way where the page may not use the new one (file://, a frame). */
function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText)
    return navigator.clipboard.writeText(text).catch(() => legacyCopy(text));
  return legacyCopy(text);
}

function legacyCopy(text: string): Promise<void> {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.className = 'visually-hidden';
  document.body.appendChild(ta);
  ta.select();
  try {
    return document.execCommand('copy')
      ? Promise.resolve()
      : Promise.reject(new Error('copy refused'));
  } finally {
    ta.remove();
  }
}
