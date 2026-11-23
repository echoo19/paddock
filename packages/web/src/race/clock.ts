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

type Listener = (state: ClockState) => void;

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
    this.emit();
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
    if (this.t >= this.duration) this.playing = false;
    if (moved || !this.playing) this.emit();
    return moved;
  }

  seek(t: number): void {
    const next = Math.min(this.duration, Math.max(0, Number.isFinite(t) ? t : 0));
    this.t = next;
    this.emit();
  }

  play(): void {
    if (this.t >= this.duration) this.t = 0;
    this.playing = true;
    this.emit();
  }

  pause(): void {
    this.playing = false;
    this.emit();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  restart(): void {
    this.t = 0;
    this.playing = true;
    this.emit();
  }

  setSpeed(n: number): void {
    if (!Number.isFinite(n) || n <= 0) return;
    this.rate = Math.min(16, Math.max(0.25, n));
    this.emit();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const s = this.state();
    for (const fn of this.listeners) fn(s);
  }
}
