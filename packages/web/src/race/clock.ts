/**
 * The playback clock. Replay time only moves when tick() is called with a wall
 * time delta, or when seek() sets it, so tests can pause and seek to an exact
 * time and get an identical frame.
 */
export const SPEEDS = [1, 2, 4, 8, 16] as const;
export type Speed = (typeof SPEEDS)[number];

export interface ClockState {
  time: number;
  duration: number;
  playing: boolean;
  speed: number;
  ended: boolean;
}

/** Why the clock changed: a tick is time passing during playback; everything else is a user action. */
export type ClockReason = 'tick' | 'seek' | 'play' | 'pause' | 'speed' | 'duration' | 'end';

type Listener = (state: ClockState, reason: ClockReason) => void;

export class PlaybackClock {
  private t = 0;
  private playing = false;
  private rate = 1;
  private listeners = new Set<Listener>();

  constructor(private duration: number) {}

  get time(): number {
    return this.t;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get speed(): number {
    return this.rate;
  }

  get length(): number {
    return this.duration;
  }

  setDuration(d: number): void {
    this.duration = Math.max(0, d);
    if (this.t > this.duration) this.t = this.duration;
    this.emit('duration');
  }

  state(): ClockState {
    return {
      time: this.t,
      duration: this.duration,
      playing: this.playing,
      speed: this.rate,
      ended: this.t >= this.duration,
    };
  }

  /** Advance by a wall-clock delta in seconds. Returns true if time moved. */
  tick(wallDt: number): boolean {
    if (!this.playing || wallDt <= 0) return false;
    const next = Math.min(this.duration, this.t + wallDt * this.rate);
    const moved = next !== this.t;
    this.t = next;
    if (this.t >= this.duration) {
      this.playing = false;
      this.emit('end');
    } else if (moved) {
      this.emit('tick');
    }
    return moved;
  }

  seek(t: number): void {
    const next = Math.min(this.duration, Math.max(0, Number.isFinite(t) ? t : 0));
    this.t = next;
    this.emit('seek');
  }

  play(): void {
    if (this.t >= this.duration) this.t = 0;
    this.playing = true;
    this.emit('play');
  }

  pause(): void {
    this.playing = false;
    this.emit('pause');
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  restart(): void {
    this.t = 0;
    this.playing = true;
    this.emit('seek');
  }

  setSpeed(n: number): void {
    if (!Number.isFinite(n) || n <= 0) return;
    this.rate = Math.min(16, Math.max(0.25, n));
    this.emit('speed');
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(reason: ClockReason): void {
    const s = this.state();
    for (const fn of this.listeners) fn(s, reason);
  }
}

/**
 * Wraps a clock listener so time-only updates (ticks) reach it at most once
 * per `wallMs` of wall time, while seeks, play, pause, speed changes, and the
 * end arrive immediately. Displays of the playback time use this so that 8x
 * and 16x playback do not re-render React on every frame.
 */
export function throttleTicks(
  fn: (state: ClockState) => void,
  wallMs: number,
  now: () => number = () => performance.now(),
): (state: ClockState, reason: ClockReason) => void {
  let last = -Infinity;
  return (state, reason) => {
    const t = now();
    if (reason === 'tick' && t - last < wallMs) return;
    last = t;
    fn(state);
  };
}

/**
 * Drives a PlaybackClock from animation frames. Each step advances the clock
 * by the full wall time since the previous step, however long the gap, so a
 * stalled frame never loses replay time. After the page has been hidden,
 * reanchor() makes the next step start fresh instead of jumping by the time
 * spent hidden (the stage pauses on hide and resumes on show).
 */
export class FrameLoop {
  private last: number | null = null;

  constructor(private clock: PlaybackClock) {}

  /** Returns the wall interval since the previous step in ms (0 on the first step after an anchor). */
  step(nowMs: number): { intervalMs: number; wasPlaying: boolean; ended: boolean } {
    const intervalMs = this.last === null ? 0 : Math.max(0, nowMs - this.last);
    this.last = nowMs;
    const wasPlaying = this.clock.isPlaying;
    this.clock.tick(intervalMs / 1000);
    return {
      intervalMs,
      wasPlaying,
      ended: wasPlaying && !this.clock.isPlaying && this.clock.time >= this.clock.length,
    };
  }

  reanchor(): void {
    this.last = null;
  }
}
