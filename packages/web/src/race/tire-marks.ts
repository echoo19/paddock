/**
 * Tire marks. A frame whose flags carry tire-mark bit 8-11 means that wheel
 * left a mark at some simulation step since the previous frame, so we lay a
 * strip from the wheel's position at the previous frame to its position at
 * this one. Wheel positions come from each design's wheelbase and track width.
 *
 * The full list is derived once from the replay and sorted by frame. What is
 * on screen at time t is exactly the segments with frame <= the current frame,
 * so seeking backwards or forwards rebuilds the same marks.
 */
import { CH, FLAG } from '@paddock/shared';
import { frameChannel, wheelPositions, type ReplayIndex } from './replay-index';

export interface MarkSegment {
  frame: number;
  car: number;
  wheel: 0 | 1 | 2 | 3;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  width: number;
  /** Lockup marks are darker than wheelspin or sliding marks. */
  heavy: boolean;
}

const WHEEL_BITS = [FLAG.markFL, FLAG.markFR, FLAG.markRL, FLAG.markRR] as const;

export function buildMarkSegments(index: ReplayIndex): MarkSegment[] {
  const out: MarkSegment[] = [];
  const { replay } = index;
  for (let f = 1; f < replay.frame_count; f++) {
    for (let car = 0; car < index.cars.length; car++) {
      const flags = frameChannel(index, car, f, CH.flags);
      if ((flags & (FLAG.markFL | FLAG.markFR | FLAG.markRL | FLAG.markRR)) === 0) continue;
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
      for (let w = 0; w < 4; w++) {
        const bit = WHEEL_BITS[w] ?? 0;
        if ((flags & bit) === 0) continue;
        const pa = a[w];
        const pb = b[w];
        if (!pa || !pb) continue;
        // Skip teleports (e.g. a retired car re-posed); real marks are short.
        if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) > 12) continue;
        out.push({
          frame: f,
          car,
          wheel: w as 0 | 1 | 2 | 3,
          ax: pa[0],
          ay: pa[1],
          bx: pb[0],
          by: pb[1],
          width: info.tireWidth,
          heavy: (flags & FLAG.lockup) !== 0,
        });
      }
    }
  }
  return out;
}

/** Number of segments laid down by `frame` (inclusive). Segments are sorted by frame. */
export function markCountAt(segments: readonly MarkSegment[], frame: number): number {
  let lo = 0;
  let hi = segments.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((segments[mid]?.frame ?? Infinity) <= frame) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Fixed-size frame chunks, so the renderer can cache finished stretches of marks. */
export const MARK_CHUNK_FRAMES = 40;

export interface MarkChunk {
  index: number;
  firstFrame: number;
  lastFrame: number;
  start: number;
  end: number;
}

export function chunkMarks(segments: readonly MarkSegment[], frameCount: number): MarkChunk[] {
  const chunks: MarkChunk[] = [];
  for (let first = 0, i = 0; first < frameCount; first += MARK_CHUNK_FRAMES, i++) {
    const last = Math.min(frameCount - 1, first + MARK_CHUNK_FRAMES - 1);
    chunks.push({
      index: i,
      firstFrame: first,
      lastFrame: last,
      start: markCountAt(segments, first - 1),
      end: markCountAt(segments, last),
    });
  }
  return chunks;
}
