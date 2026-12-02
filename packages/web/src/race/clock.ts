// Replay time moves only through tick() or seek(), so a seek to a time gives an identical frame.
export const SPEEDS = [1, 2, 4, 8, 16] as const;
export type Speed = (typeof SPEEDS)[number];

export interface ClockState {
  time: number;
  duration: number;
  playing: boolean;
  speed: number;
  ended: boolean;
}

/** A tick is time passing; everything else is a user action. */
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

  /** Wall-clock seconds. Returns true if time moved. */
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

/** Ticks reach the listener at most once per `wallMs`; everything else arrives at once. */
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
 * Each step advances by the full wall time since the last, so a stalled frame loses no replay
 * time. reanchor() after the page was hidden avoids jumping by the hidden time.
 */
export class FrameLoop {
  private last: number | null = null;

  constructor(private clock: PlaybackClock) {}

  /** Wall ms since the previous step, 0 right after an anchor. */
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
