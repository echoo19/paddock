// The pixel scene is drawn on the CPU; PixiJS only shows it, scaled by whole device pixels.
// render(t) depends only on t, apart from a camera-switch ease that snap() cancels.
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
import {
  devicePerArt,
  heldCar,
  ladderFloor,
  modePpm,
  placeView,
  stageDpr,
} from '../pixel/pixel-camera';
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

/** Along the centerline from the start line, m. */
export interface TrackSection {
  fromM: number;
  toM: number;
}

export interface RendererOptions {
  mode?: CameraMode;
  background?: number;
  ghostCar?: number | null;
  section?: TrackSection | null;
}

/** Replay seconds a car that touched the followed car stays undimmed. */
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
    const dpr = stageDpr();
    // Sized in device pixels and shown at that size, so nothing is resampled.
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

  get blending(): boolean {
    return this.blendFrom !== null;
  }

  /** Cancel the wall-clock camera ease so the next frame depends only on t. */
  snap(): void {
    this.blendFrom = null;
  }

  setFocus(car: number | null): void {
    this.focusCar = car;
  }

  setGhost(car: number | null): void {
    this.scene.setGhost(car);
  }

  /** Rounded, so a sub-pixel layout change does not start a new framing. */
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

  get devicePixels(): number {
    return devicePerArt(this.dpr);
  }

  resize(): void {
    const rect = this.host.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = stageDpr();
    if (w === this.vp.width && h === this.vp.height && dpr === this.dpr) return;
    this.dpr = dpr;
    this.vp = this.viewportFor(w, h);
    const dw = Math.max(1, Math.round(w * dpr));
    const dh = Math.max(1, Math.round(h * dpr));
    this.app.renderer.resize(dw, dh);
    this.app.canvas.style.width = `${dw / dpr}px`;
    this.app.canvas.style.height = `${dh / dpr}px`;
    // One extra art pixel for the pan's sub-pixel shift.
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
    // A car touching the followed car stays at full strength, so both cars of the touch show.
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
