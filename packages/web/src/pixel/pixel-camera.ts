/**
 * The broadcast camera on the pixel grid. The stage is drawn into a buffer
 * of art pixels, each `px` CSS pixels on screen (a whole number of device
 * pixels), so the camera's job here is to say which art pixel lands where:
 *
 * - Zoom is pixels per meter on a ladder of quarter-octave steps, so a zoom
 *   change redraws the venue at a new scale instead of stretching it. The
 *   chase cameras hold one zoom; the pack camera takes the widest zoom its
 *   pack needs over the 2.5 s either side of now (read from the replay, so it
 *   stays a pure function of time) and steps when that changes; the track
 *   camera fits the lap exactly.
 * - Panning is smooth: the buffer is drawn at whole art pixels and shifted on
 *   screen by the remainder, in whole device pixels.
 * - A followed car's true position lands on the pixel grid, so the car on
 *   camera holds still on screen while the world scrolls under it.
 */
import {
  cameraAt,
  leaderCameraCarAt,
  type CameraMode,
  type View,
  type Viewport,
} from '../race/camera';
import { poseAt, type ReplayIndex } from '../race/replay-index';

/** Device pixels per art pixel for a device pixel ratio: 2 CSS pixels, rounded to whole device pixels. */
export function devicePerArt(dpr: number): number {
  return Math.max(1, Math.round(2 * (dpr || 1)));
}

/** Zoom ladder: 2^(k/4) pixels per meter. */
export function ladderFloor(ppm: number): number {
  const k = Math.floor(Math.log2(Math.max(0.25, ppm)) * 4 + 1e-9);
  return 2 ** (k / 4);
}

/**
 * The chase cameras' zoom: about 46 m across the short side of a full
 * stage (a GT car about 36 pixels long), never under 22 m on a small one.
 */
export function chasePpm(artShort: number): number {
  const span = Math.min(46, Math.max(22, artShort / 8));
  return ladderFloor(Math.min(9.6, Math.max(3, artShort / span)));
}

export interface PixelView {
  /** Art pixels per meter. */
  ppm: number;
  /** World pixel at the buffer's top-left. */
  ox: number;
  oy: number;
  /** The buffer's on-screen shift left and up, in device pixels. */
  shiftX: number;
  shiftY: number;
  /** The camera as the overlays need it: world center and CSS pixels per meter. */
  view: View;
  /** The car the camera holds on the pixel grid, if any. */
  held: number | null;
}

const PACK_WINDOW_S = 2.5;
const PACK_STEP_S = 0.25;

const packCache = new WeakMap<ReplayIndex, Map<string, number>>();

/** The pack's ladder zoom at grid step k: the widest it needs over the window around it. */
function packLevel(index: ReplayIndex, k: number, vp: Viewport, artPx: number): number {
  let cache = packCache.get(index);
  if (!cache) packCache.set(index, (cache = new Map<string, number>()));
  const key = `${vp.width}x${vp.height}@${artPx}:${k}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let z = Infinity;
  const n = Math.round(PACK_WINDOW_S / PACK_STEP_S);
  for (let j = k - n; j <= k + n; j++) {
    const tk = Math.min(index.duration, Math.max(0, j * PACK_STEP_S));
    z = Math.min(z, cameraAt(index, { kind: 'pack' }, tk, vp).zoom);
  }
  const level = ladderFloor(z / artPx);
  if (cache.size > 20000) cache.clear();
  cache.set(key, level);
  return level;
}

/**
 * The pack camera's zoom: the window's widest, and never a step in for a
 * single quarter second, so the zoom does not pop in and straight back out.
 */
function packPpm(index: ReplayIndex, t: number, vp: Viewport, artPx: number): number {
  const k = Math.floor(t / PACK_STEP_S);
  return Math.min(
    packLevel(index, k - 1, vp, artPx),
    packLevel(index, k, vp, artPx),
    packLevel(index, k + 1, vp, artPx),
  );
}

/** The zoom (art pixels per meter) the mode frames at time t. */
export function modePpm(
  index: ReplayIndex,
  mode: CameraMode,
  t: number,
  vp: Viewport,
  artPx: number,
) {
  const short = Math.min(vp.width, vp.height) / artPx;
  if (mode.kind === 'track') return cameraAt(index, mode, t, vp).zoom / artPx;
  const chase = chasePpm(short);
  if (mode.kind === 'pack') return Math.min(chase, packPpm(index, t, vp, artPx));
  return chase;
}

/**
 * Place the buffer for a camera view (`raw`, in CSS pixels per meter) at
 * `ppm`. `vp` is the stage in CSS pixels, `artPx` the CSS size of one art
 * pixel and `devPx` its size in device pixels.
 */
export function placeView(
  index: ReplayIndex,
  raw: View,
  ppm: number,
  vp: Viewport,
  artPx: number,
  devPx: number,
  hold: number | null,
  t: number,
): PixelView {
  const halfW = vp.width / artPx / 2;
  const halfH = vp.height / artPx / 2;
  // The camera, on whole device pixels: what the overlays position against.
  const viewLeft = Math.round((raw.cx * ppm - halfW) * devPx) / devPx;
  const viewTop = Math.round((raw.cy * ppm - halfH) * devPx) / devPx;
  let left = viewLeft;
  let top = viewTop;
  if (hold !== null) {
    // Draw the held car's origin on a pixel center where it truly is: move the
    // buffer (not the camera) by the car's rounding, at most half a pixel.
    const p = poseAt(index, hold, t);
    const bx = p.x * ppm;
    const by = p.y * ppm;
    left += Math.round((Math.round(bx - 0.5) + 0.5 - bx) * devPx) / devPx;
    top += Math.round((Math.round(by - 0.5) + 0.5 - by) * devPx) / devPx;
  }
  const ox = Math.floor(left);
  const oy = Math.floor(top);
  return {
    ppm,
    ox,
    oy,
    shiftX: Math.round((left - ox) * devPx),
    shiftY: Math.round((top - oy) * devPx),
    view: { cx: (viewLeft + halfW) / ppm, cy: (viewTop + halfH) / ppm, zoom: ppm * artPx },
    held: hold,
  };
}

/** The car a chase camera follows at t, if the mode follows one. */
export function heldCar(index: ReplayIndex, mode: CameraMode, t: number): number | null {
  if (mode.kind === 'car') return mode.car;
  if (mode.kind === 'leader') return leaderCameraCarAt(index, t);
  return null;
}
