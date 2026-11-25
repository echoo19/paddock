/**
 * Broadcast camera. The view at time t is a pure function of t, the mode, and
 * the viewport, so seeking to the same time always frames the same shot.
 *
 * Leader and pack modes change what they frame at discrete moments: the
 * leader changes, or a car retires and leaves the pack. Each such moment
 * starts an eased transition from the view as it was to the new one, and the
 * transition's length grows with the distance it has to cover, so the camera
 * never pans faster than about one screen of track per second of replay,
 * however far apart the old and new subjects are (a leader retiring into the
 * run-off, a car half a lap behind taking over). Positions are always read at
 * the current time, so the camera does not lag behind the car it follows.
 *
 * The leader timeline is worked out once per replay at frame resolution, with
 * the exact change times found by bisection, and a lead shorter than a quarter
 * of a second that reverts is ignored, so a momentary tie at the line does not
 * swing the camera.
 */
import { isRetired, poseAt, type ReplayIndex } from './replay-index';
import { leadSubjectAt } from './tower';

export type CameraMode =
  { kind: 'leader' } | { kind: 'car'; car: number } | { kind: 'pack' } | { kind: 'track' };

export interface View {
  /** World point at the viewport center, meters. */
  cx: number;
  cy: number;
  /** Pixels per meter. */
  zoom: number;
}

export interface Viewport {
  width: number;
  height: number;
}

/** Meters of track visible across the short side of the screen when following a car. */
const FOLLOW_SPAN_M = 56;
const LOOK_AHEAD_S = 0.3;
/** Transition speed: meters of world per replay second, about one screen of track. */
export const PAN_SPEED_M_S = 60;
/** Shortest and longest transition, replay seconds. */
export const TRANSITION_MIN_S = 0.8;
export const TRANSITION_MAX_S = 8;
/** A lead shorter than this that reverts to the previous leader is ignored. */
const MIN_LEAD_S = 0.25;
/**
 * The timing tower (288 px) and the minimap (232 px) sit 20 px in from the
 * stage's sides; the pack camera keeps this much clear on each side of a
 * stage wide enough to carry them.
 */
const SIDE_PANEL_PX = 320;
const PANEL_STAGE_MIN_W = 960;
/** Transitions further back than this many are treated as finished. */
const MAX_CHAIN = 32;

export function trackFitView(index: ReplayIndex, vp: Viewport, padding = 0.08): View {
  const b = index.replay.track.bounds;
  const w = b.max_x - b.min_x + index.replay.track.width_m * 2;
  const h = b.max_y - b.min_y + index.replay.track.width_m * 2;
  const zoom = Math.min(
    (vp.width * (1 - padding * 2)) / Math.max(1, w),
    (vp.height * (1 - padding * 2)) / Math.max(1, h),
  );
  return { cx: (b.min_x + b.max_x) / 2, cy: (b.min_y + b.max_y) / 2, zoom };
}

function followZoom(vp: Viewport): number {
  const short = Math.min(vp.width, vp.height);
  // Small stages (workshop, entry replays) frame tighter so the car stays readable.
  const span = Math.min(FOLLOW_SPAN_M, Math.max(34, short / 9));
  return Math.max(2, short / span);
}

/** Follow one car at time t, with a short look-ahead along its motion. */
function chaseView(index: ReplayIndex, car: number, t: number, vp: Viewport): View {
  const p = poseAt(index, car, t);
  const ahead = poseAt(index, car, Math.min(index.duration, t + LOOK_AHEAD_S));
  // Pull back a little at speed, like a broadcast chase camera.
  const zoom = followZoom(vp) / (1 + Math.max(0, p.speed - 25) / 200);
  return { cx: p.x + (ahead.x - p.x) * 0.6, cy: p.y + (ahead.y - p.y) * 0.6, zoom };
}

function packView(index: ReplayIndex, members: boolean[], t: number, vp: Viewport): View {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  members.forEach((inPack, car) => {
    if (!inPack) return;
    const p = poseAt(index, car, t);
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  });
  if (!Number.isFinite(minX)) {
    const p = poseAt(index, 0, t);
    minX = maxX = p.x;
    minY = maxY = p.y;
  }
  const margin = 46;
  // On the full stage the tower and the minimap stand down the two sides; the
  // pack is framed in the clear middle between them, so no car runs under a
  // panel, even when the field spreads round the whole track.
  const side = vp.width >= PANEL_STAGE_MIN_W ? Math.min(SIDE_PANEL_PX, vp.width * 0.24) : 0;
  const clear = { width: vp.width - side * 2, height: vp.height };
  const z = Math.min(
    clear.width / (maxX - minX + margin * 2),
    clear.height / (maxY - minY + margin * 2),
  );
  const zoom = Math.min(followZoom(vp), Math.max(trackFitView(index, clear).zoom, z));
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, zoom };
}

/** Blend two views; zoom blends in log space. */
export function blendViews(a: View, b: View, u: number): View {
  const k = Math.min(1, Math.max(0, u));
  return {
    cx: a.cx + (b.cx - a.cx) * k,
    cy: a.cy + (b.cy - a.cy) * k,
    zoom: Math.exp(Math.log(a.zoom) + (Math.log(b.zoom) - Math.log(a.zoom)) * k),
  };
}

/** Smoothstep: zero velocity at both ends, peak slope 1.5. */
function ease(u: number): number {
  const k = Math.min(1, Math.max(0, u));
  return k * k * (3 - 2 * k);
}

/**
 * A sequence of regimes, each starting at `starts[i]` and framed by
 * `steady(i, t)`. The view eases from the previous regime's view into the new
 * one over a time proportional to the distance between them when it starts.
 */
interface Regimes {
  starts: number[];
  steady: (i: number, t: number) => View;
  durations: Map<number, number>;
}

function regimeAt(starts: number[], t: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? Infinity) <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Transition length for regime i: its distance at the start over the pan speed, clamped. */
export function transitionSeconds(distanceM: number): number {
  return Math.min(TRANSITION_MAX_S, Math.max(TRANSITION_MIN_S, distanceM / PAN_SPEED_M_S));
}

function chained(r: Regimes, i: number, t: number, depth = 0): View {
  const target = r.steady(i, t);
  if (i === 0 || depth >= MAX_CHAIN) return target;
  const start = r.starts[i] ?? 0;
  let T = r.durations.get(i);
  if (T === undefined) {
    const from = chained(r, i - 1, start, depth + 1);
    const to = r.steady(i, start);
    T = transitionSeconds(Math.hypot(to.cx - from.cx, to.cy - from.cy));
    r.durations.set(i, T);
  }
  const u = (t - start) / T;
  if (u >= 1) return target;
  return blendViews(chained(r, i - 1, t, depth + 1), target, ease(u));
}

/** Whom the leader camera follows from when (`leadSubjectAt`), worked out once per replay. */
export interface LeaderTimeline {
  starts: number[];
  cars: number[];
}

const timelines = new WeakMap<ReplayIndex, LeaderTimeline>();

export function leaderTimeline(index: ReplayIndex): LeaderTimeline {
  const cached = timelines.get(index);
  if (cached) return cached;
  const dt = index.replay.dt_s;
  const first = leadSubjectAt(index, 0);
  const raw: { start: number; car: number }[] = [{ start: 0, car: first }];
  let prev = first;
  for (let f = 1; f < index.replay.frame_count; f++) {
    const t = f * dt;
    const lead = leadSubjectAt(index, t);
    if (lead === prev) continue;
    // Bisect between the frames for the change time.
    let lo = t - dt;
    let hi = t;
    for (let k = 0; k < 24; k++) {
      const mid = (lo + hi) / 2;
      if (leadSubjectAt(index, mid) === prev) lo = mid;
      else hi = mid;
    }
    raw.push({ start: hi, car: lead });
    prev = lead;
  }
  // Drop leads that are too short and revert (A, then B briefly, then A again).
  const merged: { start: number; car: number }[] = [];
  for (let i = 0; i < raw.length; i++) {
    const seg = raw[i]!;
    const next = raw[i + 1];
    const before = merged[merged.length - 1];
    if (before && next && next.start - seg.start < MIN_LEAD_S && next.car === before.car) {
      i++;
      continue;
    }
    if (before && before.car === seg.car) continue;
    merged.push(seg);
  }
  const timeline = { starts: merged.map((s) => s.start), cars: merged.map((s) => s.car) };
  timelines.set(index, timeline);
  return timeline;
}

/** The car the leader camera is on at time t (its timeline, short reverting leads dropped). */
export function leaderCameraCarAt(index: ReplayIndex, t: number): number {
  const tl = leaderTimeline(index);
  return tl.cars[regimeAt(tl.starts, t)] ?? 0;
}

/** The pack changes membership only when a car retires. */
function packRegimes(index: ReplayIndex): { starts: number[]; members: boolean[][] } {
  const times = [
    ...new Set(index.retiredAt.filter((t): t is number => t !== undefined && t > 0)),
  ].sort((a, b) => a - b);
  const starts = [0, ...times];
  const members = starts.map((s) => {
    const m = index.cars.map((_, car) => !isRetired(index, car, s));
    return m.some(Boolean) ? m : index.cars.map(() => true);
  });
  return { starts, members };
}

const regimeCache = new WeakMap<ReplayIndex, Map<string, Regimes>>();

function regimes(index: ReplayIndex, kind: 'leader' | 'pack', vp: Viewport): Regimes {
  let byKey = regimeCache.get(index);
  if (!byKey) {
    byKey = new Map();
    regimeCache.set(index, byKey);
  }
  const key = `${kind}:${vp.width}x${vp.height}`;
  let r = byKey.get(key);
  if (!r) {
    if (kind === 'leader') {
      const tl = leaderTimeline(index);
      r = {
        starts: tl.starts,
        steady: (i, t) => chaseView(index, tl.cars[i] ?? 0, t, vp),
        durations: new Map(),
      };
    } else {
      const pr = packRegimes(index);
      r = {
        starts: pr.starts,
        steady: (i, t) => packView(index, pr.members[i] ?? [], t, vp),
        durations: new Map(),
      };
    }
    // Viewports change on resize; keep the cache small.
    if (byKey.size > 8) byKey.clear();
    byKey.set(key, r);
  }
  return r;
}

export function cameraAt(index: ReplayIndex, mode: CameraMode, t: number, vp: Viewport): View {
  if (mode.kind === 'track') return trackFitView(index, vp);
  if (mode.kind === 'car') return chaseView(index, mode.car, t, vp);
  const r = regimes(index, mode.kind, vp);
  return chained(r, regimeAt(r.starts, t), t);
}

export function worldToScreen(view: View, vp: Viewport, x: number, y: number): [number, number] {
  return [(x - view.cx) * view.zoom + vp.width / 2, (y - view.cy) * view.zoom + vp.height / 2];
}
