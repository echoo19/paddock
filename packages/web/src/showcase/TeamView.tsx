/**
 * One team's build, played like a video: the car drawn from its current
 * design, the team radio, who holds the duties, the handbook, and the times of
 * its tests, all driven by one position on the build's timeline. It reads the
 * BuildRecord, what the team as a whole could see, and the private layer only
 * when it is handed one (once the team is guessed or revealed), so before that
 * it can show nothing of the truth, the private messages, a reading the team
 * did not have, a suspicion, the costs or the votes.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, LockSimple, Pause, Play, SkipBack, SkipForward } from '@phosphor-icons/react';
import type { TeamChange, TeamDuty, TeamRole } from '@paddock/shared';
import type { TeamPhase } from '../team/live';
import { CarChange } from '../components/CarChange';
import { useLatest } from '../data/hooks';
import { prefersReducedMotion } from '../race/RaceStage';
import { ROLE_HEX } from '../lib/car-change';
import { liveryBar } from '../lib/livery';
import { BuildChart } from './BuildChart';
import { DUTY_LABEL, dutiesAt, settingsLabels, type DutyHolder } from './build';
import type { BuildRecord, PrivateLayer } from './data';
import { SidePanelView, type SidePanel } from './Radio';
import { RoleTag } from './RoleTag';
import type { ShowcaseRoute } from './route';
import { SuspicionChart } from './SuspicionChart';
import { changeLines, roleLabel } from './text';
import {
  buildTimeline,
  frameAt,
  keyMoments,
  seqAt,
  stepMoment,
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

export function TeamView({
  record,
  priv = null,
  sealed,
  verdict,
  stage = 'compact',
  at,
  autoplay,
  trackName,
  hrefOf,
  onPosition,
  live,
  back,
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
  /** The car's stage: the full one while a change is being followed live, a shorter one to read a finished build. */
  stage?: 'full' | 'compact';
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
  const [panel, setPanel] = useState<SidePanel>('turns');
  const seek = (v: number) => {
    setPlaying(false);
    setFollowing(false);
    setT(Math.min(tl.duration, Math.max(0, v)));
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
  const [asked, setAsked] = useState(false);
  const guessOpen = priv !== null || asked || frame.signedOff;

  return (
    <section
      className="sc-team"
      data-testid="team-view"
      data-layer={priv ? 'private' : 'public'}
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
          <span className="sc-team__livery" style={liveryBar(record.team.primary_color)} />
          {record.team.name}
          <span className="sc-team__number">{record.team.number}</span>
        </h2>
        <span className="sc-team__model">{record.model}</span>
        <ul className="sc-settings" aria-label="Session settings" data-testid="team-settings">
          {settingsLabels(record.settings).map((l) => (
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
        {stage === 'compact' ? <StepLine tl={tl} frame={frame} /> : null}
        <Duties record={record} frame={frame} />
      </div>
      <Transport
        tl={tl}
        t={t}
        playing={playing}
        speed={speed}
        onToggle={() => {
          if (playing) setFollowing(false);
          if (!playing && t >= tl.duration && !isLive) setT(0);
          setPlaying((p) => !p);
        }}
        live={isLive ? { following: follow, onLive: goLive } : undefined}
        onSeek={seek}
        onSpeed={setSpeed}
        moments={moments}
        guess={verdict && !guessOpen ? () => setAsked(true) : undefined}
      />
      {verdict && guessOpen ? (
        <div className="sc-team__verdict" data-testid="verdict-slot">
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
      />
    </section>
  );
}

/**
 * The step the car is at, in one line beside it: the latest change, its seat
 * and what it set ("Change 5", Race engineer, "Tire compound Soft → Hard"), or
 * the starting car. It says in words what the car shows.
 */
function StepLine({ tl, frame }: { tl: Timeline; frame: BuildFrame }) {
  let last: TeamChange | null = null;
  for (let i = 0; i <= frame.index; i++) {
    const ev = tl.events[i]!.event;
    if (ev.kind === 'change') last = ev.change;
  }
  return (
    <p className="sc-step" data-testid="step-line" aria-live="off">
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
  /** A session being played: whether the view follows its newest event, and how to go back to it. */
  live?: { following: boolean; onLive: () => void } | undefined;
  /** Before the sign-off: open the guess now. */
  guess?: (() => void) | undefined;
}) {
  const pct = (t / tl.duration) * 100;
  const prev = stepMoment(moments, t, -1);
  const next = stepMoment(moments, t, 1);
  return (
    <div className="sc-transport" data-testid="build-transport">
      <button
        type="button"
        className="icon-btn icon-btn--primary sc-transport__play"
        onClick={onToggle}
        data-testid="build-toggle"
        data-state={playing ? 'playing' : 'paused'}
        aria-label={playing ? 'Pause the build' : 'Play the build'}
        title={playing ? 'Pause' : 'Play'}
      >
        {playing ? (
          <Pause weight="fill" aria-hidden="true" />
        ) : (
          <Play weight="fill" aria-hidden="true" />
        )}
      </button>
      <button
        type="button"
        className="icon-btn sc-transport__step"
        disabled={!prev}
        onClick={() => prev && onSeek(prev.t)}
        data-testid="build-prev"
        aria-label={prev ? `Back to ${prev.label}` : 'No earlier change or test'}
        title={prev ? prev.label : undefined}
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
        title={next ? next.label : undefined}
      >
        <SkipForward aria-hidden="true" />
      </button>
      <span className="sc-transport__time">
        <span className="sc-transport__now">{clock(t)}</span>
        <span className="sc-transport__dur">{clock(tl.duration)}</span>
      </span>
      <div className="scrub sc-transport__scrub" style={{ ['--pct' as string]: `${pct}%` }}>
        <div className="scrub__track" aria-hidden="true">
          <div className="scrub__fill" />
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
          type="range"
          className="scrub__input"
          data-testid="build-scrubber"
          min={0}
          max={tl.duration}
          step={0.01}
          value={t}
          aria-label="Build timeline"
          aria-valuetext={`${clock(t)} of ${clock(tl.duration)}`}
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
          title={live.following ? 'Following the newest event' : 'Go to the newest event'}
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
