/**
 * Broadcast camera. The view at time t is a pure function of t, the mode, and
 * the viewport, so seeking to the same time always frames the same shot.
 * Smoothness comes from looking back over a short window of replay time:
 * when the leader changes, the camera eases from the old leader to the new one
 * over that window instead of cutting. Positions are always taken at the
 * current time, so the camera never lags behind the car it follows.
 */
import { isRetired, poseAt, type ReplayIndex } from './replay-index';
import { leaderAt } from './tower';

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

export const CAMERA_WINDOW_S = 1.4;
const SAMPLES = 10;
/** Meters of track visible across the short side of the screen when following a car. */
const FOLLOW_SPAN_M = 56;
const LOOK_AHEAD_S = 0.3;

function sampleTimes(t: number): { t: number; w: number }[] {
  const out: { t: number; w: number }[] = [];
  let total = 0;
  for (let k = 0; k < SAMPLES; k++) {
    const ts = Math.max(0, t - (CAMERA_WINDOW_S * k) / (SAMPLES - 1));
    // Later samples weigh more, so a switch eases in quickly then settles.
    const w = 1 - k / SAMPLES;
    out.push({ t: ts, w });
    total += w;
  }
  return out.map((s) => ({ t: s.t, w: s.w / total }));
}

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

/** Center on one car at time t, with a short look-ahead along its motion. */
function followCar(
  index: ReplayIndex,
  car: number,
  t: number,
): { x: number; y: number; speed: number } {
  const p = poseAt(index, car, t);
  const ahead = poseAt(index, car, Math.min(index.duration, t + LOOK_AHEAD_S));
  return { x: p.x + (ahead.x - p.x) * 0.6, y: p.y + (ahead.y - p.y) * 0.6, speed: p.speed };
}

function chaseView(
  index: ReplayIndex,
  cars: { car: number; w: number }[],
  t: number,
  vp: Viewport,
): View {
  let cx = 0;
  let cy = 0;
  let speed = 0;
  for (const { car, w } of cars) {
    const f = followCar(index, car, t);
    cx += f.x * w;
    cy += f.y * w;
    speed += f.speed * w;
  }
  // Pull back a little at speed, like a broadcast chase camera.
  const zoom = followZoom(vp) / (1 + Math.max(0, speed - 25) / 200);
  return { cx, cy, zoom };
}

function packBox(index: ReplayIndex, t: number): { cx: number; cy: number; w: number; h: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  index.cars.forEach((_, car) => {
    if (isRetired(index, car, t) && index.cars.length > 1) return;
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
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, w: maxX - minX, h: maxY - minY };
}

export function cameraAt(index: ReplayIndex, mode: CameraMode, t: number, vp: Viewport): View {
  if (mode.kind === 'track') return trackFitView(index, vp);
  if (mode.kind === 'car') return chaseView(index, [{ car: mode.car, w: 1 }], t, vp);
  const samples = sampleTimes(t);
  if (mode.kind === 'leader') {
    const weights = new Map<number, number>();
    for (const s of samples) {
      const lead = leaderAt(index, s.t);
      weights.set(lead, (weights.get(lead) ?? 0) + s.w);
    }
    return chaseView(
      index,
      [...weights].map(([car, w]) => ({ car, w })),
      t,
      vp,
    );
  }
  // Pack: center on the current spread of cars; zoom from the spread over the
  // window, averaged in log space so it breathes rather than jumps.
  const now = packBox(index, t);
  const margin = 46;
  const maxZoom = followZoom(vp);
  const minZoom = trackFitView(index, vp).zoom;
  let logZoom = 0;
  for (const s of samples) {
    const b = s.t === t ? now : packBox(index, s.t);
    const z = Math.min(vp.width / (b.w + margin * 2), vp.height / (b.h + margin * 2));
    logZoom += Math.log(Math.min(maxZoom, Math.max(minZoom, z))) * s.w;
  }
  return { cx: now.cx, cy: now.cy, zoom: Math.exp(logZoom) };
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

export function worldToScreen(view: View, vp: Viewport, x: number, y: number): [number, number] {
  return [(x - view.cx) * view.zoom + vp.width / 2, (y - view.cy) * view.zoom + vp.height / 2];
}
