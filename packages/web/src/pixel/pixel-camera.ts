/**
 * The camera on the pixel grid. Zoom snaps to a ladder of quarter-octave steps so a change
 * redraws the venue instead of stretching it. The buffer is drawn at whole art pixels and shifted
 * by the remainder in whole device pixels, and a followed car is held still on the grid.
 */
import {
  cameraAt,
  chasePpm,
  ladderFloor,
  leaderCameraCarAt,
  viewportKey,
  type CameraMode,
  type View,
  type Viewport,
} from '../race/camera';

export { chasePpm, ladderFloor };
import { poseAt, type ReplayIndex } from '../race/replay-index';

/**
 * Backing store per CSS pixel, capped at 2: a higher ratio paints more pixels for no art pixel
 * gained. The canvas is scaled up with nearest-neighbour.
 */
export function stageDpr(): number {
  const d = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  return Math.min(2, d);
}

/** One art pixel is 2 CSS pixels, rounded to whole device pixels. */
export function devicePerArt(dpr: number): number {
  return Math.max(1, Math.round(2 * (dpr || 1)));
}

export interface PixelView {
  /** Art pixels per meter. */
  ppm: number;
  /** World pixel at the buffer's top-left. */
  ox: number;
  oy: number;
  /** Shift left and up, device pixels. */
  shiftX: number;
  shiftY: number;
  /** For the overlays, in CSS pixels per meter. */
  view: View;
  held: number | null;
}

const PACK_WINDOW_S = 1;
const PACK_STEP_S = 0.25;

const packCache = new WeakMap<ReplayIndex, Map<string, number>>();

/** The widest ladder zoom the pack needs over the window around step k. */
function packLevel(index: ReplayIndex, k: number, vp: Viewport, artPx: number): number {
  let cache = packCache.get(index);
  if (!cache) packCache.set(index, (cache = new Map<string, number>()));
  const key = `${viewportKey(vp)}@${artPx}:${k}`;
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

/** The pack zoom steps at most this often, replay seconds. */
const PACK_BLOCK_S = 1.25;

function blockLevel(index: ReplayIndex, b: number, vp: Viewport, artPx: number): number {
  const per = Math.round(PACK_BLOCK_S / PACK_STEP_S);
  let z = Infinity;
  for (let k = b * per - 1; k <= (b + 1) * per; k++)
    z = Math.min(z, packLevel(index, k, vp, artPx));
  return z;
}

/**
 * A block that would step in and straight back out holds its neighbours' zoom, so the zoom does
 * not pump. A step out is always taken, since the pack needs it to fit.
 */
function packPpm(index: ReplayIndex, t: number, vp: Viewport, artPx: number): number {
  const b = Math.floor(t / PACK_BLOCK_S + 1e-9);
  const here = blockLevel(index, b, vp, artPx);
  const before = blockLevel(index, b - 1, vp, artPx);
  const after = blockLevel(index, b + 1, vp, artPx);
  return here > before && here > after ? Math.max(before, after) : here;
}

/** Art pixels per meter. */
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
  if (mode.kind === 'leader')
    return Math.min(chase, ladderFloor(cameraAt(index, mode, t, vp).zoom / artPx));
  if (mode.kind === 'pair')
    return Math.min(chase, ladderFloor(cameraAt(index, mode, t, vp).zoom / artPx));
  return chase;
}

/** `raw` and `vp` are in CSS pixels; `artPx` and `devPx` are one art pixel in CSS and device pixels. */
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
  const ax = (raw.ax ?? vp.width / 2) / artPx;
  const ay = (raw.ay ?? vp.height / 2) / artPx;
  // Whole device pixels: the overlays position against this.
  const viewLeft = Math.round((raw.cx * ppm - ax) * devPx) / devPx;
  const viewTop = Math.round((raw.cy * ppm - ay) * devPx) / devPx;
  let left = viewLeft;
  let top = viewTop;
  if (hold !== null) {
    // Move the buffer, not the camera, by the held car's rounding (at most half a pixel).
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

/** Pure in t, so the car labels lay out against exactly the picture they are drawn over. */
export function renderedView(
  index: ReplayIndex,
  mode: CameraMode,
  t: number,
  vp: Viewport,
): PixelView {
  const artPx = vp.artPx ?? 2;
  const devPx = vp.devPx ?? 2;
  return placeView(
    index,
    cameraAt(index, mode, t, vp),
    modePpm(index, mode, t, vp, artPx),
    vp,
    artPx,
    devPx,
    heldCar(index, mode, t),
    t,
  );
}

export function heldCar(index: ReplayIndex, mode: CameraMode, t: number): number | null {
  if (mode.kind === 'car') return mode.car;
  if (mode.kind === 'leader') return leaderCameraCarAt(index, t);
  return null;
}
