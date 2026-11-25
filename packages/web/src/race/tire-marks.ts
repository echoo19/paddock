/**
 * Tire marks. A frame whose flags carry tire-mark bit 8-11 means that wheel
 * left a mark at some simulation step since the previous frame, so we lay a
 * strip from the wheel's position at the previous frame to its position at
 * this one. Wheel positions come from each design's wheelbase and track width.
 *
 * Storage stays compact however long the race: one byte per car per frame
 * (the four wheel bits and a lockup bit), taken straight from the replay. The
 * renderer bakes marks into a track-space texture as playback passes them, so
 * scene geometry does not grow with the race; a backward seek clears the
 * texture and re-bakes from frame 0, which is deterministic because the quads
 * are always generated in the same frame, car, wheel order.
 */
import { CH, FLAG } from '@paddock/shared';
import { frameChannel, wheelPositions, type ReplayIndex } from './replay-index';

const WHEEL_BITS = [FLAG.markFL, FLAG.markFR, FLAG.markRL, FLAG.markRR] as const;
const HEAVY = 1 << 4;
/** A strip longer than this (a re-posed car) is not a mark. */
const MAX_STRIP_M = 12;

/** One byte per car per frame: bits 0-3 the wheels leaving marks, bit 4 a lockup. */
export interface MarkData {
  frames: number;
  masks: Uint8Array[];
  /** Total wheel-strips in the replay. */
  total: number;
}

/** `skip`: a car that leaves no marks (the ghost overlay's ghost). */
export function buildMarkData(index: ReplayIndex, skip: number | null = null): MarkData {
  const { replay } = index;
  let total = 0;
  const masks = index.cars.map((_, car) => {
    const m = new Uint8Array(replay.frame_count);
    if (car === skip) return m;
    for (let f = 1; f < replay.frame_count; f++) {
      const flags = frameChannel(index, car, f, CH.flags);
      let bits = 0;
      for (let w = 0; w < 4; w++) if (flags & (WHEEL_BITS[w] ?? 0)) bits |= 1 << w;
      if (bits === 0) continue;
      if (flags & FLAG.lockup) bits |= HEAVY;
      m[f] = bits;
      for (let w = 0; w < 4; w++) if (bits & (1 << w)) total++;
    }
    return m;
  });
  return { frames: replay.frame_count, masks, total };
}

/**
 * Growable quad buffer in world meters: 4 corners (8 floats) per strip. Every
 * strip is drawn opaque in one color, so overlaps and batching cannot change
 * a pixel: baking a stretch in one go or frame by frame gives the same image.
 */
export class QuadBuffer {
  data: Float32Array;
  count = 0;

  constructor(capacity = 1024) {
    this.data = new Float32Array(capacity * 8);
  }

  reset(): void {
    this.count = 0;
  }

  push(ax: number, ay: number, bx: number, by: number, width: number): void {
    if ((this.count + 1) * 8 > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const arr = this.data;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * (width / 2);
    const ny = (dx / len) * (width / 2);
    const o = this.count * 8;
    arr[o] = ax + nx;
    arr[o + 1] = ay + ny;
    arr[o + 2] = bx + nx;
    arr[o + 3] = by + ny;
    arr[o + 4] = bx - nx;
    arr[o + 5] = by - ny;
    arr[o + 6] = ax - nx;
    arr[o + 7] = ay - ny;
    this.count++;
  }
}

/**
 * Append the strips for frames in (fromFrame, toFrame] to `out`, in frame,
 * car, wheel order. Returns the number of strips written.
 */
export function writeMarkQuads(
  index: ReplayIndex,
  data: MarkData,
  fromFrame: number,
  toFrame: number,
  out: QuadBuffer,
): number {
  let n = 0;
  const last = Math.min(toFrame, data.frames - 1);
  for (let f = Math.max(1, fromFrame + 1); f <= last; f++) {
    for (let car = 0; car < data.masks.length; car++) {
      const bits = data.masks[car]?.[f] ?? 0;
      if ((bits & 0xf) === 0) continue;
      const info = index.cars[car];
      if (!info) continue;
      const pose = (frame: number) =>
        wheelPositions(
          info,
          frameChannel(index, car, frame, CH.x_cm) / 100,
          frameChannel(index, car, frame, CH.y_cm) / 100,
          frameChannel(index, car, frame, CH.heading_mrad) / 1000,
        );
      const a = pose(f - 1);
      const b = pose(f);
      const heavy = (bits & HEAVY) !== 0;
      for (let w = 0; w < 4; w++) {
        if ((bits & (1 << w)) === 0) continue;
        const pa = a[w];
        const pb = b[w];
        if (!pa || !pb) continue;
        if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) > MAX_STRIP_M) continue;
        // Lockups lay a wider strip.
        out.push(pa[0], pa[1], pb[0], pb[1], info.tireWidth * (heavy ? 1.4 : 1.15));
        n++;
      }
    }
  }
  return n;
}

/** Strip count laid down by `frame` (inclusive), for tests and diagnostics. */
export function markCountAt(index: ReplayIndex, data: MarkData, frame: number): number {
  const buf = new QuadBuffer(64);
  return writeMarkQuads(index, data, 0, frame, buf);
}

/**
 * Every strip in the replay as a segment, in frame, car, wheel order: its two
 * ends and half width in meters, whether a lockup laid it (darker), and the
 * frame it was laid in. The pixel stage draws marks from these.
 */
export interface MarkSegments {
  count: number;
  ax: Float32Array;
  ay: Float32Array;
  bx: Float32Array;
  by: Float32Array;
  half: Float32Array;
  heavy: Uint8Array;
  frame: Int32Array;
}

export function markSegments(index: ReplayIndex, data: MarkData): MarkSegments {
  const cap = Math.max(1, data.total);
  const ax = new Float32Array(cap);
  const ay = new Float32Array(cap);
  const bx = new Float32Array(cap);
  const by = new Float32Array(cap);
  const half = new Float32Array(cap);
  const heavyA = new Uint8Array(cap);
  const frame = new Int32Array(cap);
  let count = 0;
  for (let f = 1; f < data.frames; f++) {
    for (let car = 0; car < data.masks.length; car++) {
      const bits = data.masks[car]?.[f] ?? 0;
      if ((bits & 0xf) === 0) continue;
      const info = index.cars[car];
      if (!info) continue;
      const pose = (fr: number) =>
        wheelPositions(
          info,
          frameChannel(index, car, fr, CH.x_cm) / 100,
          frameChannel(index, car, fr, CH.y_cm) / 100,
          frameChannel(index, car, fr, CH.heading_mrad) / 1000,
        );
      const a = pose(f - 1);
      const b = pose(f);
      const heavy = (bits & HEAVY) !== 0;
      for (let w = 0; w < 4; w++) {
        if ((bits & (1 << w)) === 0) continue;
        const pa = a[w];
        const pb = b[w];
        if (!pa || !pb) continue;
        if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) > MAX_STRIP_M) continue;
        if (count >= cap) break;
        ax[count] = pa[0];
        ay[count] = pa[1];
        bx[count] = pb[0];
        by[count] = pb[1];
        half[count] = (info.tireWidth * (heavy ? 1.4 : 1.15)) / 2;
        heavyA[count] = heavy ? 1 : 0;
        frame[count] = f;
        count++;
      }
    }
  }
  return { count, ax, ay, bx, by, half, heavy: heavyA, frame };
}
