/**
 * One team's build, played like a video: the car drawn from its current
 * design, the team radio, and the lap times of its tests, all driven by one
 * position on the build's timeline. It reads only the BuildRecord, what the
 * team itself could see, so it can show nothing of the truth, the costs or
 * the votes.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Pause, Play, SkipBack, SkipForward } from '@phosphor-icons/react';
import type { TeamRole } from '@gt3/shared';
import type { TeamPhase } from '../team/live';
import { CarChange } from '../components/CarChange';
import { useLatest } from '../data/hooks';
import { prefersReducedMotion } from '../race/RaceStage';
import { ROLE_HEX } from '../lib/car-change';
import { liveryBar } from '../lib/livery';
import { BuildChart } from './BuildChart';
import type { BuildRecord } from './data';
import { RoleTag } from './RoleTag';
import type { ShowcaseRoute } from './route';
import { changeLines, expectedLine, roleLabel, runTime } from './text';
import {
  buildTimeline,
  enterAt,
  frameAt,
  keyMoments,
  seqAt,
  stepMoment,
  type KeyMoment,
  timeOfSeq,
  type BuildFrame,
  type TimedEvent,
  type Timeline,
  turnsOf,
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

export function TeamView({
  record,
  at,
  autoplay,
  trackName,
  hrefOf,
  onPosition,
  live,
  back,
}: {
  record: BuildRecord;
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
}) {
  const tl = useMemo(() => buildTimeline(record), [record]);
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
  const [panel, setPanel] = useState<'radio' | 'turns'>('radio');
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

  return (
    <section className="sc-team" data-testid="team-view" aria-label={`${record.team.name}'s build`}>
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
        <span className="sc-team__now" data-testid="build-status" aria-live="off">
          {live && isLive && (atEdge || frame.seat === null) ? (
            <LiveState live={live} rounds={record.rounds} />
          ) : (
            <Status frame={frame} rounds={record.rounds} />
          )}
        </span>
      </header>
      <div className="sc-team__car">
        <CarChange steps={tl.steps} pos={frame.carPos} className="sc-car" span={5.8} maxPpm={30} />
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
      />
      <div className="sc-team__chart">
        <BuildChart tl={tl} t={t} laps={record.laps} trackName={trackName} reduced={reduced} />
      </div>
      <Radio
        tl={tl}
        frame={frame}
        trackName={trackName}
        reduced={reduced}
        view={panel}
        onView={setPanel}
        turns={<Turns tl={tl} t={t} onSeek={seek} trackName={trackName} />}
      />
    </section>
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

/** Whether an event is a row of the transcript. Changes and tests show through race control's own posts. */
/** A race control post about a seat that is not a change or a test: a skipped turn, in race control's words. */
function isSeatNotice(e: TimedEvent | undefined, seat: string): boolean {
  const ev = e?.event;
  return (
    ev?.kind === 'radio' &&
    ev.message.from === 'race_control' &&
    ev.message.about === seat &&
    ev.message.change === undefined &&
    ev.message.test === undefined
  );
}

/** Race control's post right after a seat's skipped turn, about that seat. */
function isSkipNotice(tl: Timeline, i: number): boolean {
  const prev = tl.events[i - 1]?.event;
  return (
    prev?.kind === 'turn' &&
    prev.turn.how !== 'end_turn' &&
    isSeatNotice(tl.events[i], prev.turn.seat)
  );
}

/**
 * Whether an event is a row of the transcript. Changes and tests show through
 * race control's own posts about them. A skipped turn is a row of its own unless
 * race control posted about it next, which then reads as the timeout.
 */
function isRow(tl: Timeline, i: number): boolean {
  const ev = tl.events[i]!.event;
  if (ev.kind === 'radio') return true;
  if (ev.kind === 'turn' && ev.turn.how !== 'end_turn')
    return !isSeatNotice(tl.events[i + 1], ev.turn.seat);
  return false;
}

function Radio({
  tl,
  frame,
  trackName,
  reduced,
  view,
  onView,
  turns,
}: {
  tl: Timeline;
  frame: BuildFrame;
  trackName: (id: string) => string;
  /** Reduced motion: a row is there or not, with no fade. */
  reduced: boolean;
  /** The radio as it was at this point, or the list of every turn. */
  view: 'radio' | 'turns';
  onView: (v: 'radio' | 'turns') => void;
  turns: ReactNode;
}) {
  const list = useRef<HTMLOListElement>(null);
  const rows: { e: TimedEvent; i: number; skip: boolean }[] = [];
  for (let i = 0; i <= frame.index; i++) {
    if (isRow(tl, i)) rows.push({ e: tl.events[i]!, i, skip: isSkipNotice(tl, i) });
  }
  const changes = useMemo(
    () =>
      new Map(
        tl.events.flatMap((e) =>
          e.event.kind === 'change' ? [[e.event.change.change, e.event.change]] : [],
        ),
      ),
    [tl],
  );
  const tests = useMemo(
    () =>
      new Map(
        tl.events.flatMap((e) =>
          e.event.kind === 'test' ? [[e.event.test.test, e.event.test]] : [],
        ),
      ),
    [tl],
  );
  // Keep the newest row in view as rows arrive or a scrub takes some away,
  // unless the reader has scrolled back to read an earlier one.
  const count = rows.length;
  const follow = useRef(true);
  useLayoutEffect(() => {
    const el = list.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [count]);
  const onScroll = () => {
    const el = list.current;
    if (el) follow.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
  };
  let lastRound = 0;
  const current = rows.length ? rows[rows.length - 1]!.i : -1;
  return (
    <div className="sc-radio" data-testid="radio">
      <div className="sc-radio__frame">
        <div className="sc-radio__head">
          <h3 className="sc-radio__title">{view === 'radio' ? 'Team radio' : 'Turns'}</h3>
          <div className="seg" role="group" aria-label="Radio or turns">
            {(['radio', 'turns'] as const).map((v) => (
              <button
                key={v}
                type="button"
                className="seg__btn"
                aria-pressed={view === v}
                onClick={() => onView(v)}
                data-testid={`panel-${v}`}
              >
                {v === 'radio' ? 'Radio' : 'Turns'}
              </button>
            ))}
          </div>
        </div>
        {view === 'turns' ? turns : null}
        {view === 'radio' && rows.length === 0 ? (
          <p className="sc-radio__empty">Nothing on the radio yet</p>
        ) : null}
        <ol className="sc-radio__list" ref={list} onScroll={onScroll} hidden={view !== 'radio'}>
          {rows.map(({ e, i, skip }) => {
            const ev = e.event;
            const round = ev.round > lastRound && ev.round > 0 ? ev.round : null;
            if (round) lastRound = round;
            return (
              <RadioRow
                key={i}
                e={e}
                round={round}
                current={i === current}
                skip={skip}
                enter={reduced ? 1 : enterAt(e, frame.t)}
                changes={changes}
                tests={tests}
                trackName={trackName}
              />
            );
          })}
        </ol>
      </div>
    </div>
  );
}

/**
 * Every turn of the build, round by round: what the seat changed, tested and
 * said, or that it timed out. Choosing one moves the build to the end of that
 * turn, so the car, the chart and the radio show it done.
 */
function Turns({
  tl,
  t,
  onSeek,
  trackName,
}: {
  tl: Timeline;
  t: number;
  onSeek: (t: number) => void;
  trackName: (id: string) => string;
}) {
  const steps = useMemo(() => turnsOf(tl), [tl]);
  // The turn in play: the first whose last moment is not behind the playhead.
  const at = steps.findIndex((s) => t <= s.at + 1e-6);
  const current = at === -1 ? steps.length - 1 : at;
  if (steps.length === 0) return <p className="sc-radio__empty">No turn has ended yet</p>;
  return (
    <ol className="sc-turns" data-testid="turns">
      {steps.map((s, i) => {
        // A round's label heads its first turn.
        const round = i === 0 || steps[i - 1]!.round !== s.round ? s.round : null;
        const did: string[] = [
          ...s.changes.map((c) => `Change ${c.change}: ${changeLines(c).join(', ')}`),
          ...s.tests.map(
            (x) =>
              `${x.kind === 'revert' ? 'Revert test' : 'Test'} ${x.test} on ${trackName(x.track_id)}${
                x.result?.total_time_s !== undefined ? `, ${runTime(x.result.total_time_s)}` : ''
              }`,
          ),
        ];
        const skipped = s.how !== 'end_turn';
        return (
          <li key={`${s.round}-${s.seat}-${i}`} className="sc-turns__item">
            {round ? <span className="sc-turns__round">Round {round}</span> : null}
            <button
              type="button"
              className="sc-turns__row"
              aria-current={i === current ? 'step' : undefined}
              onClick={() => onSeek(s.at)}
              data-testid="turn-row"
            >
              <RoleTag role={s.seat} />
              <span className="sc-turns__did">
                {skipped ? (
                  <span className="sc-turns__quiet">Timed out, turn skipped</span>
                ) : did.length === 0 ? (
                  <span className="sc-turns__quiet">
                    {s.posts > 0 ? 'Posted, changed nothing' : 'Passed'}
                  </span>
                ) : (
                  did.map((d) => <span key={d}>{d}</span>)
                )}
              </span>
              {s.posts > 0 ? (
                <span className="sc-turns__posts">
                  {s.posts} {s.posts === 1 ? 'post' : 'posts'}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function RadioRow({
  e,
  round,
  current,
  skip,
  enter,
  changes,
  tests,
  trackName,
}: {
  e: TimedEvent;
  round: number | null;
  current: boolean;
  /** Race control's own post about a skipped turn. */
  skip: boolean;
  enter: number;
  changes: ReadonlyMap<number, Extract<TimedEvent['event'], { kind: 'change' }>['change']>;
  tests: ReadonlyMap<number, Extract<TimedEvent['event'], { kind: 'test' }>['test']>;
  trackName: (id: string) => string;
}) {
  const ev = e.event;
  let body: ReactNode = null;
  let kind = 'message';
  if (ev.kind === 'turn') {
    kind = 'timeout';
    body = (
      <>
        <RoleTag role={ev.turn.seat} />
        <p className="sc-msg__text sc-msg__text--quiet">
          {ev.turn.how === 'timeout_not_joined'
            ? 'Had not joined. Turn skipped'
            : 'Timed out. Turn skipped'}
        </p>
      </>
    );
  } else if (ev.kind === 'radio') {
    const m = ev.message;
    const c = m.change !== undefined ? changes.get(m.change) : undefined;
    const tt = m.test !== undefined ? tests.get(m.test) : undefined;
    if (m.from === 'race_control' && c) {
      kind = 'change';
      body = (
        <>
          <RoleTag role={c.seat} />
          <div className="sc-msg__change">
            <span className="sc-msg__what">
              <span className="sc-msg__num">Change {c.change}</span>
              {changeLines(c).map((l) => (
                <span key={l} className="sc-msg__param">
                  {l}
                </span>
              ))}
            </span>
            <q className="sc-msg__reason">{c.log.reason}</q>
            <span className="sc-msg__expect">Expects {lower(expectedLine(c, trackName))}</span>
          </div>
        </>
      );
    } else if (m.from === 'race_control' && tt) {
      kind = tt.kind === 'revert' ? 'revert' : 'test';
      body = (
        <>
          <RoleTag role={tt.seat} />
          <p className="sc-msg__text">
            <span className="sc-msg__num">
              {tt.kind === 'revert' ? `Revert test ${tt.test}` : `Test ${tt.test}`}
            </span>
            {tt.kind === 'revert' && tt.reverted_change !== undefined
              ? ` with change ${tt.reverted_change} undone,`
              : ''}{' '}
            on {trackName(tt.track_id)}:{' '}
            {tt.result.status === 'finished' && tt.result.total_time_s !== undefined ? (
              <span className="sc-msg__fig">{runTime(tt.result.total_time_s)}</span>
            ) : (
              <span className="sc-msg__fig">did not finish</span>
            )}
            {tt.result.best_lap_s !== undefined ? (
              <span className="sc-msg__meta"> best lap {runTime(tt.result.best_lap_s)}</span>
            ) : null}
          </p>
        </>
      );
    } else if (m.from === 'race_control' && m.about && skip) {
      // Race control on a seat's turn: a skip it recorded. The seat is named as on any row.
      kind = 'timeout';
      body = (
        <>
          <RoleTag role={m.about} />
          <p className="sc-msg__text sc-msg__text--quiet">{m.message}</p>
        </>
      );
    } else if (m.from === 'race_control') {
      kind = 'race_control';
      body = (
        <>
          <span className="sc-tag sc-tag--race-control">Race control</span>
          <p className="sc-msg__text sc-msg__text--quiet">{m.message}</p>
        </>
      );
    } else {
      body = (
        <>
          <RoleTag role={m.from} />
          <p className="sc-msg__text">{m.message}</p>
        </>
      );
    }
  }
  return (
    <>
      {round ? (
        <li className="sc-radio__round" aria-hidden="false">
          Round {round}
        </li>
      ) : null}
      <li
        className="sc-msg"
        data-kind={kind}
        data-current={current ? 'true' : undefined}
        data-testid="radio-row"
        style={{ opacity: enter }}
      >
        {body}
      </li>
    </>
  );
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
