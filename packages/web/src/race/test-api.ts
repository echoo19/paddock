/**
 * window.__paddock: a small, documented hook for Playwright. See README.md.
 * The race stage that is currently driving playback registers itself here.
 */
import type { TowerRow } from './tower';

export interface TowerStateRow {
  position: number;
  car: number;
  car_id: string;
  name: string;
  status: TowerRow['status'];
  lap: number;
  /** The gap text exactly as the tower shows it. */
  gap: string;
  interval: string;
  /** Track-limits penalty seconds the tower shows for this car (0 for none). */
  penalty: number;
}

export interface PaddockState {
  t: number;
  duration: number;
  playing: boolean;
  speed: number;
  lap: number;
  laps: number;
  camera: string;
  order: TowerStateRow[];
  /**
   * Where the last frame was drawn: the camera (world meters at the viewport's
   * center, CSS pixels per meter) and the viewport in CSS pixels. A world point
   * (x, y) is at ((x - cx) * zoom + width / 2, (y - cy) * zoom + height / 2).
   */
  view: { cx: number; cy: number; zoom: number; width: number; height: number } | null;
  /** Each car's pose at t in world meters and radians, in replay car order. */
  cars: { x: number; y: number; heading: number }[];
  /**
   * The ghost overlay only: which car is the ghost (0 design, 1 reverted),
   * which is ahead on the road (null when level), and the gap the readout shows.
   */
  ghost?: { ghost_car: number; ahead: number | null; gap_s: number | null; gap_m: number };
}

export interface PaddockTestApi {
  ready: boolean;
  seek(t_s: number): void;
  play(): void;
  pause(): void;
  setSpeed(n: number): void;
  time(): number;
  frameTimes(): number[];
  /** Wall-clock intervals in ms between delivered animation frames during playback (last 1200). */
  frameIntervals(): number[];
  state(): PaddockState | null;
}

export interface StageHandle {
  seek(t: number): void;
  play(): void;
  pause(): void;
  setSpeed(n: number): void;
  time(): number;
  frameTimes(): number[];
  frameIntervals(): number[];
  state(): PaddockState;
  ready(): boolean;
}

declare global {
  interface Window {
    __paddock?: PaddockTestApi;
  }
}

const stack: StageHandle[] = [];

function top(): StageHandle | undefined {
  return stack[stack.length - 1];
}

function install(): PaddockTestApi {
  const api: PaddockTestApi = {
    get ready() {
      return top()?.ready() ?? false;
    },
    set ready(_v: boolean) {
      // Read-only; assignment is ignored.
    },
    seek: (t) => top()?.seek(t),
    play: () => top()?.play(),
    pause: () => top()?.pause(),
    setSpeed: (n) => top()?.setSpeed(n),
    time: () => top()?.time() ?? 0,
    frameTimes: () => top()?.frameTimes() ?? [],
    frameIntervals: () => top()?.frameIntervals() ?? [],
    state: () => top()?.state() ?? null,
  };
  return api;
}

export function registerStage(handle: StageHandle): () => void {
  if (typeof window === 'undefined') return () => undefined;
  if (!window.__paddock) window.__paddock = install();
  stack.push(handle);
  return () => {
    const i = stack.lastIndexOf(handle);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** Make window.__paddock exist from page load, with ready=false until a race draws. */
export function ensureTestApi(): void {
  if (typeof window !== 'undefined' && !window.__paddock) window.__paddock = install();
}

/** Ring buffer of recent frame render durations in ms. */
export class FrameTimes {
  private buf: Float64Array;
  private n = 0;
  private i = 0;

  constructor(readonly capacity = 1200) {
    this.buf = new Float64Array(capacity);
  }

  push(ms: number): void {
    this.buf[this.i] = ms;
    this.i = (this.i + 1) % this.capacity;
    this.n = Math.min(this.capacity, this.n + 1);
  }

  values(): number[] {
    const out: number[] = [];
    const start = (this.i - this.n + this.capacity) % this.capacity;
    for (let k = 0; k < this.n; k++) out.push(this.buf[(start + k) % this.capacity] ?? 0);
    return out;
  }

  clear(): void {
    this.n = 0;
    this.i = 0;
  }
}
