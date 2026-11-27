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
  | { kind: 'leader' }
  | { kind: 'car'; car: number }
  | { kind: 'pack' }
  | { kind: 'track' }
  /** Two cars (a ghost pair): both while they fit, else `car` with the other running out of frame. */
  | { kind: 'pair'; car: number };

export interface View {
  /** World point at the anchor (the viewport center unless `ax`, `ay` say otherwise), meters. */
  cx: number;
  cy: number;
  /** Pixels per meter. */
  zoom: number;
  /**
   * Where on screen (CSS px) the world point (cx, cy) sits, when not at the
   * viewport center: the pack and grid framings put the pack in the middle of
   * the clear stage, which is not the middle of the viewport.
   */
  ax?: number;
  ay?: number;
}

/** A box on the stage, CSS px from its top-left. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Viewport {
  width: number;
  height: number;
  /**
   * The broadcast panels laid over the stage that stay put (timing tower,
   * minimap, playback bar, Results), in the stage's own CSS pixels. The pack
   * and grid framings keep every car and its label in the clear area they
   * leave (`clearRect`).
   */
  panels?: readonly Rect[];
  /** CSS pixels per art pixel; the chase zoom is then exactly the ladder zoom drawn. Default 2. */
  artPx?: number;
  /** Device pixels per art pixel. Default 2. */
  devPx?: number;
  /** Reduced motion: the camera cuts between subjects instead of panning. */
  reducedMotion?: boolean;
}

const LOOK_AHEAD_S = 0.3;
/** Transition speed: meters of world per replay second, about one screen of track. */
export const PAN_SPEED_M_S = 60;
/** Shortest and longest transition, replay seconds. */
export const TRANSITION_MIN_S = 0.8;
export const TRANSITION_MAX_S = 8;
/** How much of the screen two far subjects take when the camera pulls back between them. */
const PULL_FILL = 0.7;
/** The pull goes back at most this many times out, and never under this many px per meter. */
const PULL_MAX = 2;
const PULL_MIN_PPM = 3;
/** Further than this many screens of track, even pulled back nothing would stay in frame: a cut. */
const CUT_ROOMS = 4;
/** A lead shorter than this that reverts to the previous leader is ignored. */
const MIN_LEAD_S = 0.25;
/**
 * On a stage this wide the tower and the minimap stand down its two sides and
 * the framings keep the column between them clear; on a narrower stage they
 * cover too much of it, and only the bottom controls are kept clear.
 */
const PANEL_STAGE_MIN_W = 960;
/** Space kept between the clear area and the panels around it, CSS px. */
const CLEAR_INSET_PX = 12;
/** Half a GT car's length, and a little: how far a car reaches from its position, m. */
const CAR_REACH_M = 2.7;
/**
 * Room a framing keeps round the cars for their labels, CSS px: a label sits
 * above its car (18 px tall, 6 px off the body) and is 48 px wide, centered.
 */
const LABEL_ABOVE_PX = 28;
const LABEL_BELOW_PX = 6;
const LABEL_SIDE_PX = 26;
/** The grid framing holds until the first car has moved this far off its slot, m. */
const LAUNCH_M = 2.5;
/** The ease from the grid framing into the chase takes at least this long, replay seconds. */
const GRID_EASE_S = 1.6;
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

/** Zoom ladder: the largest 2^(k/4) pixels per meter not above `ppm`. */
export function ladderFloor(ppm: number): number {
  const k = Math.floor(Math.log2(Math.max(0.25, ppm)) * 4 + 1e-9);
  return 2 ** (k / 4);
}

/**
 * The chase cameras' zoom in art pixels per meter: about 46 m across the
 * short side of a full stage (a GT car about 36 pixels long), never under
 * 22 m on a small one, on the ladder.
 */
export function chasePpm(artShort: number): number {
  const span = Math.min(46, Math.max(22, artShort / 8));
  return ladderFloor(Math.min(9.6, Math.max(3, artShort / span)));
}

const artPxOf = (vp: Viewport) => vp.artPx ?? 2;

/** The chase zoom in CSS pixels per meter: exactly the ladder zoom the stage draws. */
function followZoom(vp: Viewport): number {
  const a = artPxOf(vp);
  return chasePpm(Math.min(vp.width, vp.height) / a) * a;
}

/**
 * The part of the stage no broadcast panel covers, inset a little: between
 * the tower and the minimap on a full stage, above the playback bar and the
 * Results button. The pack and grid framings keep cars and labels inside it.
 */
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

/** Where a view puts the world on screen: the anchor, the viewport center by default. */
function anchorOf(view: View, vp: Viewport): [number, number] {
  return [view.ax ?? vp.width / 2, view.ay ?? vp.height / 2];
}

/** The world point a view shows at the viewport center. */
export function viewCenter(view: View, vp: Viewport): [number, number] {
  const [ax, ay] = anchorOf(view, vp);
  return [view.cx - (ax - vp.width / 2) / view.zoom, view.cy - (ay - vp.height / 2) / view.zoom];
}

/** Follow one car at time t, with a short look-ahead along its motion, at the chase zoom. */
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

/** The largest zoom that fits the cars, their bodies and their labels into the clear area. */
function fitZoom(b: Bounds, rect: Rect): number {
  return Math.min(
    (rect.w - LABEL_SIDE_PX * 2) / (b.maxX - b.minX + CAR_REACH_M * 2),
    (rect.h - LABEL_ABOVE_PX - LABEL_BELOW_PX) / (b.maxY - b.minY + CAR_REACH_M * 2),
  );
}

/**
 * Frame the cars in the clear area at `zoom`: the middle of the box round
 * them and their labels lands on the middle of the area, at any zoom the
 * stage draws, because the anchor is in screen pixels.
 */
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
  // The pack is framed in the clear area between the panels, so no car runs
  // under the tower, the minimap or the playback bar, even when the field
  // has spread round the whole track.
  const rect = clearRect(vp);
  const b = carBounds(index, members, t);
  const fit = trackFitView(index, { width: rect.w, height: rect.h }).zoom;
  const zoom = Math.min(followZoom(vp), Math.max(fit, fitZoom(b, rect)));
  return framed(b, rect, zoom);
}

/**
 * The pair framing zooms out to keep both cars down to this share of the
 * chase zoom; past it the camera stays with its own car and lets the other go.
 */
export const PAIR_MIN_ZOOM_SHARE = 0.32;
/** Over this much further spread (as a share of the fit zoom) the frame slides from the pair's middle onto the car. */
const PAIR_HANDOFF = 0.35;

/**
 * Two cars of a ghost pair: both in the clear area, centred between them, at
 * the chase zoom while they are close and zoomed out as they part. Once even
 * the widest zoom cannot hold both, the frame slides onto `car` and the other
 * leaves it. A pure function of t: the zoom and the centre move continuously
 * with the gap, so a still frame equals a playing one.
 */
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
  // Too far apart: slide from the pair's middle to the car as the spread grows.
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

/** When the grid framing gives way to the chase: the first car this far off its slot. */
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

/**
 * The opening grid: every car framed in the clear area at one zoom, held
 * from the start until launch, so no starter sits under the tower.
 */
function gridView(index: ReplayIndex, t: number, vp: Viewport): View {
  const rect = clearRect(vp);
  const all = index.cars.map(() => true);
  const z = Math.min(followZoom(vp), fitZoom(carBounds(index, all, 0), rect));
  return framed(carBounds(index, all, t), rect, z);
}

/**
 * Blend two views; zoom blends in log space. With the viewport given, views
 * that put the world somewhere other than the center blend their anchors in
 * screen pixels too.
 */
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

/** The view with its anchor written out, the viewport center when it had none. */
export function anchored(view: View, vp: Viewport): View {
  const [ax, ay] = anchorOf(view, vp);
  return { ...view, ax, ay };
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
  vp: Viewport;
  /** A far change of subject pulls back to keep both in frame (the leader camera). */
  pull?: boolean;
  /** Regime i starts because its predecessor's car has taken the flag (a cut when far). */
  cutAfterFlag?: (i: number) => boolean;
  /** The shortest ease into regime i, replay seconds. */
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

/** Transition length for regime i: its distance at the start over the pan speed, clamped. */
export function transitionSeconds(distanceM: number): number {
  return Math.min(TRANSITION_MAX_S, Math.max(TRANSITION_MIN_S, distanceM / PAN_SPEED_M_S));
}

function chained(r: Regimes, i: number, t: number, depth = 0): View {
  const target = r.steady(i, t);
  if (i === 0 || depth >= MAX_CHAIN) return target;
  // Reduced motion: a change of subject is a cut.
  if (r.vp.reducedMotion) return target;
  const start = r.starts[i] ?? 0;
  let T = r.durations.get(i);
  if (T === undefined) {
    const from = chained(r, i - 1, start, depth + 1);
    const to = r.steady(i, start);
    const [fx, fy] = viewCenter(from, r.vp);
    const [tx, ty] = viewCenter(to, r.vp);
    const d = Math.hypot(tx - fx, ty - fy);
    // After the flag, a car still racing further away than the pull can frame is a cut,
    // as a broadcast cuts to the next car coming to the line; anything nearer pulls back.
    const far = r.pull && d / pullRoom(to.zoom, r.vp) > CUT_ROOMS;
    T = far && r.cutAfterFlag?.(i) ? 0 : Math.max(r.minEase?.(i) ?? 0, transitionSeconds(d));
    r.durations.set(i, T);
  }
  if (T === 0) return target;
  const u = (t - start) / T;
  if (u >= 1) return target;
  const from = chained(r, i - 1, t, depth + 1);
  const view = blendViews(from, target, ease(u), r.vp);
  // The grid giving way to the chase is its own ease; a change of subject may pull back.
  return r.pull && !(r.minEase?.(i) ?? 0) ? pulledBack(view, from, target, u, r.vp) : view;
}

/** The track the screen holds at a zoom, at the pull's fill, meters. */
function pullRoom(zoom: number, vp: Viewport): number {
  return (Math.min(vp.width, vp.height) * PULL_FILL) / zoom;
}

/**
 * A change of subject further than the screen can hold: while the view
 * travels from one subject to the other it pulls back, so both ends stay in
 * the frame, then closes in again. Without it a long pan shows seconds of
 * empty track while cars race (after the flag, the next car still racing is
 * often half a lap away). The pull is a smooth bump over the transition (none
 * at either end), so the zoom changes as gradually as the pan.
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
  // Never so far back that the cars are too small to draw or name.
  const floor = Math.max(PULL_MIN_PPM, view.zoom / PULL_MAX);
  if (fit >= view.zoom) return view;
  const depth = Math.max(fit, floor);
  const b = Math.sin(Math.PI * Math.min(1, Math.max(0, u)));
  // Both ends framed about the middle of the two subjects at the depth of the pull.
  const zoom = Math.exp(Math.log(view.zoom) + (Math.log(depth) - Math.log(view.zoom)) * b);
  return {
    ...view,
    cx: view.cx + ((fx + tx) / 2 - view.cx) * b,
    cy: view.cy + ((fy + ty) / 2 - view.cy) * b,
    zoom,
  };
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

/** A key for everything about a viewport the camera depends on. */
export function viewportKey(vp: Viewport): string {
  const panels = (vp.panels ?? []).map((p) => `${p.x},${p.y},${p.w},${p.h}`).join(';');
  return `${vp.width}x${vp.height}@${vp.artPx ?? 2}/${vp.devPx ?? 2}${vp.reducedMotion ? 'r' : ''}|${panels}`;
}

/** Whether the leader camera opens on the grid: a race with more than one car. */
function opensOnGrid(index: ReplayIndex): boolean {
  return index.isRace && index.cars.length > 1;
}

/** Whether a car has taken the flag by time t (with a frame's slack). */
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
        // The grid first, until launch; then the leader timeline from there.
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
