/**
 * Track geometry: a closed centripetal Catmull-Rom spline through the control
 * points, resampled at an even spacing close to 2 m.
 */
import type { Track, TrackGeometry } from '../generated/types.js';
import type { TrackCorner } from '../types.js';
import { round, wrapAngle } from './util.js';

const TARGET_DS_M = 2;
/** Curvature above this (radius under 200 m) counts as cornering. */
const CORNER_KAPPA = 1 / 200;
/** Runs this close together in the same direction merge into one corner. */
const CORNER_MERGE_M = 12;
/** Runs that turn less than this are kinks, not corners. */
const CORNER_MIN_ANGLE_DEG = 12;

interface Segment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  cx: number;
  cy: number;
  dx: number;
  dy: number;
  /** Cumulative arc length at sub-step boundaries, from the segment start. */
  table: Float64Array;
  length: number;
}

/** Full-precision geometry used by the simulation. */
export interface Geometry {
  length: number;
  ds: number;
  n: number;
  x: Float64Array;
  y: Float64Array;
  heading: Float64Array;
  kappa: Float64Array;
  width: number;
  corners: TrackCorner[];
  /** Distance along the lap of each control point (the first is 0). */
  knots: number[];
}

function segmentFor(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
): Omit<Segment, 'table' | 'length'> {
  const t01 = Math.sqrt(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]));
  const t12 = Math.sqrt(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]));
  const t23 = Math.sqrt(Math.hypot(p3[0] - p2[0], p3[1] - p2[1]));
  const m1x = p2[0] - p1[0] + t12 * ((p1[0] - p0[0]) / t01 - (p2[0] - p0[0]) / (t01 + t12));
  const m1y = p2[1] - p1[1] + t12 * ((p1[1] - p0[1]) / t01 - (p2[1] - p0[1]) / (t01 + t12));
  const m2x = p2[0] - p1[0] + t12 * ((p3[0] - p2[0]) / t23 - (p3[0] - p1[0]) / (t12 + t23));
  const m2y = p2[1] - p1[1] + t12 * ((p3[1] - p2[1]) / t23 - (p3[1] - p1[1]) / (t12 + t23));
  return {
    ax: 2 * (p1[0] - p2[0]) + m1x + m2x,
    ay: 2 * (p1[1] - p2[1]) + m1y + m2y,
    bx: -3 * (p1[0] - p2[0]) - 2 * m1x - m2x,
    by: -3 * (p1[1] - p2[1]) - 2 * m1y - m2y,
    cx: m1x,
    cy: m1y,
    dx: p1[0],
    dy: p1[1],
  };
}

function speedAt(s: Omit<Segment, 'table' | 'length'>, t: number): number {
  const dx = 3 * s.ax * t * t + 2 * s.bx * t + s.cx;
  const dy = 3 * s.ay * t * t + 2 * s.by * t + s.cy;
  return Math.hypot(dx, dy);
}

// 3-point Gauss-Legendre on [0, 1]
const GL_T = [0.5 - Math.sqrt(15) / 10, 0.5, 0.5 + Math.sqrt(15) / 10];
const GL_W = [5 / 18, 8 / 18, 5 / 18];

function buildSegments(points: [number, number][]): Segment[] {
  const n = points.length;
  const at = (i: number): [number, number] => {
    const p = points[((i % n) + n) % n];
    if (!p) throw new Error('control point index out of range');
    return p;
  };
  const segments: Segment[] = [];
  for (let i = 0; i < n; i++) {
    const base = segmentFor(at(i - 1), at(i), at(i + 1), at(i + 2));
    const chord = Math.hypot(at(i + 1)[0] - at(i)[0], at(i + 1)[1] - at(i)[1]);
    const steps = Math.max(64, Math.ceil(chord / 0.5));
    const table = new Float64Array(steps + 1);
    for (let k = 0; k < steps; k++) {
      const t0 = k / steps;
      let len = 0;
      for (let q = 0; q < 3; q++)
        len += (GL_W[q] ?? 0) * speedAt(base, t0 + (GL_T[q] ?? 0) / steps);
      table[k + 1] = (table[k] ?? 0) + len / steps;
    }
    segments.push({ ...base, table, length: table[steps] ?? 0 });
  }
  return segments;
}

/** Throws a readable message if the control points cannot make a track. */
export function checkControlPoints(points: [number, number][]): void {
  if (points.length < 4)
    throw new Error(`a track needs at least 4 control points, got ${points.length}`);
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (!a || !b) continue;
    if (!a.every(Number.isFinite)) throw new Error(`control point ${i} is not a finite [x, y]`);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1) {
      throw new Error(`control points ${i} and ${(i + 1) % points.length} are less than 1 m apart`);
    }
  }
}

export function buildGeometry(track: Track): Geometry {
  const points = track.control_points.map((p) => [p[0] ?? 0, p[1] ?? 0] as [number, number]);
  checkControlPoints(points);
  const segments = buildSegments(points);
  const splineLength = segments.reduce((sum, s) => sum + s.length, 0);
  const n = Math.max(8, Math.round(splineLength / TARGET_DS_M));
  // length_m is published to the millimetre and must equal ds_m * n exactly, so
  // sample on that rounded length (the last gap absorbs under half a millimetre).
  const length = round(splineLength, 3);
  const ds = length / n;

  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const heading = new Float64Array(n);
  const kappa = new Float64Array(n);

  let segIndex = 0;
  let segStart = 0;
  for (let i = 0; i < n; i++) {
    const target = i * ds;
    let seg = segments[segIndex];
    while (seg && target > segStart + seg.length && segIndex < segments.length - 1) {
      segStart += seg.length;
      segIndex++;
      seg = segments[segIndex];
    }
    if (!seg) throw new Error('ran out of segments');
    // Invert the arc-length table for this segment.
    const local = target - segStart;
    const table = seg.table;
    const steps = table.length - 1;
    let lo = 0;
    let hi = steps;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((table[mid] ?? 0) <= local) lo = mid;
      else hi = mid;
    }
    const l0 = table[lo] ?? 0;
    const l1 = table[hi] ?? l0;
    const frac = l1 > l0 ? Math.min(1, Math.max(0, (local - l0) / (l1 - l0))) : 0;
    const t = (lo + frac) / steps;
    const px = ((seg.ax * t + seg.bx) * t + seg.cx) * t + seg.dx;
    const py = ((seg.ay * t + seg.by) * t + seg.cy) * t + seg.dy;
    const d1x = 3 * seg.ax * t * t + 2 * seg.bx * t + seg.cx;
    const d1y = 3 * seg.ay * t * t + 2 * seg.by * t + seg.cy;
    const d2x = 6 * seg.ax * t + 2 * seg.bx;
    const d2y = 6 * seg.ay * t + 2 * seg.by;
    const sp = Math.hypot(d1x, d1y);
    x[i] = px;
    y[i] = py;
    heading[i] = Math.atan2(d1y, d1x);
    // With y down, a positive cross product turns clockwise on screen (a right turn).
    kappa[i] = sp > 1e-9 ? (d1x * d2y - d1y * d2x) / (sp * sp * sp) : 0;
  }

  return {
    length,
    ds,
    n,
    x,
    y,
    heading,
    kappa,
    width: track.width_m,
    corners: detectCorners(kappa, ds, length),
    knots: segments.reduce<number[]>(
      (acc, seg, i) =>
        i === 0
          ? [0]
          : [...acc, (acc[i - 1] ?? 0) + (segments[i - 1]?.length ?? 0) * (length / splineLength)],
      [],
    ),
  };
}

function detectCorners(kappaRaw: Float64Array, ds: number, length: number): TrackCorner[] {
  const n = kappaRaw.length;
  // Light smoothing so spline knots do not split corners.
  const kappa = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -2; k <= 2; k++) sum += kappaRaw[(i + k + n) % n] ?? 0;
    kappa[i] = sum / 5;
  }
  // Start scanning at a straight so no run wraps the scan boundary.
  let start = 0;
  let calmest = Infinity;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(kappa[i] ?? 0);
    if (a < calmest) {
      calmest = a;
      start = i;
    }
  }
  interface Run {
    from: number; // offset from scan start
    to: number; // inclusive
    sign: number;
  }
  const runs: Run[] = [];
  let current: Run | undefined;
  for (let k = 0; k < n; k++) {
    const kv = kappa[(start + k) % n] ?? 0;
    const sign = Math.abs(kv) >= CORNER_KAPPA ? Math.sign(kv) : 0;
    if (current && sign === current.sign) {
      current.to = k;
    } else {
      if (current) runs.push(current);
      current = sign !== 0 ? { from: k, to: k, sign } : undefined;
    }
  }
  if (current) runs.push(current);

  const merged: Run[] = [];
  const mergeGap = Math.round(CORNER_MERGE_M / ds);
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && last.sign === run.sign && run.from - last.to <= mergeGap) last.to = run.to;
    else merged.push({ ...run });
  }

  const corners: TrackCorner[] = [];
  for (const run of merged) {
    let angle = 0;
    let apex = run.from;
    let peak = 0;
    for (let k = run.from; k <= run.to; k++) {
      const kv = kappaRaw[(start + k) % n] ?? 0;
      angle += Math.abs(kv) * ds;
      if (Math.abs(kv) > peak) {
        peak = Math.abs(kv);
        apex = k;
      }
    }
    const angleDeg = (angle * 180) / Math.PI;
    if (angleDeg < CORNER_MIN_ANGLE_DEG || peak <= 0) continue;
    const pos = (k: number): number => round((((start + k) % n) * ds) % length, 3);
    corners.push({
      id: 0,
      direction: run.sign > 0 ? 'right' : 'left',
      start_m: pos(run.from),
      apex_m: pos(apex),
      end_m: pos(run.to),
      min_radius_m: round(1 / peak, 2),
      angle_deg: round(angleDeg, 1),
    });
  }
  // Driving order by apex; a corner spanning the start line keeps start_m > end_m.
  corners.sort((a, b) => a.apex_m - b.apex_m);
  corners.forEach((c, i) => (c.id = i + 1));
  return corners;
}

export function geometryToJson(track: Track, geo: Geometry): TrackGeometry {
  const half = geo.width / 2;
  const centerline: [number, number][] = [];
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  const curvature: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < geo.n; i++) {
    const cx = geo.x[i] ?? 0;
    const cy = geo.y[i] ?? 0;
    const h = geo.heading[i] ?? 0;
    // Right-hand normal on screen (y down) is the heading turned clockwise by 90 degrees.
    const nx = -Math.sin(h);
    const ny = Math.cos(h);
    const l: [number, number] = [round(cx - half * nx, 3), round(cy - half * ny, 3)];
    const r: [number, number] = [round(cx + half * nx, 3), round(cy + half * ny, 3)];
    centerline.push([round(cx, 3), round(cy, 3)]);
    left.push(l);
    right.push(r);
    curvature.push(round(geo.kappa[i] ?? 0, 6));
    for (const [px, py] of [l, r]) {
      minX = Math.min(minX, px);
      minY = Math.min(minY, py);
      maxX = Math.max(maxX, px);
      maxY = Math.max(maxY, py);
    }
  }
  return {
    track_id: track.id,
    name: track.name,
    kind: track.kind,
    length_m: geo.length,
    width_m: track.width_m,
    ds_m: geo.ds,
    centerline,
    left_edge: left,
    right_edge: right,
    curvature,
    sector_starts_m: [0, round(geo.length / 3, 3), round((2 * geo.length) / 3, 3)],
    corners: geo.corners,
    start: {
      x: round(geo.x[0] ?? 0, 3),
      y: round(geo.y[0] ?? 0, 3),
      heading_rad: round(wrapAngle(geo.heading[0] ?? 0), 6),
    },
    bounds: { min_x: minX, min_y: minY, max_x: maxX, max_y: maxY },
  };
}

/** Position, heading, and curvature at distance s (any real number) along the lap. */
export function poseAt(
  geo: Geometry,
  s: number,
): { x: number; y: number; heading: number; kappa: number } {
  const f = (((s % geo.length) + geo.length) % geo.length) / geo.ds;
  const i = Math.floor(f) % geo.n;
  const j = (i + 1) % geo.n;
  const u = f - Math.floor(f);
  const h0 = geo.heading[i] ?? 0;
  const dh = wrapAngle((geo.heading[j] ?? 0) - h0);
  return {
    x: (geo.x[i] ?? 0) + ((geo.x[j] ?? 0) - (geo.x[i] ?? 0)) * u,
    y: (geo.y[i] ?? 0) + ((geo.y[j] ?? 0) - (geo.y[i] ?? 0)) * u,
    heading: wrapAngle(h0 + dh * u),
    kappa: (geo.kappa[i] ?? 0) + ((geo.kappa[j] ?? 0) - (geo.kappa[i] ?? 0)) * u,
  };
}
