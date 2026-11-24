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

export function buildMarkData(index: ReplayIndex): MarkData {
  const { replay } = index;
  let total = 0;
  const masks = index.cars.map((_, car) => {
    const m = new Uint8Array(replay.frame_count);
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

/** Growable quad buffers in world meters: 4 corners (8 floats) per strip, split by weight. */
export class QuadBuffer {
  light: Float32Array;
  heavy: Float32Array;
  lightCount = 0;
  heavyCount = 0;

  constructor(capacity = 1024) {
    this.light = new Float32Array(capacity * 8);
    this.heavy = new Float32Array(capacity * 8);
  }

  reset(): void {
    this.lightCount = 0;
    this.heavyCount = 0;
  }

  private grow(heavy: boolean): void {
    const old = heavy ? this.heavy : this.light;
    const next = new Float32Array(old.length * 2);
    next.set(old);
    if (heavy) this.heavy = next;
    else this.light = next;
  }

  push(heavy: boolean, ax: number, ay: number, bx: number, by: number, width: number): void {
    const count = heavy ? this.heavyCount : this.lightCount;
    if ((count + 1) * 8 > (heavy ? this.heavy : this.light).length) this.grow(heavy);
    const arr = heavy ? this.heavy : this.light;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * (width / 2);
    const ny = (dx / len) * (width / 2);
    const o = count * 8;
    arr[o] = ax + nx;
    arr[o + 1] = ay + ny;
    arr[o + 2] = bx + nx;
    arr[o + 3] = by + ny;
    arr[o + 4] = bx - nx;
    arr[o + 5] = by - ny;
    arr[o + 6] = ax - nx;
    arr[o + 7] = ay - ny;
    if (heavy) this.heavyCount++;
    else this.lightCount++;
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
        out.push(heavy, pa[0], pa[1], pb[0], pb[1], info.tireWidth * 1.15);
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
