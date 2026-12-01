/**
 * The popup player (DESIGN.md section 19): a replay opened over its dashboard like a video, the
 * replay big on the left and its side panels (the agents' steps, the radio) on the right, synced
 * to one timeline. A modal: the dashboard behind is inert, the focus stays inside (Tab cycles),
 * Escape or the close button closes it and gives the focus back to the control that opened it.
 * Space plays and pauses, the arrows step (Shift for a finer step), Home and End go to the ends,
 * and 1 to 5 set the speed (1x to 16x, the race's keys), which the transport also offers by
 * pointer. It pauses when the page is hidden and does not resume by itself.
 *
 * The timeline is the player's own clock (`duration`), or the stage's when the stage keeps one (a
 * race replay reports its time through `time`); the panels read whichever it is.
 */
import { focusIfEngaged } from '../interact/engaged';
import { X } from '@phosphor-icons/react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useLatest } from '../data/hooks';
import { useMedia } from '../lib/media';
import { PlayGlyph } from '../interact/PlayGlyph';
import { tip } from '../interact/Tooltip';
import { SPEEDS } from '../race/clock';
import { linear } from './scale';

export interface PlayerPanel {
  id: string;
  title: string;
  /** A count after the title, in the grey. */
  count?: (t: number) => number | string;
  /** A compact control at the end of the panel's title row (a filter). */
  tools?: (t: number, clock: PlayerClock | null) => ReactNode;
  /** The panel's share of the column's height against the others' (1 by default). */
  grow?: number;
  /** The panel at the timeline's time; the player's clock too where it keeps one, to move it. */
  render: (t: number, clock: PlayerClock | null) => ReactNode;
}

export interface TimelineMark {
  t: number;
  /** A word or two for its tooltip. */
  label: string;
  tone?: 'danger' | 'neutral';
}

export interface PlayerClock {
  t: number;
  playing: boolean;
  duration: number;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (t: number) => void;
}

/**
 * A replay clock in seconds of the replay: it runs at `rate` while playing, stops at the end, pauses
 * when the page is hidden and stays paused until asked.
 */
export function usePlayerClock(
  duration: number,
  opts: { initial?: number; autoplay?: boolean; rate?: number } = {},
): PlayerClock {
  const { initial = 0, autoplay = true, rate = 1 } = opts;
  const [t, setT] = useState(() => Math.min(duration, Math.max(0, initial)));
  const [playing, setPlaying] = useState(autoplay && initial < duration);
  // Every change of the time goes through the step or `seek`, which keep this in step with it.
  const tRef = useRef(t);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let id = requestAnimationFrame(function step(now) {
      const next = Math.min(duration, tRef.current + ((now - last) / 1000) * rate);
      last = now;
      tRef.current = next;
      setT(next);
      if (next >= duration) {
        setPlaying(false);
        return;
      }
      id = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(id);
  }, [playing, duration, rate]);
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden') setPlaying(false);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  const seek = useCallback(
    (to: number) => {
      const v = Math.min(duration, Math.max(0, to));
      tRef.current = v;
      setT(v);
    },
    [duration],
  );
  return {
    t,
    playing,
    duration,
    play: () => {
      if (tRef.current >= duration) seek(0);
      setPlaying(true);
    },
    pause: () => setPlaying(false),
    toggle: () => {
      if (playing) setPlaying(false);
      else {
        if (tRef.current >= duration) seek(0);
        setPlaying(true);
      }
    },
    seek,
  };
}

const clockText = (s: number) => {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
};

/** The timeline: a hairline track, the played part in ink, event marks, a thumb; a slider. */
export function Scrubber({
  t,
  duration,
  marks = [],
  onSeek,
  format = clockText,
  label = 'Timeline',
}: {
  t: number;
  duration: number;
  marks?: readonly TimelineMark[];
  onSeek: (t: number) => void;
  format?: (t: number) => string;
  label?: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const at = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || r.width === 0) return t;
    return linear([r.left, r.right], [0, duration])(clientX);
  };
  const drag = useRef(false);
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    drag.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    onSeek(at(e.clientX));
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current) onSeek(at(e.clientX));
  };
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 1 : 5;
    const go: Record<string, number> = {
      ArrowRight: t + step,
      ArrowUp: t + step,
      ArrowLeft: t - step,
      ArrowDown: t - step,
      Home: 0,
      End: duration,
      PageUp: t + duration / 10,
      PageDown: t - duration / 10,
    };
    if (e.key in go) {
      e.preventDefault();
      e.stopPropagation();
      onSeek(go[e.key]!);
    }
  };
  const share = duration > 0 ? Math.min(1, Math.max(0, t / duration)) : 0;
  return (
    <div className="dp-scrub">
      <span className="dp-time" data-testid="player-time">
        {format(t)}
      </span>
      <div
        ref={track}
        className="dp-track"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(t)}
        aria-valuetext={`${format(t)} of ${format(duration)}`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => (drag.current = false)}
        onPointerCancel={() => (drag.current = false)}
        onKeyDown={onKey}
        data-testid="player-scrubber"
        style={{ ['--share' as string]: share }}
      >
        <span className="dp-track__played" />
        {marks.map((m) => (
          <span
            key={`${m.t}-${m.label}`}
            className={`dp-mark dp-mark--${m.tone ?? 'neutral'}`}
            style={{ ['--at' as string]: duration > 0 ? m.t / duration : 0 }}
            data-testid="player-mark"
            {...tip(m.label, { delay: 'quick' })}
          />
        ))}
        <span className="dp-thumb" />
      </div>
      <span className="dp-time dp-time--end">{format(duration)}</span>
    </div>
  );
}

/** A transport too narrow for the five speeds side by side: one control that steps through them. */
export const SPEED_CYCLE_QUERY = '(max-width: 559px)';

/**
 * The playback speed (SPEC "Showcase" item 3: "a timeline scrubber, pause, and speed control"):
 * the five speeds of the race, each with its key, side by side; on a narrow transport one control
 * that steps to the next. A change of speed never starts or stops playback.
 */
export function SpeedControl({ speed, onSpeed }: { speed: number; onSpeed: (s: number) => void }) {
  const narrow = useMedia(SPEED_CYCLE_QUERY);
  if (narrow) {
    const i = Math.max(0, SPEEDS.indexOf(speed as (typeof SPEEDS)[number]));
    const next = SPEEDS[(i + 1) % SPEEDS.length]!;
    return (
      <button
        type="button"
        className="dp-speed dp-speed--cycle"
        onClick={() => onSpeed(next)}
        aria-label={`Speed ${speed}×`}
        aria-keyshortcuts="1 2 3 4 5"
        data-testid="player-speed"
        data-speed={speed}
        {...tip(`Speed, next ${next}×`, { keys: ['1', '2', '3', '4', '5'], delay: 'quick' })}
      >
        {speed}×
      </button>
    );
  }
  return (
    <div
      className="seg dp-speed"
      role="group"
      aria-label="Playback speed"
      data-testid="player-speed"
      data-speed={speed}
    >
      {SPEEDS.map((s, i) => (
        <button
          key={s}
          type="button"
          className="seg__btn dp-speed__btn"
          aria-pressed={speed === s}
          aria-label={`Speed ${s}×`}
          aria-keyshortcuts={String(i + 1)}
          onClick={() => onSpeed(s)}
          data-testid={`player-speed-${s}`}
          {...tip(`Speed ${s}×`, { keys: [String(i + 1)], delay: 'quick' })}
        >
          {s}×
        </button>
      ))}
    </div>
  );
}

/**
 * A player too short or narrow to stack its side panels (the 992x620 embed, a phone): the panels
 * become tabs, one shown at a time, each tab with its count.
 */
export const PLAYER_TABS_QUERY = '(max-height: 700px), (max-width: 899px), (max-aspect-ratio: 1/1)';

/** What stays usable behind the player: the tooltip, the notices, the command menu. */
const KEEP = '.cmdk-scrim, .notice-layer, .tip, [data-player-root]';

function focusables(root: HTMLElement): HTMLElement[] {
  return [
    ...root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((el) => !el.closest('[inert]'));
}

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

export function PopupPlayer({
  open,
  onClose,
  title,
  meta,
  duration,
  time,
  marks,
  initialTime,
  autoplay = true,
  rate,
  stage,
  panels = [],
  testid,
  tools,
  keys,
  initialPanel,
}: {
  /** As tabs, the panel shown first (the agent an address follows); the first panel otherwise. */
  initialPanel?: string;
  /** Compact controls in the head before Close (copy a link to this moment). */
  tools?: (clock: PlayerClock | null) => ReactNode;
  /** Keys the player answers while open, beyond its own (`{ c: copy }`); lower case. */
  keys?: Readonly<Record<string, () => void>>;
  open: boolean;
  onClose: () => void;
  /** A word or two: the team's model, the track. */
  title: string;
  /** Compact facts after the title, in the grey: `8 laps`. */
  meta?: string;
  /** The player keeps the clock: the replay's length in seconds. */
  duration?: number;
  /** The stage keeps the clock and reports its time here instead. */
  time?: number;
  marks?: readonly TimelineMark[];
  initialTime?: number;
  autoplay?: boolean;
  rate?: number;
  stage: (clock: PlayerClock | null) => ReactNode;
  panels?: readonly PlayerPanel[];
  testid?: string;
}) {
  if (!open) return null;
  return createPortal(
    <PlayerBody
      onClose={onClose}
      title={title}
      {...(meta !== undefined ? { meta } : {})}
      {...(duration !== undefined ? { duration } : {})}
      {...(time !== undefined ? { time } : {})}
      {...(marks ? { marks } : {})}
      {...(initialTime !== undefined ? { initialTime } : {})}
      autoplay={autoplay}
      {...(rate !== undefined ? { rate } : {})}
      stage={stage}
      panels={panels}
      {...(testid ? { testid } : {})}
      {...(tools ? { tools } : {})}
      {...(keys ? { keys } : {})}
      {...(initialPanel ? { initialPanel } : {})}
    />,
    document.body,
  );
}

function PlayerBody({
  onClose,
  title,
  meta,
  duration,
  time,
  marks = [],
  initialTime,
  autoplay,
  rate,
  stage,
  panels,
  testid,
  tools,
  keys,
  initialPanel,
}: {
  initialPanel?: string;
  tools?: (clock: PlayerClock | null) => ReactNode;
  keys?: Readonly<Record<string, () => void>>;
  onClose: () => void;
  title: string;
  meta?: string;
  duration?: number;
  time?: number;
  marks?: readonly TimelineMark[];
  initialTime?: number;
  autoplay: boolean;
  rate?: number;
  stage: (clock: PlayerClock | null) => ReactNode;
  panels: readonly PlayerPanel[];
  testid?: string;
}) {
  // The speed the viewer chose, a multiple of the player's own rate.
  const [speed, setSpeed] = useState<number>(1);
  const own = usePlayerClock(duration ?? 0, {
    autoplay: autoplay && duration !== undefined,
    ...(initialTime !== undefined ? { initial: initialTime } : {}),
    rate: (rate ?? 1) * speed,
  });
  const clock = duration !== undefined ? own : null;
  const t = clock ? clock.t : (time ?? 0);
  const root = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  const clockRef = useLatest(clock);
  const closeRefFn = useLatest(onClose);
  const keysRef = useLatest(keys);
  // Set while closing, so giving the focus back to the opener is not pulled back inside.
  const closing = useRef(false);
  const tabbed = useMedia(PLAYER_TABS_QUERY) && panels.length > 1;
  const [tab, setTab] = useState<string | null>(initialPanel ?? null);
  const active = panels.find((p) => p.id === tab) ?? panels[0];

  // Open: remember the opener, make the page behind inert, put the focus on the close button.
  useLayoutEffect(() => {
    opener.current = document.activeElement;
    const inerted: Element[] = [];
    for (const el of [...document.body.children]) {
      if (el.matches(KEEP) || el.hasAttribute('inert') || el.tagName === 'SCRIPT') continue;
      el.setAttribute('inert', '');
      inerted.push(el);
    }
    // Opened from its address on load, it waits for the reader before it takes the focus.
    focusIfEngaged(closeRef.current);
    return () => {
      closing.current = true;
      for (const el of inerted) el.removeAttribute('inert');
      const back = opener.current as HTMLElement | null;
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, []);

  // The player owns the keyboard while it is open; the command menu, opened over it, takes it back.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (closing.current || document.querySelector('[data-layer="top"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod || e.key === '?') return;
      const box = root.current;
      const stop = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      if (e.key === 'Escape') {
        stop();
        closeRefFn.current();
        return;
      }
      if (e.key === 'Tab' && box) {
        const list = focusables(box);
        stop();
        if (list.length === 0) return;
        const at = list.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey
          ? list[(at <= 0 ? list.length : at) - 1]!
          : list[(at + 1) % list.length]!;
        next.focus();
        return;
      }
      if (typing(e.target)) return;
      const own = !e.altKey ? keysRef.current?.[e.key.toLowerCase()] : undefined;
      if (own && root.current?.contains(e.target as Node)) {
        stop();
        own();
        return;
      }
      const c = clockRef.current;
      const onControl = e.target instanceof HTMLElement && /^(BUTTON|A)$/.test(e.target.tagName);
      if (c && e.key === ' ' && !onControl) {
        stop();
        c.toggle();
        return;
      }
      // 1 to 5: the speeds, as in the race.
      const n = c && !e.altKey && !e.shiftKey ? '12345'.indexOf(e.key) : -1;
      if (n >= 0) {
        stop();
        setSpeed(SPEEDS[n]!);
        return;
      }
      // A key from outside the player (it cannot have the focus, but just in case) goes nowhere;
      // one inside goes to its control, and no further (the dialog stops it on its way out).
      if (box && !box.contains(e.target as Node)) stop();
    };
    const onFocus = (e: FocusEvent) => {
      const box = root.current;
      if (closing.current || document.querySelector('[data-layer="top"]')) return;
      if (box && !box.contains(e.target as Node) && !(e.target as Element).closest?.(KEEP))
        (focusables(box)[0] ?? box).focus();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus);
    };
  }, [clockRef, closeRefFn, keysRef]);

  return (
    <div
      className="dp-scrim"
      data-player-root=""
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={root}
        className="dp"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        // The page's shortcuts never act on the dashboard behind; the command menu's still open.
        onKeyDown={(e) => {
          if (!(e.metaKey || e.ctrlKey) && e.key !== '?') e.stopPropagation();
        }}
        data-testid={testid ?? 'player'}
        data-panels={panels.length}
      >
        <div className="dp-head">
          <span className="dp-title">{title}</span>
          {meta ? <span className="dp-meta">{meta}</span> : null}
          {tools ? <span className="dp-tools">{tools(clock)}</span> : null}
          <button
            ref={closeRef}
            type="button"
            className="icon-btn dp-close"
            onClick={onClose}
            aria-label="Close"
            data-testid="player-close"
            {...tip('Close', { keys: ['Escape'] })}
          >
            <X aria-hidden="true" />
          </button>
        </div>
        <div className="dp-body">
          <div className="dp-stage" data-testid="player-stage">
            {stage(clock)}
          </div>
          {tabbed && active ? (
            <div className="dp-side dp-side--tabs" data-testid="player-tabs">
              <div className="dp-tabs" role="tablist" aria-label="Panels">
                {panels.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="tab"
                    id={`dp-tab-${p.id}`}
                    aria-selected={p.id === active.id}
                    aria-controls={`dp-tabpanel-${p.id}`}
                    tabIndex={p.id === active.id ? 0 : -1}
                    className="dp-tab"
                    onClick={() => setTab(p.id)}
                    onKeyDown={(e) => {
                      const i = panels.indexOf(p);
                      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                      if (!step) return;
                      e.preventDefault();
                      const next = panels[(i + step + panels.length) % panels.length]!;
                      setTab(next.id);
                      document.getElementById(`dp-tab-${next.id}`)?.focus();
                    }}
                    data-testid="player-tab"
                    data-id={p.id}
                  >
                    {p.title}
                    {p.count ? <span className="dp-panel__count">{p.count(t)}</span> : null}
                  </button>
                ))}
              </div>
              <section
                className="dp-panel"
                role="tabpanel"
                id={`dp-tabpanel-${active.id}`}
                aria-labelledby={`dp-tab-${active.id}`}
                data-testid="player-panel"
                data-id={active.id}
              >
                {active.tools ? (
                  <div className="dp-panel__head dp-panel__head--tools">
                    <div className="dp-panel__tools">{active.tools(t, clock)}</div>
                  </div>
                ) : null}
                <div className="dp-panel__body">{active.render(t, clock)}</div>
              </section>
            </div>
          ) : panels.length ? (
            <div className="dp-side">
              {panels.map((p) => (
                <section
                  key={p.id}
                  className="dp-panel"
                  aria-label={p.title}
                  data-testid="player-panel"
                  data-id={p.id}
                  style={p.grow !== undefined ? { flexGrow: p.grow } : undefined}
                >
                  <div className="dp-panel__head">
                    <h3 className="dp-panel__title">
                      {p.title}
                      {p.count ? <span className="dp-panel__count">{p.count(t)}</span> : null}
                    </h3>
                    {p.tools ? <div className="dp-panel__tools">{p.tools(t, clock)}</div> : null}
                  </div>
                  <div className="dp-panel__body">{p.render(t, clock)}</div>
                </section>
              ))}
            </div>
          ) : null}
        </div>
        {clock ? (
          <div className="dp-transport">
            <button
              type="button"
              className="icon-btn dp-play"
              onClick={clock.toggle}
              aria-label={clock.playing ? 'Pause' : 'Play'}
              data-testid="player-toggle"
              data-state={clock.playing ? 'playing' : 'paused'}
              {...tip(clock.playing ? 'Pause' : 'Play', { keys: ['Space'], delay: 'long' })}
            >
              <PlayGlyph playing={clock.playing} />
            </button>
            <Scrubber t={clock.t} duration={clock.duration} marks={marks} onSeek={clock.seek} />
            <SpeedControl speed={speed} onSpeed={setSpeed} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
