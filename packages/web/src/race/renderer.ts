/**
 * The race renderer. render(t) draws the complete frame for replay time t:
 * the pixel stage (src/pixel/scene.ts) draws the venue, tire marks, trails,
 * smoke, the cars and sparks into a buffer of art pixels, and PixiJS shows
 * that buffer on the GPU, scaled by a whole number of device pixels with no
 * smoothing and shifted by whole device pixels for a smooth pan (DESIGN.md,
 * "Pixel grid"). It keeps no playback state beyond caches, so the same t
 * always gives the same picture (apart from a short wall-clock ease when the
 * user switches camera modes, which snap() cancels).
 */
import { Application, BufferImageSource, Sprite, Texture } from 'pixi.js';
import { PALETTE } from '../lib/palette';
import {
  blendViews,
  cameraAt,
  type CameraMode,
  type Rect,
  type View,
  type Viewport,
} from './camera';
import type { ReplayIndex } from './replay-index';
import { devicePerArt, heldCar, ladderFloor, modePpm, placeView } from '../pixel/pixel-camera';
import type { PixelScene } from '../pixel/scene';
import { sceneFor } from './first-frame';
import type { Frame } from '../pixel/car-sprite';

const MODE_EASE_MS = 750;

function easeOutQuint(u: number): number {
  return 1 - (1 - u) ** 5;
}

export interface FrameSnapshot {
  t: number;
  view: View;
  viewport: Viewport;
}

/** A claim's scoped section, along the centerline from the start line, m. */
export interface TrackSection {
  fromM: number;
  toM: number;
}

export interface RendererOptions {
  mode?: CameraMode;
  background?: number;
  /** The car drawn as a ghost (the ghost overlay), or none. */
  ghostCar?: number | null;
  /** A section of track to mark (the ghost overlay's scoped sector or corner). */
  section?: TrackSection | null;
}

/** How long a car that touched the followed car stays undimmed after the touch, replay seconds. */
const PARTNER_HOLD_S = 1.5;

export class RaceRenderer {
  readonly app: Application;
  readonly scene: PixelScene;
  private sprite: Sprite;
  private source: BufferImageSource | null = null;
  private rgba = new Uint32Array(0);
  private frame: Frame = { w: 0, h: 0, px: new Uint8Array(0) };
  private mode: CameraMode;
  private blendFrom: View | null = null;
  private blendStart = 0;
  private lastView: View | null = null;
  private focusCar: number | null = null;
  private vp: Viewport = { width: 1, height: 1 };
  private panels: Rect[] = [];
  private dpr = 1;
  private destroyed = false;

  private constructor(
    private host: HTMLElement,
    readonly index: ReplayIndex,
    app: Application,
    opts: RendererOptions,
  ) {
    this.app = app;
    this.mode = opts.mode ?? { kind: 'leader' };
    this.scene = sceneFor(index, opts.ghostCar ?? null, opts.section ?? null);
    this.sprite = new Sprite(Texture.EMPTY);
    app.stage.addChild(this.sprite);
  }

  static async create(
    host: HTMLElement,
    index: ReplayIndex,
    opts: RendererOptions = {},
  ): Promise<RaceRenderer> {
    const app = new Application();
    const rect = host.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    // The canvas is sized in device pixels and shown at exactly that size, so
    // one art pixel is a whole number of device pixels with nothing resampled.
    await app.init({
      width: Math.max(1, Math.round(rect.width * dpr)),
      height: Math.max(1, Math.round(rect.height * dpr)),
      background: opts.background ?? PALETTE.ground,
      antialias: false,
      resolution: 1,
      autoDensity: false,
      autoStart: false,
      sharedTicker: false,
      preference: 'webgl',
      preserveDrawingBuffer: true,
    });
    const r = new RaceRenderer(host, index, app, opts);
    host.appendChild(app.canvas);
    app.canvas.setAttribute('data-testid', 'race-canvas');
    app.canvas.setAttribute('aria-label', 'Race view');
    app.canvas.setAttribute('role', 'img');
    r.resize();
    return r;
  }

  get viewport(): Viewport {
    return this.vp;
  }

  get view(): View | null {
    return this.lastView;
  }

  get cameraMode(): CameraMode {
    return this.mode;
  }

  setMode(mode: CameraMode, animate = true): void {
    const reduceMotion =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (animate && !reduceMotion && this.lastView) {
      this.blendFrom = { ...this.lastView };
      this.blendStart = performance.now();
    } else {
      this.blendFrom = null;
    }
    this.mode = mode;
  }

  /** True while a camera mode switch is still easing. */
  get blending(): boolean {
    return this.blendFrom !== null;
  }

  /** Cancel any wall-clock camera ease so the next frame depends only on t. */
  snap(): void {
    this.blendFrom = null;
  }

  setFocus(car: number | null): void {
    this.focusCar = car;
  }

  /** Which car is the ghost. Its marks leave the track and the other's are laid. */
  setGhost(car: number | null): void {
    this.scene.setGhost(car);
  }

  /**
   * The broadcast panels that stay put over the stage, in its CSS pixels: the
   * pack and grid framings keep the cars clear of them. Whole pixels, so a
   * sub-pixel layout change does not start a new framing.
   */
  setPanels(panels: Rect[]): void {
    const next = panels.map((p) => ({
      x: Math.round(p.x),
      y: Math.round(p.y),
      w: Math.round(p.w),
      h: Math.round(p.h),
    }));
    const same =
      next.length === this.panels.length &&
      next.every((p, i) => {
        const q = this.panels[i]!;
        return p.x === q.x && p.y === q.y && p.w === q.w && p.h === q.h;
      });
    if (same) return;
    this.panels = next;
    this.vp = this.viewportFor(this.vp.width, this.vp.height);
  }

  private viewportFor(width: number, height: number): Viewport {
    const P = devicePerArt(this.dpr);
    return {
      width,
      height,
      panels: this.panels,
      artPx: P / this.dpr,
      devPx: P,
      reducedMotion:
        typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
    };
  }

  /** Device pixels per art pixel. */
  get devicePixels(): number {
    return devicePerArt(this.dpr);
  }

  resize(): void {
    const rect = this.host.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = window.devicePixelRatio || 1;
    if (w === this.vp.width && h === this.vp.height && dpr === this.dpr) return;
    this.dpr = dpr;
    this.vp = this.viewportFor(w, h);
    const dw = Math.max(1, Math.round(w * dpr));
    const dh = Math.max(1, Math.round(h * dpr));
    this.app.renderer.resize(dw, dh);
    this.app.canvas.style.width = `${dw / dpr}px`;
    this.app.canvas.style.height = `${dh / dpr}px`;
    // The buffer covers the stage plus one art pixel for the pan's shift.
    const P = devicePerArt(dpr);
    const fw = Math.ceil(dw / P) + 1;
    const fh = Math.ceil(dh / P) + 1;
    this.frame = { w: fw, h: fh, px: new Uint8Array(fw * fh) };
    this.rgba = new Uint32Array(fw * fh);
    this.source?.destroy();
    this.source = new BufferImageSource({
      resource: new Uint8Array(this.rgba.buffer),
      width: fw,
      height: fh,
      scaleMode: 'nearest',
      antialias: false,
      autoGenerateMipmaps: false,
    });
    this.sprite.texture = new Texture({ source: this.source });
    this.sprite.scale.set(P);
  }

  /** Draw the full frame for replay time t. */
  render(t: number): FrameSnapshot {
    if (this.destroyed)
      return { t, view: this.lastView ?? { cx: 0, cy: 0, zoom: 1 }, viewport: this.vp };
    this.resize();
    const P = devicePerArt(this.dpr);
    const artPx = P / this.dpr;
    const target = cameraAt(this.index, this.mode, t, this.vp);
    let raw = target;
    let ppm = modePpm(this.index, this.mode, t, this.vp, artPx);
    if (this.blendFrom) {
      const u = (performance.now() - this.blendStart) / MODE_EASE_MS;
      if (u >= 1) this.blendFrom = null;
      else {
        // The pan eases; the zoom steps along the ladder on the way.
        raw = blendViews(
          this.blendFrom,
          { ...target, zoom: ppm * artPx },
          easeOutQuint(u),
          this.vp,
        );
        ppm = ladderFloor(raw.zoom / artPx);
      }
    }
    const hold = this.blendFrom ? null : heldCar(this.index, this.mode, t);
    const pv = placeView(this.index, raw, ppm, this.vp, artPx, P, hold, t);
    this.lastView = pv.view;
    // A car in contact with the followed car stays at full strength through
    // the moment, so the viewer sees both cars of the touch.
    const partners = new Set<number>();
    if (this.focusCar !== null) {
      for (const e of this.index.replay.events) {
        if (e.t_s > t) break;
        if (e.type !== 'contact' || t - e.t_s > PARTNER_HOLD_S || e.other_car === undefined)
          continue;
        if (e.car === this.focusCar) partners.add(e.other_car);
        else if (e.other_car === this.focusCar) partners.add(e.car);
      }
    }
    this.scene.render(t, pv, this.frame, this.focusCar, partners);
    this.scene.toRgba(this.frame, this.rgba);
    this.source?.update();
    this.sprite.position.set(-pv.shiftX, -pv.shiftY);
    this.app.render();
    return { t, view: pv.view, viewport: this.vp };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.app.destroy({ removeView: true }, { children: true, texture: true });
  }
}
