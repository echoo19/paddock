import { ArrowCounterClockwise, Pause, Play } from '@phosphor-icons/react';
import { memo, useEffect, useMemo, useState } from 'react';
import { formatClock } from '../lib/format';
import type { CameraMode } from './camera';
import { SPEEDS, throttleTicks, type ClockState, type PlaybackClock } from './clock';
import type { ReplayIndex } from './replay-index';

interface Props {
  clock: PlaybackClock;
  index: ReplayIndex;
  mode: CameraMode;
  compact: boolean;
  onMode: (m: CameraMode) => void;
  onSeek: (t: number) => void;
  onToggle: () => void;
  onRestart: () => void;
}

const MODES: { kind: 'leader' | 'pack' | 'track'; label: string }[] = [
  { kind: 'leader', label: 'Leader' },
  { kind: 'pack', label: 'Pack' },
  { kind: 'track', label: 'Track' },
];

export const PlaybackBar = memo(function PlaybackBar({
  clock,
  index,
  mode,
  compact,
  onMode,
  onSeek,
  onToggle,
  onRestart,
}: Props) {
  // The time display updates at most every 125 ms of wall time during
  // playback; seeks, play, pause, and speed changes show at once.
  const [state, setState] = useState<ClockState>(() => clock.state());
  useEffect(() => {
    setState(clock.state());
    return clock.subscribe(throttleTicks(setState, 125));
  }, [clock]);
  const duration = Math.max(0.001, state.duration);
  // Lap markers on the scrubber: when the lap counter turns, which is the
  // first time any car starts that lap. The first car across is not always
  // the winner (penalties), and a counter that follows the road needs no winner.
  const markers = useMemo(() => {
    const firstAt = new Map<number, number>();
    for (const e of index.replay.events) {
      if (e.type !== 'lap' || e.lap === undefined || e.lap >= index.laps) continue;
      const seen = firstAt.get(e.lap);
      if (seen === undefined || e.t_s < seen) firstAt.set(e.lap, e.t_s);
    }
    const laps = [...firstAt].map(([lap, t]) => ({
      t,
      kind: 'lap' as const,
      label: `Lap ${lap + 1}`,
    }));
    const fastest = index.fastestLaps.map((e) => ({
      t: e.t_s,
      kind: 'fastest' as const,
      label: 'Fastest lap',
    }));
    const contacts = index.replay.events
      .filter((e) => e.type === 'contact')
      .map((e) => ({ t: e.t_s, kind: 'contact' as const, label: 'Contact' }));
    const penalties = index.penalties.map((e) => ({
      t: e.t_s,
      kind: 'penalty' as const,
      label: `Track-limits penalty, ${index.cars[e.car]?.name ?? 'car'}, lap ${e.lap ?? '?'}`,
    }));
    return [...laps, ...contacts, ...penalties, ...fastest];
  }, [index]);
  const pct = (state.time / duration) * 100;

  return (
    <div
      className={`playback${compact ? ' playback--compact' : ''}`}
      data-testid="playback-controls"
    >
      <div className="playback__buttons">
        <button
          type="button"
          className="icon-btn"
          onClick={onRestart}
          data-testid="playback-restart"
          aria-label="Restart"
          title="Restart (R)"
        >
          <ArrowCounterClockwise aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn icon-btn--primary"
          onClick={onToggle}
          data-testid="playback-toggle"
          data-state={state.playing ? 'playing' : 'paused'}
          aria-label={state.playing ? 'Pause' : 'Play'}
          title={state.playing ? 'Pause (Space)' : 'Play (Space)'}
        >
          {state.playing ? (
            <Pause weight="fill" aria-hidden="true" />
          ) : (
            <Play weight="fill" aria-hidden="true" />
          )}
        </button>
      </div>
      <div className="playback__time" aria-live="off">
        <span className="playback__now" data-testid="playback-time">
          {formatClock(state.time)}
        </span>
        <span className="playback__dur">{formatClock(state.duration)}</span>
      </div>
      <div className="scrub" style={{ ['--pct' as string]: `${pct}%` }}>
        <div className="scrub__track" aria-hidden="true">
          <div className="scrub__fill" />
          {markers.map((m, i) => (
            <span
              key={i}
              className={`scrub__mark scrub__mark--${m.kind}`}
              style={{ left: `${(m.t / duration) * 100}%` }}
              title={m.label}
            />
          ))}
        </div>
        <input
          type="range"
          className="scrub__input"
          data-testid="playback-scrubber"
          min={0}
          max={duration}
          step={0.05}
          value={state.time}
          aria-label="Playback position"
          aria-valuetext={`${formatClock(state.time)} of ${formatClock(state.duration)}`}
          onChange={(e) => onSeek(Number(e.currentTarget.value))}
        />
      </div>
      <div className="seg" role="group" aria-label="Playback speed">
        {SPEEDS.map((s, i) => (
          <button
            key={s}
            type="button"
            className="seg__btn"
            aria-pressed={state.speed === s}
            data-testid={`playback-speed-${s}`}
            title={`${s}x (${i + 1})`}
            onClick={() => clock.setSpeed(s)}
          >
            {s}x
          </button>
        ))}
      </div>
      {!compact ? (
        <div className="seg" role="group" aria-label="Camera">
          {MODES.map((m) => (
            <button
              key={m.kind}
              type="button"
              className="seg__btn"
              aria-pressed={mode.kind === m.kind}
              data-testid={`camera-${m.kind}`}
              title={`${m.label} camera (C cycles)`}
              onClick={() => onMode({ kind: m.kind })}
            >
              {m.label}
            </button>
          ))}
          {mode.kind === 'car' ? (
            <button
              type="button"
              className="seg__btn"
              aria-pressed="true"
              data-testid="camera-car"
              onClick={() => onMode({ kind: 'leader' })}
            >
              {index.cars[mode.car]?.name ?? 'Car'}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});
