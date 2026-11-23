/**
 * Seeded track generator: control points around a jittered circle, driven
 * clockwise, rejected and redrawn until the circuit is clean (no crossings, no
 * part of the track closer than a track width and a half to another part, no
 * hairpin tighter than 15 m).
 */
import type { Track } from '../generated/types.js';
import { buildGeometry, type Geometry } from './geometry.js';
import { mulberry32, round, subSeed } from './util.js';

export const GENERATOR_VERSION = 1;
const MIN_RADIUS_M = 15;

function segmentsCross(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** True if any two non-adjacent centerline segments cross. */
export function selfIntersects(xs: ArrayLike<number>, ys: ArrayLike<number>): boolean {
  const n = xs.length;
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    for (let j = i + 2; j < n; j++) {
      const j2 = (j + 1) % n;
      if (j2 === i) continue;
      if (
        segmentsCross(
          xs[i] ?? 0,
          ys[i] ?? 0,
          xs[i2] ?? 0,
          ys[i2] ?? 0,
          xs[j] ?? 0,
          ys[j] ?? 0,
          xs[j2] ?? 0,
          ys[j2] ?? 0,
        )
      )
        return true;
    }
  }
  return false;
}

function isClean(geo: Geometry): boolean {
  if (geo.length < 900 || geo.length > 4500) return false;
  for (const k of geo.kappa) if (Math.abs(k) > 1 / MIN_RADIUS_M) return false;
  const clearance = geo.width * 1.5;
  const skip = Math.ceil((geo.width * 4) / geo.ds);
  const n = geo.n;
  for (let i = 0; i < n; i++) {
    for (let j = i + skip; j < n; j++) {
      if (n - (j - i) < skip) continue;
      const d = Math.hypot((geo.x[i] ?? 0) - (geo.x[j] ?? 0), (geo.y[i] ?? 0) - (geo.y[j] ?? 0));
      if (d < clearance) return false;
    }
  }
  return !selfIntersects(geo.x, geo.y);
}

/** Clearance from the start line to any corner's start or end (SIM_API.md). */
export const START_LINE_CLEARANCE_M = 30;

/** True when the start line (s = 0) sits on a straight, clear of every corner by the margin. */
export function startLineClear(geo: Geometry): boolean {
  return geo.corners.every(
    (c) =>
      c.start_m <= c.end_m &&
      c.start_m >= START_LINE_CLEARANCE_M &&
      c.end_m <= geo.length - START_LINE_CLEARANCE_M,
  );
}

function circularDistance(a: number, b: number, length: number): number {
  const d = Math.abs(a - b) % length;
  return Math.min(d, length - d);
}

/**
 * Rotating the control point list moves the start line without changing the
 * closed curve. Picks the first control point that sits on a straight, clear of
 * every corner, and moves it to the origin.
 */
function placeStartLine(track: Track, geo: Geometry): Track | undefined {
  const points = track.control_points;
  for (let k = 0; k < points.length; k++) {
    const s0 = geo.knots[k] ?? 0;
    const clear = geo.corners.every((c) => {
      const inside =
        c.start_m <= c.end_m ? s0 >= c.start_m && s0 <= c.end_m : s0 >= c.start_m || s0 <= c.end_m;
      return (
        !inside &&
        circularDistance(s0, c.start_m, geo.length) >= START_LINE_CLEARANCE_M &&
        circularDistance(s0, c.end_m, geo.length) >= START_LINE_CLEARANCE_M
      );
    });
    if (!clear) continue;
    const rotated = [...points.slice(k), ...points.slice(0, k)];
    const [ox, oy] = rotated[0] ?? [0, 0];
    const candidate: Track = {
      ...track,
      control_points: rotated.map(([x = 0, y = 0]): [number, number] => [
        round(x - ox, 1),
        round(y - oy, 1),
      ]),
    };
    const placed = buildGeometry(candidate);
    if (isClean(placed) && startLineClear(placed)) return candidate;
  }
  return undefined;
}

export function generateTrackStub(seed: number): Track {
  const rng = mulberry32(subSeed(seed, 0x7a11));
  for (let attempt = 0; attempt < 200; attempt++) {
    const count = 8 + Math.floor(rng() * 6);
    const baseRadius = 170 + rng() * 140;
    const width = 10 + Math.floor(rng() * 5);
    const spin = rng() * 2 * Math.PI;
    const raw: [number, number][] = [];
    for (let k = 0; k < count; k++) {
      // Increasing angle with y down runs clockwise on screen.
      const angle = spin + ((k + (rng() - 0.5) * 0.6) / count) * 2 * Math.PI;
      const radius = baseRadius * (0.6 + 0.6 * rng());
      raw.push([radius * Math.cos(angle), radius * Math.sin(angle)]);
    }
    const [ox, oy] = raw[0] ?? [0, 0];
    const points = raw.map(([x, y]): [number, number] => [round(x - ox, 1), round(y - oy, 1)]);
    const track: Track = {
      id: `gen-${GENERATOR_VERSION}-${seed >>> 0}`,
      name: `Generated ${seed >>> 0}`,
      kind: 'generated',
      width_m: width,
      control_points: points,
      generator: { version: GENERATOR_VERSION, seed: seed >>> 0 },
    };
    try {
      const geo = buildGeometry(track);
      if (!isClean(geo)) continue;
      const placed = placeStartLine(track, geo);
      if (placed) return placed;
    } catch {
      // Degenerate control points: draw again.
    }
  }
  throw new Error(`track generator found no clean circuit for seed ${seed}`);
}
