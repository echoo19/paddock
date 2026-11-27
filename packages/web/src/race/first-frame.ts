/**
 * A race's first frame, without waiting for the GPU (DESIGN.md section 14).
 *
 * The pixel scene is drawn on the CPU; the WebGL renderer only shows it. A
 * replay's scene is kept with the replay, and the race load draws the opening
 * frame into it on the reader's way in (`warmRace`), so its tiles are ready.
 * When the stage mounts, `paintFirst` puts that frame on a plain 2D canvas in
 * the same commit, scaled exactly as the renderer will scale it, and the
 * renderer replaces it on its own first frame. So the old screen holds until
 * the race is in, and then the race's first painted frame is a drawn one.
 *
 * Nothing here imports the renderer's GPU code.
 */
import { cameraAt, type CameraMode, type Rect, type Viewport } from './camera';
import type { ReplayIndex } from './replay-index';
import { devicePerArt, heldCar, modePpm, placeView } from '../pixel/pixel-camera';
import { PixelScene } from '../pixel/scene';

/*
 * A replay's pixel scene, kept with the replay. Its tiles take most of the
 * first frame to rasterize; a reader who leaves a race and comes back to the
 * same replay (the screens keep a recorded replay's objects) gets its tiles
 * from here instead of drawing them again. The scene keeps no playback state.
 */
const SCENES = new WeakMap<object, Map<string, PixelScene>>();

function keyOf(
  index: ReplayIndex,
  ghostCar: number | null,
  section: { fromM: number; toM: number } | null,
): string {
  return `${index.isRace ? 'race' : 'run'}|${ghostCar ?? ''}|${section ? `${section.fromM}-${section.toM}` : ''}`;
}

export function sceneFor(
  index: ReplayIndex,
  ghostCar: number | null,
  section: { fromM: number; toM: number } | null,
): PixelScene {
  const key = keyOf(index, ghostCar, section);
  let byKey = SCENES.get(index.replay);
  if (!byKey) {
    byKey = new Map();
    SCENES.set(index.replay, byKey);
  }
  let scene = byKey.get(key);
  if (!scene) {
    scene = new PixelScene(index, { ghostCar, section });
    byKey.set(key, scene);
  }
  return scene;
}

/** True when this replay's scene has been drawn before (warmed by its load, or seen). */
export function sceneKept(index: ReplayIndex): boolean {
  return SCENES.get(index.replay)?.has(keyOf(index, null, null)) ?? false;
}

function viewportOf(width: number, height: number, panels: Rect[]): Viewport {
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const P = devicePerArt(dpr);
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    panels,
    artPx: P / dpr,
    devPx: P,
    reducedMotion:
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
  };
}

/** One frame of the scene at time t, as the renderer would place it. */
function frameAt(index: ReplayIndex, mode: CameraMode, t: number, vp: Viewport) {
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const P = devicePerArt(dpr);
  const artPx = P / dpr;
  const scene = sceneFor(index, null, null);
  const ppm = modePpm(index, mode, t, vp, artPx);
  const pv = placeView(
    index,
    cameraAt(index, mode, t, vp),
    ppm,
    vp,
    artPx,
    P,
    heldCar(index, mode, t),
    t,
  );
  const dw = Math.max(1, Math.round(vp.width * dpr));
  const dh = Math.max(1, Math.round(vp.height * dpr));
  const fw = Math.ceil(dw / P) + 1;
  const fh = Math.ceil(dh / P) + 1;
  const frame = { w: fw, h: fh, px: new Uint8Array(fw * fh) };
  scene.render(t, pv, frame, null, new Set());
  return { scene, frame, pv, P, dpr, dw, dh };
}

/** The race's default camera: the leader, or the one car of a run. */
export function openingMode(index: ReplayIndex): CameraMode {
  return index.cars.length > 1 ? { kind: 'leader' } : { kind: 'car', car: 0 };
}

/**
 * Draw a race's opening frame into its kept scene ahead of the stage, at the
 * size the stage is likely to have, so the stage finds its tiles rasterized.
 */
export function warmRace(index: ReplayIndex, width: number, height: number): void {
  frameAt(index, openingMode(index), 0, viewportOf(width, height, []));
}

/**
 * Paint the frame for time t on a 2D canvas inside `host`, scaled as the
 * renderer scales it. Returns the canvas, for the renderer to replace.
 */
export function paintFirst(
  host: HTMLElement,
  index: ReplayIndex,
  mode: CameraMode,
  t: number,
  panels: Rect[],
): HTMLCanvasElement | null {
  const rect = host.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  const vp = viewportOf(rect.width, rect.height, panels);
  const { scene, frame, pv, P, dpr, dw, dh } = frameAt(index, mode, t, vp);
  const rgba = new Uint32Array(frame.w * frame.h);
  scene.toRgba(frame, rgba);
  const art = document.createElement('canvas');
  art.width = frame.w;
  art.height = frame.h;
  const actx = art.getContext('2d');
  if (!actx) return null;
  actx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer), frame.w, frame.h), 0, 0);
  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  canvas.style.width = `${dw / dpr}px`;
  canvas.style.height = `${dh / dpr}px`;
  canvas.className = 'stage__first';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.testid = 'race-first-frame';
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(art, -pv.shiftX, -pv.shiftY, frame.w * P, frame.h * P);
  host.appendChild(canvas);
  return canvas;
}
