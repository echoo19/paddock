// Broadcast camera. The view is a pure function of t, mode and viewport, so a seek
// always frames the same shot. Subject changes ease at about one screen of track per second.
import { isRetired, poseAt, type ReplayIndex } from './replay-index';
import { leadSubjectAt } from './tower';

export type CameraMode =
  | { kind: 'leader' }
  | { kind: 'car'; car: number }
  | { kind: 'pack' }
  | { kind: 'track' }
  /** A ghost pair: both cars while they fit, else just `car`. */
  | { kind: 'pair'; car: number };

export interface View {
  /** World point at the anchor, meters. */
  cx: number;
  cy: number;
  /** Pixels per meter. */
  zoom: number;
  /** Screen position of (cx, cy) in CSS px. Defaults to the viewport center. */
  ax?: number;
  ay?: number;
}

/** CSS px from the stage's top-left. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Viewport {
  width: number;
  height: number;
  /** Fixed overlay panels in stage CSS px. Pack and grid framings keep cars out from under them. */
  panels?: readonly Rect[];
  /** CSS px per art pixel. Default 2. */
  artPx?: number;
  /** Device px per art pixel. Default 2. */
  devPx?: number;
  /** Cut between subjects instead of panning. */
  reducedMotion?: boolean;
}

const LOOK_AHEAD_S = 0.3;
/** Meters per replay second, about one screen of track. */
export const PAN_SPEED_M_S = 60;
/** Replay seconds. */
export const TRANSITION_MIN_S = 0.8;
export const TRANSITION_MAX_S = 8;
/** Share of the screen two far subjects take when the camera pulls back between them. */
const PULL_FILL = 0.7;
/** The pull zooms out at most 2x, and never below 3 px per meter. */
const PULL_MAX = 2;
const PULL_MIN_PPM = 3;
/** Beyond this many screens apart, even the pull loses one subject, so cut. */
const CUT_ROOMS = 4;
/** A lead this short that reverts is ignored, so a tie at the line does not swing the camera. */
const MIN_LEAD_S = 0.25;
/** Narrower stages ignore the side panels and keep only the bottom controls clear. */
const PANEL_STAGE_MIN_W = 960;
const CLEAR_INSET_PX = 12;
/** Half a GT car's length plus a little, m. */
const CAR_REACH_M = 2.7;
/** Label room round a car, CSS px. A label is 18 px tall, 6 px above the body, 48 px wide. */
const LABEL_ABOVE_PX = 28;
const LABEL_BELOW_PX = 6;
const LABEL_SIDE_PX = 26;
/** The grid framing holds until a car has left its slot by this much, m. */
const LAUNCH_M = 2.5;
/** Replay seconds. */
const GRID_EASE_S = 1.6;
/** Older transitions are treated as finished. */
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

/** Zoom ladder: the largest 2^(k/4) pixels per meter not above `ppm`. */
export function ladderFloor(ppm: number): number {
  const k = Math.floor(Math.log2(Math.max(0.25, ppm)) * 4 + 1e-9);
  return 2 ** (k / 4);
}

/** Chase zoom in art px per meter: about 46 m across the short side, at least 22 m, on the ladder. */
export function chasePpm(artShort: number): number {
  const span = Math.min(46, Math.max(22, artShort / 8));
  return ladderFloor(Math.min(9.6, Math.max(3, artShort / span)));
}

const artPxOf = (vp: Viewport) => vp.artPx ?? 2;

function followZoom(vp: Viewport): number {
  const a = artPxOf(vp);
  return chasePpm(Math.min(vp.width, vp.height) / a) * a;
}

/** The part of the stage no panel covers, inset. */
export function clearRect(vp: Viewport): Rect {
  let left = 0;
  let right = vp.width;
  let bottom = vp.height;
  for (const p of vp.panels ?? []) {
    if (p.w <= 0 || p.h <= 0) continue;
    // A panel starting in the lower part of the stage is a bottom control.
    if (p.y > vp.height * 0.5) {
      bottom = Math.min(bottom, p.y);
      continue;
    }
    if (vp.width < PANEL_STAGE_MIN_W) continue;
    if (p.x + p.w / 2 < vp.width / 2) left = Math.max(left, p.x + p.w);
    else right = Math.min(right, p.x);
  }
  const i = CLEAR_INSET_PX;
  return {
    x: left + i,
    y: i,
    w: Math.max(40, right - left - i * 2),
    h: Math.max(40, bottom - i * 2),
  };
}

function anchorOf(view: View, vp: Viewport): [number, number] {
  return [view.ax ?? vp.width / 2, view.ay ?? vp.height / 2];
}

export function viewCenter(view: View, vp: Viewport): [number, number] {
  const [ax, ay] = anchorOf(view, vp);
  return [view.cx - (ax - vp.width / 2) / view.zoom, view.cy - (ay - vp.height / 2) / view.zoom];
}

function chaseView(index: ReplayIndex, car: number, t: number, vp: Viewport): View {
  const p = poseAt(index, car, t);
  const ahead = poseAt(index, car, Math.min(index.duration, t + LOOK_AHEAD_S));
  return { cx: p.x + (ahead.x - p.x) * 0.6, cy: p.y + (ahead.y - p.y) * 0.6, zoom: followZoom(vp) };
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function carBounds(index: ReplayIndex, members: boolean[], t: number): Bounds {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  members.forEach((inPack, car) => {
    if (!inPack) return;
    const p = poseAt(index, car, t);
    b.minX = Math.min(b.minX, p.x);
    b.minY = Math.min(b.minY, p.y);
    b.maxX = Math.max(b.maxX, p.x);
    b.maxY = Math.max(b.maxY, p.y);
  });
  if (!Number.isFinite(b.minX)) {
    const p = poseAt(index, 0, t);
    b.minX = b.maxX = p.x;
    b.minY = b.maxY = p.y;
  }
  return b;
}

function fitZoom(b: Bounds, rect: Rect): number {
  return Math.min(
    (rect.w - LABEL_SIDE_PX * 2) / (b.maxX - b.minX + CAR_REACH_M * 2),
    (rect.h - LABEL_ABOVE_PX - LABEL_BELOW_PX) / (b.maxY - b.minY + CAR_REACH_M * 2),
  );
}

/** The anchor is in screen px, so the box lands mid-area at any zoom. */
function framed(b: Bounds, rect: Rect, zoom: number): View {
  return {
    cx: (b.minX + b.maxX) / 2,
    cy: (b.minY + b.maxY) / 2,
    zoom,
    ax: rect.x + rect.w / 2,
    ay: rect.y + rect.h / 2 + (LABEL_ABOVE_PX - LABEL_BELOW_PX) / 2,
  };
}

function packView(index: ReplayIndex, members: boolean[], t: number, vp: Viewport): View {
  const rect = clearRect(vp);
  const b = carBounds(index, members, t);
  const fit = trackFitView(index, { width: rect.w, height: rect.h }).zoom;
  const zoom = Math.min(followZoom(vp), Math.max(fit, fitZoom(b, rect)));
  return framed(b, rect, zoom);
}

/** Lowest share of the chase zoom the pair framing goes to before letting the other car go. */
export const PAIR_MIN_ZOOM_SHARE = 0.32;
/** Spread past the minimum zoom, as a share of it, over which the frame slides onto `car`. */
const PAIR_HANDOFF = 0.35;

/** Zoom and centre move continuously with the gap, so a still frame equals a playing one. */
export function pairView(index: ReplayIndex, car: number, t: number, vp: Viewport): View {
  const n = index.cars.length;
  if (n < 2) return chaseView(index, car, t, vp);
  const members = index.cars.map(() => true);
  const rect = clearRect(vp);
  const b = carBounds(index, members, t);
  const max = followZoom(vp);
  const min = max * PAIR_MIN_ZOOM_SHARE;
  const fit = fitZoom(b, rect);
  if (fit >= min) return framed(b, rect, Math.min(max, fit));
  const u = Math.min(1, (min - fit) / (min * PAIR_HANDOFF));
  const pair = framed(b, rect, min);
  const own = chaseView(index, car, t, vp);
  const [px, py] = viewCenter(pair, vp);
  return {
    cx: px + (own.cx - px) * u,
    cy: py + (own.cy - py) * u,
    zoom: min,
  };
}

export function launchTime(index: ReplayIndex): number {
  const cached = launches.get(index);
  if (cached !== undefined) return cached;
  const dt = index.replay.dt_s;
  const grid = index.cars.map((_, car) => poseAt(index, car, 0));
  let at = index.duration;
  for (let f = 1; f < index.replay.frame_count && at === index.duration; f++) {
    const t = f * dt;
    for (let car = 0; car < grid.length; car++) {
      const p = poseAt(index, car, t);
      if (Math.hypot(p.x - grid[car]!.x, p.y - grid[car]!.y) >= LAUNCH_M) {
        at = t;
        break;
      }
    }
  }
  launches.set(index, at);
  return at;
}
const launches = new WeakMap<ReplayIndex, number>();

function gridView(index: ReplayIndex, t: number, vp: Viewport): View {
  const rect = clearRect(vp);
  const all = index.cars.map(() => true);
  const z = Math.min(followZoom(vp), fitZoom(carBounds(index, all, 0), rect));
  return framed(carBounds(index, all, t), rect, z);
}

/** Zoom blends in log space; with a viewport, anchors blend in screen px. */
export function blendViews(a: View, b: View, u: number, vp?: Viewport): View {
  const k = Math.min(1, Math.max(0, u));
  const out: View = {
    cx: a.cx + (b.cx - a.cx) * k,
    cy: a.cy + (b.cy - a.cy) * k,
    zoom: Math.exp(Math.log(a.zoom) + (Math.log(b.zoom) - Math.log(a.zoom)) * k),
  };
  const anchoredView = (v: View) => v.ax !== undefined || v.ay !== undefined;
  if (!vp || (!anchoredView(a) && !anchoredView(b))) return out;
  const [ax0, ay0] = anchorOf(a, vp);
  const [ax1, ay1] = anchorOf(b, vp);
  return { ...out, ax: ax0 + (ax1 - ax0) * k, ay: ay0 + (ay1 - ay0) * k };
}

export function anchored(view: View, vp: Viewport): View {
  const [ax, ay] = anchorOf(view, vp);
  return { ...view, ax, ay };
}

/** Smoothstep: zero velocity at both ends. */
function ease(u: number): number {
  const k = Math.min(1, Math.max(0, u));
  return k * k * (3 - 2 * k);
}

/** Regime i starts at starts[i]; the view eases in from the previous one over a time set by distance. */
interface Regimes {
  starts: number[];
  steady: (i: number, t: number) => View;
  durations: Map<number, number>;
  vp: Viewport;
  pull?: boolean;
  /** Regime i starts because the previous car took the flag; a far change then cuts. */
  cutAfterFlag?: (i: number) => boolean;
  /** Replay seconds. */
  minEase?: (i: number) => number;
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

export function transitionSeconds(distanceM: number): number {
  return Math.min(TRANSITION_MAX_S, Math.max(TRANSITION_MIN_S, distanceM / PAN_SPEED_M_S));
}

function chained(r: Regimes, i: number, t: number, depth = 0): View {
  const target = r.steady(i, t);
  if (i === 0 || depth >= MAX_CHAIN) return target;
  if (r.vp.reducedMotion) return target;
  const start = r.starts[i] ?? 0;
  let T = r.durations.get(i);
  if (T === undefined) {
    const from = chained(r, i - 1, start, depth + 1);
    const to = r.steady(i, start);
    const [fx, fy] = viewCenter(from, r.vp);
    const [tx, ty] = viewCenter(to, r.vp);
    const d = Math.hypot(tx - fx, ty - fy);
    // After the flag, a car too far to pull back to is a cut, as a broadcast cuts to the next car.
    const far = r.pull && d / pullRoom(to.zoom, r.vp) > CUT_ROOMS;
    T = far && r.cutAfterFlag?.(i) ? 0 : Math.max(r.minEase?.(i) ?? 0, transitionSeconds(d));
    r.durations.set(i, T);
  }
  if (T === 0) return target;
  const u = (t - start) / T;
  if (u >= 1) return target;
  const from = chained(r, i - 1, t, depth + 1);
  const view = blendViews(from, target, ease(u), r.vp);
  // The grid-to-chase ease never pulls back.
  return r.pull && !(r.minEase?.(i) ?? 0) ? pulledBack(view, from, target, u, r.vp) : view;
}

/** Meters of track the screen holds at the pull's fill. */
function pullRoom(zoom: number, vp: Viewport): number {
  return (Math.min(vp.width, vp.height) * PULL_FILL) / zoom;
}

/**
 * On a change of subject further than the screen holds, zoom out mid-pan so both stay in
 * frame instead of showing empty track. The pull is a sine bump, zero at both ends.
 */
function pulledBack(view: View, from: View, to: View, u: number, vp: Viewport): View {
  const [fx, fy] = viewCenter(from, vp);
  const [tx, ty] = viewCenter(to, vp);
  const dx = Math.abs(tx - fx);
  const dy = Math.abs(ty - fy);
  const fit = Math.min(
    (vp.width * PULL_FILL) / Math.max(dx, 1e-3),
    (vp.height * PULL_FILL) / Math.max(dy, 1e-3),
  );
  // Not so far out that the cars are too small to draw or label.
  const floor = Math.max(PULL_MIN_PPM, view.zoom / PULL_MAX);
  if (fit >= view.zoom) return view;
  const depth = Math.max(fit, floor);
  const b = Math.sin(Math.PI * Math.min(1, Math.max(0, u)));
  const zoom = Math.exp(Math.log(view.zoom) + (Math.log(depth) - Math.log(view.zoom)) * b);
  return {
    ...view,
    cx: view.cx + ((fx + tx) / 2 - view.cx) * b,
    cy: view.cy + ((fy + ty) / 2 - view.cy) * b,
    zoom,
  };
}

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

export function viewportKey(vp: Viewport): string {
  const panels = (vp.panels ?? []).map((p) => `${p.x},${p.y},${p.w},${p.h}`).join(';');
  return `${vp.width}x${vp.height}@${vp.artPx ?? 2}/${vp.devPx ?? 2}${vp.reducedMotion ? 'r' : ''}|${panels}`;
}

function opensOnGrid(index: ReplayIndex): boolean {
  return index.isRace && index.cars.length > 1;
}

function finishedBy(index: ReplayIndex, car: number, t: number): boolean {
  return index.replay.events.some(
    (e) => e.type === 'finish' && e.car === car && e.t_s <= t + index.replay.dt_s,
  );
}

function regimes(index: ReplayIndex, kind: 'leader' | 'pack', vp: Viewport): Regimes {
  let byKey = regimeCache.get(index);
  if (!byKey) {
    byKey = new Map();
    regimeCache.set(index, byKey);
  }
  const key = `${kind}:${viewportKey(vp)}`;
  let r = byKey.get(key);
  if (!r) {
    if (kind === 'leader') {
      const tl = leaderTimeline(index);
      if (opensOnGrid(index)) {
        const launch = launchTime(index);
        const later = tl.starts
          .map((s, i) => ({ s, car: tl.cars[i]! }))
          .filter((x) => x.s > launch);
        const cars = [-1, leaderCameraCarAt(index, launch), ...later.map((x) => x.car)];
        r = {
          starts: [0, launch, ...later.map((x) => x.s)],
          steady: (i, t) => (i === 0 ? gridView(index, t, vp) : chaseView(index, cars[i]!, t, vp)),
          durations: new Map(),
          vp,
          pull: true,
          cutAfterFlag: (i) => i > 1 && finishedBy(index, cars[i - 1]!, r!.starts[i]!),
          minEase: (i) => (i === 1 ? GRID_EASE_S : 0),
        };
      } else {
        r = {
          starts: tl.starts,
          steady: (i, t) => chaseView(index, tl.cars[i] ?? 0, t, vp),
          durations: new Map(),
          vp,
          pull: true,
          cutAfterFlag: (i) => i > 0 && finishedBy(index, tl.cars[i - 1] ?? 0, tl.starts[i]!),
        };
      }
    } else {
      const pr = packRegimes(index);
      r = {
        starts: pr.starts,
        steady: (i, t) => packView(index, pr.members[i] ?? [], t, vp),
        durations: new Map(),
        vp,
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
  if (mode.kind === 'pair') return pairView(index, mode.car, t, vp);
  const r = regimes(index, mode.kind, vp);
  return chained(r, regimeAt(r.starts, t), t);
}

export function worldToScreen(view: View, vp: Viewport, x: number, y: number): [number, number] {
  const [ax, ay] = anchorOf(view, vp);
  return [(x - view.cx) * view.zoom + ax, (y - view.cy) * view.zoom + ay];
}
