/**
 * PixiJS race renderer. render(t) draws the complete frame for replay time t:
 * the track, tire marks laid down so far, motion trails, smoke and sparks, and
 * the cars, framed by the broadcast camera. It keeps no playback state of its
 * own beyond caches, so the same t always gives the same picture (apart from a
 * short wall-clock ease when the user switches camera modes, which snap()
 * cancels).
 */
import {
  Application,
  Container,
  Graphics,
  Mesh,
  MeshGeometry,
  RenderTexture,
  Sprite,
  Text,
  Texture,
  TilingSprite,
} from 'pixi.js';
import type { TrackGeometry } from '@paddock/shared';
import { glowColor, hexToNumber, liveryRim, PALETTE } from '../lib/palette';
import { buildCarArt, type CarShape } from './car-art';
import { blendViews, cameraAt, type CameraMode, type View, type Viewport } from './camera';
import { ParticleBuffer, ParticleKind, particlesAt } from './effects';
import { frameAt, poseAt, type ReplayIndex } from './replay-index';
import { buildMarkData, QuadBuffer, writeMarkQuads, type MarkData } from './tire-marks';

const MODE_EASE_MS = 750;

/**
 * A car's halo alpha at rest; speed adds up to CAR_HALO_SPEED. A livery too
 * dark for the asphalt has no bright body to carry it past the glowing edge,
 * so its halo (in its lifted tint) starts brighter.
 */
const CAR_HALO = 0.22;
const CAR_HALO_DARK = 0.5;
/** How much larger a dark livery's halo is than the body-hugging one. */
const CAR_HALO_DARK_SCALE = 1.25;
/**
 * A dark livery's rimmed body also glows along its outline, in the same lifted
 * tint, drawn added under the body: widths in meters across the outline.
 */
const DARK_OUTLINE: readonly { width: number; alpha: number }[] = [
  { width: 1.2, alpha: 0.18 },
  { width: 0.7, alpha: 0.24 },
  { width: 0.35, alpha: 0.4 },
];
const CAR_HALO_SPEED = 0.14;

function easeOutQuint(u: number): number {
  return 1 - (1 - u) ** 5;
}

let softwareRenderer: boolean | undefined;

/** True when WebGL runs on a CPU rasterizer such as SwiftShader or llvmpipe. */
export function isSoftwareRenderer(): boolean {
  if (softwareRenderer !== undefined) return softwareRenderer;
  softwareRenderer = false;
  try {
    const gl =
      document.createElement('canvas').getContext('webgl2') ??
      document.createElement('canvas').getContext('webgl');
    if (gl) {
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      softwareRenderer = /swiftshader|llvmpipe|softpipe|software/i.test(name);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    softwareRenderer = false;
  }
  return softwareRenderer;
}

/** A soft round glow, drawn once and tinted per car. */
function makeGlowTexture(): Texture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,255,255,0.7)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.22)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  return Texture.from(canvas);
}

function makeDotTexture(): Texture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  return Texture.from(canvas);
}

function drawShapes(g: Graphics, shapes: CarShape[], numbers: Container): void {
  for (const s of shapes) {
    switch (s.type) {
      case 'poly':
        g.poly(s.points, true).fill({ color: hexToNumber(s.fill), alpha: s.alpha ?? 1 });
        if (s.stroke)
          g.poly(s.points, true).stroke({
            width: s.stroke.width,
            color: hexToNumber(s.stroke.color),
            alpha: 0.9,
            join: 'round',
          });
        break;
      case 'rect':
        if (s.r) g.roundRect(s.x, s.y, s.w, s.h, s.r);
        else g.rect(s.x, s.y, s.w, s.h);
        g.fill({ color: hexToNumber(s.fill), alpha: s.alpha ?? 1 });
        break;
      case 'ellipse':
        g.ellipse(s.x, s.y, s.rx, s.ry).fill({ color: hexToNumber(s.fill), alpha: s.alpha ?? 1 });
        break;
      case 'number': {
        g.circle(s.x, s.y, s.r).fill({ color: hexToNumber(s.fill) });
        const label = new Text({
          text: s.text,
          style: {
            fontFamily: 'Archivo Variable, Archivo, system-ui, sans-serif',
            fontSize: 64,
            fontWeight: '800',
            fill: hexToNumber(s.ink),
          },
        });
        label.anchor.set(0.5);
        const scale = (s.r * 1.3) / 64 / Math.max(1, s.text.length * 0.62);
        label.scale.set(scale);
        // Numbers read upright relative to the car's direction of travel.
        label.rotation = Math.PI / 2;
        label.position.set(s.x, s.y);
        numbers.addChild(label);
        break;
      }
    }
  }
}

/**
 * The track edge's bloom: soft ribbons in the edge hue, drawn added, each a
 * gaussian across its width (meters) peaking at alpha in the middle. A narrow
 * one hugs the line, a wide one carries the glow into the run-off.
 */
const EDGE_BLOOM: readonly { width: number; alpha: number }[] = [
  { width: 3.6, alpha: 0.3 },
  { width: 1.2, alpha: 0.35 },
];
/** The edge's narrow bright core, drawn over the bloom. */
const EDGE_CORE = { width: 0.22, alpha: 0.5 };

/** A gaussian falloff across a ribbon (v = 0 to 1), drawn once and tinted. */
function makeBloomTexture(): Texture {
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Three sigmas each side, so the ribbon's own edge is invisible.
    for (let y = 0; y < h; y++) {
      const d = ((y + 0.5) / h - 0.5) * 6;
      ctx.fillStyle = `rgba(255,255,255,${Math.exp(-(d * d) / 2).toFixed(4)})`;
      ctx.fillRect(0, y, 1, 1);
    }
  }
  return Texture.from(canvas);
}

/**
 * A closed ribbon of the given width centered on a polyline, as a mesh whose
 * v coordinate runs across it, for a soft bloom with no stroke banding.
 */
function ribbon(poly: [number, number][], width: number, texture: Texture): Mesh<MeshGeometry> {
  const n = poly.length;
  const positions = new Float32Array(n * 4);
  const uvs = new Float32Array(n * 4);
  const half = width / 2;
  for (let i = 0; i < n; i++) {
    const [px, py] = at(poly, i - 1);
    const [x, y] = at(poly, i);
    const [nx, ny] = at(poly, i + 1);
    // The normal of the chord through the neighbours.
    let tx = nx - px;
    let ty = ny - py;
    const len = Math.hypot(tx, ty) || 1;
    tx /= len;
    ty /= len;
    positions.set([x - ty * half, y + tx * half, x + ty * half, y - tx * half], i * 4);
    uvs.set([0.5, 0, 0.5, 1], i * 4);
  }
  const indices = new Uint32Array(n * 6);
  for (let i = 0; i < n; i++) {
    const a = i * 2;
    const b = ((i + 1) % n) * 2;
    indices.set([a, a + 1, b, a + 1, b + 1, b], i * 6);
  }
  return new Mesh({ geometry: new MeshGeometry({ positions, uvs, indices }), texture });
}

/** Point i on a closed polyline, wrapping. */
function at(poly: [number, number][], i: number): [number, number] {
  const n = poly.length;
  return poly[((i % n) + n) % n] ?? [0, 0];
}

function drawTrack(track: TrackGeometry): Container {
  const layer = new Container();
  const flat = (poly: [number, number][]) => poly.flatMap(([x, y]) => [x, y]);
  const center = flat(track.centerline);

  const surface = new Graphics();
  // Run-off shoulder, then the asphalt ribbon.
  surface
    .poly(center, true)
    .stroke({ width: track.width_m + 9, color: PALETTE.runoff, join: 'round' });
  surface
    .poly(center, true)
    .stroke({ width: track.width_m, color: PALETTE.asphalt, join: 'round' });
  surface.poly(center, true).stroke({
    width: track.width_m * 0.55,
    color: PALETTE.asphaltLine,
    alpha: 0.35,
    join: 'round',
  });
  layer.addChild(surface);

  // Kerbs: alternating red and white blocks on the inside at the apex and on
  // the outside at the exit of every corner.
  const kerbs = new Graphics();
  const n = track.centerline.length;
  const ds = track.ds_m;
  const kerbWidth = Math.min(1.4, track.width_m * 0.11);
  const addKerb = (fromM: number, toM: number, side: 'left' | 'right') => {
    const edge = side === 'left' ? track.left_edge : track.right_edge;
    let i0 = Math.round(fromM / ds);
    let i1 = Math.round(toM / ds);
    if (i1 < i0) i1 += n;
    if (i1 - i0 < 2) {
      i0 -= 1;
      i1 += 1;
    }
    for (let i = i0; i < i1; i++) {
      const e0 = at(edge, i);
      const e1 = at(edge, i + 1);
      const c0 = at(track.centerline, i);
      const c1 = at(track.centerline, i + 1);
      const k0 = kerbWidth / Math.max(0.1, Math.hypot(c0[0] - e0[0], c0[1] - e0[1]));
      const k1 = kerbWidth / Math.max(0.1, Math.hypot(c1[0] - e1[0], c1[1] - e1[1]));
      const in0: [number, number] = [e0[0] + (c0[0] - e0[0]) * k0, e0[1] + (c0[1] - e0[1]) * k0];
      const in1: [number, number] = [e1[0] + (c1[0] - e1[0]) * k1, e1[1] + (c1[1] - e1[1]) * k1];
      kerbs
        .poly([e0[0], e0[1], e1[0], e1[1], in1[0], in1[1], in0[0], in0[1]], true)
        .fill({ color: i % 2 === 0 ? PALETTE.kerbRed : PALETTE.kerbWhite });
    }
  };
  for (const c of track.corners) {
    const span = (a: number, b: number) => (b >= a ? b - a : b + track.length_m - a);
    const entry = span(c.start_m, c.apex_m);
    const exit = span(c.apex_m, c.end_m);
    const inside = c.direction === 'right' ? 'right' : 'left';
    const outside = inside === 'right' ? 'left' : 'right';
    addKerb(c.apex_m - entry * 0.4, c.apex_m + exit * 0.35, inside);
    addKerb(c.apex_m + exit * 0.5, c.apex_m + exit * 1.0, outside);
  }
  layer.addChild(kerbs);

  // Glowing edges: soft bloom ribbons in the edge hue, added together, then
  // one narrow bright core on top (DESIGN.md 4).
  const bloomTexture = makeBloomTexture();
  for (const edge of [track.left_edge, track.right_edge]) {
    for (const pass of EDGE_BLOOM) {
      const bloom = ribbon(edge, pass.width, bloomTexture);
      bloom.tint = PALETTE.edgeGlow;
      bloom.alpha = pass.alpha;
      bloom.blendMode = 'add';
      layer.addChild(bloom);
    }
  }
  const core = new Graphics();
  for (const edge of [track.left_edge, track.right_edge]) {
    core.poly(flat(edge), true).stroke({
      width: EDGE_CORE.width,
      color: PALETTE.edge,
      alpha: EDGE_CORE.alpha,
      join: 'round',
    });
  }
  layer.addChild(core);

  // Sector boundaries: thin ticks across the track.
  const ticks = new Graphics();
  for (const s of track.sector_starts_m.slice(1)) {
    const i = Math.round(s / ds);
    const l = at(track.left_edge, i);
    const r = at(track.right_edge, i);
    ticks
      .moveTo(l[0], l[1])
      .lineTo(r[0], r[1])
      .stroke({ width: 0.3, color: PALETTE.edge, alpha: 0.25 });
  }
  layer.addChild(ticks);

  // Chequered start/finish line.
  const line = new Graphics();
  const { x, y, heading_rad: h } = track.start;
  const fx = Math.cos(h);
  const fy = Math.sin(h);
  const rx = -fy;
  const ry = fx;
  const cells = 12;
  const cell = track.width_m / cells;
  for (let row = 0; row < 2; row++) {
    for (let i = 0; i < cells; i++) {
      const across = -track.width_m / 2 + i * cell;
      const along = (row - 1) * cell;
      const px = x + rx * across + fx * along;
      const py = y + ry * across + fy * along;
      const white = (i + row) % 2 === 0;
      line
        .poly(
          [
            px,
            py,
            px + rx * cell,
            py + ry * cell,
            px + rx * cell + fx * cell,
            py + ry * cell + fy * cell,
            px + fx * cell,
            py + fy * cell,
          ],
          true,
        )
        .fill({ color: white ? PALETTE.startLine : PALETTE.void, alpha: white ? 0.9 : 0.9 });
    }
  }
  layer.addChild(line);
  return layer;
}

/** A claim's scoped section, along the centerline from the start line, m. */
export interface TrackSection {
  fromM: number;
  toM: number;
}

/**
 * A scoped section (the ghost overlay's sector or corner): the asphalt lifted
 * a step between two gates drawn across the track, so the stretch the claim
 * is about reads at a glance and the cars are seen entering and leaving it.
 */
function drawSection(track: TrackGeometry, section: TrackSection): Container {
  const layer = new Container();
  const n = track.centerline.length;
  const ds = track.ds_m;
  const i0 = Math.round(section.fromM / ds);
  let i1 = Math.round(section.toM / ds);
  if (i1 <= i0) i1 += n;
  const pts: number[] = [];
  for (let i = i0; i <= i1; i++) {
    const [x, y] = at(track.centerline, i);
    pts.push(x, y);
  }
  const band = new Graphics();
  band.poly(pts, false).stroke({
    width: track.width_m,
    color: PALETTE.section,
    alpha: SECTION_FILL_ALPHA,
    join: 'round',
    cap: 'butt',
  });
  layer.addChild(band);
  const gates = new Graphics();
  for (const i of [i0, i1]) {
    const l = at(track.left_edge, i);
    const r = at(track.right_edge, i);
    gates
      .moveTo(l[0], l[1])
      .lineTo(r[0], r[1])
      .stroke({ width: SECTION_GATE_M, color: PALETTE.section, alpha: SECTION_GATE_ALPHA });
  }
  layer.addChild(gates);
  return layer;
}

/** The section's lift over the asphalt, and its gates. Measured on the compact stage. */
const SECTION_FILL_ALPHA = 0.075;
const SECTION_GATE_M = 0.45;
const SECTION_GATE_ALPHA = 0.8;
/**
 * The ghost car: the car's outline in a pale line over a faint fill, with no
 * halo, trail, smoke or tire marks, drawn over the solid car. It reads as a
 * reference, never as a second car, and where the two overlap the solid car
 * shows through it.
 */
const GHOST_LINE = { width: 0.14, alpha: 0.9 };
const GHOST_FILL_ALPHA = 0.14;

function drawGhost(shapes: CarShape[]): Graphics {
  const g = new Graphics();
  for (const s of shapes) {
    if (s.type === 'poly') {
      g.poly(s.points, true).fill({ color: PALETTE.ghost, alpha: GHOST_FILL_ALPHA }).stroke({
        width: GHOST_LINE.width,
        color: PALETTE.ghost,
        alpha: GHOST_LINE.alpha,
        join: 'round',
      });
    } else if (s.type === 'rect') {
      g.rect(s.x, s.y, s.w, s.h).stroke({
        width: GHOST_LINE.width,
        color: PALETTE.ghost,
        alpha: GHOST_LINE.alpha,
      });
    }
  }
  return g;
}

export interface FrameSnapshot {
  t: number;
  view: View;
  viewport: Viewport;
}

export interface RendererOptions {
  mode?: CameraMode;
  background?: number;
  /** The car drawn as a ghost (the ghost overlay), or none. */
  ghostCar?: number | null;
  /** A section of track to mark (the ghost overlay's scoped sector or corner). */
  section?: TrackSection | null;
}

export class RaceRenderer {
  readonly app: Application;
  private world = new Container();
  private marks!: MarkLayer;
  private trails = new Graphics();
  private smoke = new Graphics();
  private sparks = new Graphics();
  private carNodes: {
    root: Container;
    glow: Sprite;
    halo: number;
    /** The car as drawn, and as the ghost overlay's ghost (an outline). */
    solid: Container;
    ghost: Graphics;
  }[] = [];
  private particles = new ParticleBuffer();
  private mode: CameraMode;
  private blendFrom: View | null = null;
  private blendStart = 0;
  private lastView: View | null = null;
  private focusCar: number | null = null;
  private vp: Viewport = { width: 1, height: 1 };
  private destroyed = false;
  private ghostCar: number | null;

  private constructor(
    private host: HTMLElement,
    readonly index: ReplayIndex,
    app: Application,
    opts: RendererOptions,
  ) {
    this.app = app;
    this.mode = opts.mode ?? { kind: 'leader' };
    this.ghostCar = opts.ghostCar ?? null;
    this.section = opts.section ?? null;
  }

  private section: TrackSection | null;

  static async create(
    host: HTMLElement,
    index: ReplayIndex,
    opts: RendererOptions = {},
  ): Promise<RaceRenderer> {
    const app = new Application();
    const rect = host.getBoundingClientRect();
    // On a software rasterizer (no GPU, e.g. headless CI) multisampling costs
    // more than the whole scene, so drop it there. GPUs get full quality.
    const software = isSoftwareRenderer();
    await app.init({
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height)),
      background: opts.background ?? PALETTE.ground,
      antialias: !software,
      resolution: software ? 1 : Math.min(2, window.devicePixelRatio || 1),
      autoDensity: true,
      autoStart: false,
      sharedTicker: false,
      preference: 'webgl',
      preserveDrawingBuffer: true,
    });
    const r = new RaceRenderer(host, index, app, opts);
    r.build();
    host.appendChild(app.canvas);
    app.canvas.setAttribute('data-testid', 'race-canvas');
    app.canvas.setAttribute('aria-label', 'Race view');
    app.canvas.setAttribute('role', 'img');
    r.resize();
    return r;
  }

  private build(): void {
    const { replay } = this.index;
    const track = replay.track;
    const b = track.bounds;
    const pad = 400;
    const dots = new TilingSprite({
      texture: makeDotTexture(),
      width: b.max_x - b.min_x + pad * 2,
      height: b.max_y - b.min_y + pad * 2,
    });
    dots.position.set(b.min_x - pad, b.min_y - pad);
    dots.tileScale.set(12 / 64);
    dots.tint = PALETTE.groundDot;
    dots.alpha = 0.9;
    this.world.addChild(dots);
    this.world.addChild(drawTrack(track));
    if (this.section) this.world.addChild(drawSection(track, this.section));
    this.marks = new MarkLayer(this.app, this.index, this.ghostCar);
    this.world.addChild(this.marks.sprite);
    this.trails.blendMode = 'add';
    this.world.addChild(this.trails);
    this.world.addChild(this.smoke);
    const glowTex = makeGlowTexture();
    const cars = new Container();
    for (const car of replay.cars) {
      const art = buildCarArt(car.design, car.body);
      const root = new Container();
      const glow = new Sprite(glowTex);
      glow.anchor.set(0.5);
      const primary = car.design.cosmetic?.primary_color ?? '#e2e8f0';
      glow.tint = glowColor(primary);
      glow.blendMode = 'add';
      glow.alpha = 0.3;
      // A halo just past the body, so the outline and wheels stay clean.
      const len = art.maxX - art.minX;
      const dark = liveryRim(primary) !== null;
      const scale = dark ? CAR_HALO_DARK_SCALE : 1;
      glow.width = len * 1.55 * scale;
      glow.height = art.halfWidth * 2 * 1.9 * scale;
      glow.position.set((art.maxX + art.minX) / 2, 0);
      root.addChild(glow);
      if (dark && DARK_OUTLINE.length) {
        const outline = new Graphics();
        outline.blendMode = 'add';
        for (const sh of art.shapes) {
          if (sh.type !== 'poly' || !sh.stroke) continue;
          for (const pass of DARK_OUTLINE)
            outline.poly(sh.points, true).stroke({
              width: pass.width,
              color: hexToNumber(sh.stroke.color),
              alpha: pass.alpha,
              join: 'round',
            });
        }
        root.addChild(outline);
      }
      const body = new Graphics();
      const numbers = new Container();
      drawShapes(body, art.shapes, numbers);
      const solid = new Container();
      if (root.children.length > 1) solid.addChild(root.children[1]!);
      solid.addChild(body);
      solid.addChild(numbers);
      root.addChild(solid);
      const ghost = drawGhost(art.shapes);
      ghost.visible = false;
      root.addChild(ghost);
      cars.addChild(root);
      this.carNodes.push({ root, glow, halo: dark ? CAR_HALO_DARK : CAR_HALO, solid, ghost });
    }
    // The ghost is drawn over the solid car, so where they overlap both stay readable.
    cars.sortableChildren = true;
    this.world.addChild(cars);
    this.sparks.blendMode = 'add';
    this.world.addChild(this.sparks);
    this.app.stage.addChild(this.world);
  }

  /** Strips baked so far and the bake texture size, for diagnostics. */
  get markStats(): { baked: number; frame: number; width: number; height: number } {
    return this.marks.stats;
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
    if (car === this.ghostCar) return;
    this.ghostCar = car;
    this.marks.setSkip(car);
  }

  resize(): void {
    const rect = this.host.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w === this.vp.width && h === this.vp.height) return;
    this.vp = { width: w, height: h };
    this.app.renderer.resize(w, h);
  }

  private drawTrails(t: number): void {
    const g = this.trails;
    g.clear();
    const steps = 12;
    this.index.cars.forEach((info, car) => {
      if (car === this.ghostCar) return;
      const now = poseAt(this.index, car, t);
      if (now.speed < 1.5) return;
      // Longer at higher speed: the time window grows with speed, so the
      // length grows faster than linearly. Tuned on real replays: about 3 car
      // lengths at 100 km/h and 6 at 230 km/h, so a trail reads as speed
      // rather than as a streak across the frame.
      const window = 0.1 + Math.min(0.36, now.speed * 0.0055);
      const color = glowColor(info.primary);
      const accent = glowColor(info.accent);
      let prev: [number, number, number, number] | null = null;
      let prevC: [number, number, number, number] | null = null;
      for (let k = 0; k <= steps; k++) {
        const ts = Math.max(0, t - (window * k) / steps);
        const p = k === 0 ? now : poseAt(this.index, car, ts);
        const fx = Math.cos(p.heading);
        const fy = Math.sin(p.heading);
        const back = -info.axleRear + 0.3;
        const half = info.trackWidth / 2 - 0.05;
        const rlx = p.x - fx * back + fy * half;
        const rly = p.y - fy * back - fx * half;
        const rrx = p.x - fx * back - fy * half;
        const rry = p.y - fy * back + fx * half;
        const cx = p.x - fx * back;
        const cy = p.y - fy * back;
        if (prev && prevC) {
          const u = k / steps;
          const fade = (1 - u) ** 1.6;
          // The wide glow is a strip of quads that share edges, so segments
          // never overlap and the fade stays smooth.
          const w0 = (info.trackWidth * 0.95 * (1 - ((k - 1) / steps) * 0.6)) / 2;
          const w1 = (info.trackWidth * 0.95 * (1 - u * 0.6)) / 2;
          g.poly(
            [
              prevC[0] + prevC[2] * w0,
              prevC[1] + prevC[3] * w0,
              cx + fy * w1,
              cy - fx * w1,
              cx - fy * w1,
              cy + fx * w1,
              prevC[0] - prevC[2] * w0,
              prevC[1] - prevC[3] * w0,
            ],
            true,
          ).fill({ color, alpha: 0.11 * fade });
          g.moveTo(prev[0], prev[1])
            .lineTo(rlx, rly)
            .stroke({
              width: 0.22 * (1 - u * 0.7),
              color: accent,
              alpha: 0.6 * fade,
              cap: 'butt',
            });
          g.moveTo(prev[2], prev[3])
            .lineTo(rrx, rry)
            .stroke({
              width: 0.22 * (1 - u * 0.7),
              color: accent,
              alpha: 0.6 * fade,
              cap: 'butt',
            });
        }
        prev = [rlx, rly, rrx, rry];
        prevC = [cx, cy, fy, -fx];
      }
    });
  }

  private drawParticles(t: number): void {
    particlesAt(this.index, t, this.particles, this.ghostCar);
    const p = this.particles;
    this.smoke.clear();
    this.sparks.clear();
    for (let i = 0; i < p.count; i++) {
      const kind = p.kind[i];
      const alpha = p.alpha[i] ?? 0;
      if (alpha <= 0.01) continue;
      if (kind === ParticleKind.Spark) {
        const age = p.age[i] ?? 0;
        this.sparks
          .moveTo(p.x[i] ?? 0, p.y[i] ?? 0)
          .lineTo(p.a[i] ?? 0, p.b[i] ?? 0)
          .stroke({
            width: 0.16,
            color: age < 0.35 ? PALETTE.sparkHot : PALETTE.sparkWarm,
            alpha,
            cap: 'round',
          });
      } else {
        this.smoke
          .circle(p.x[i] ?? 0, p.y[i] ?? 0, p.a[i] ?? 0)
          .fill({ color: kind === ParticleKind.Dust ? PALETTE.dust : PALETTE.smoke, alpha });
      }
    }
  }

  /** Draw the full frame for replay time t. */
  render(t: number): FrameSnapshot {
    if (this.destroyed)
      return { t, view: this.lastView ?? { cx: 0, cy: 0, zoom: 1 }, viewport: this.vp };
    this.resize();
    const target = cameraAt(this.index, this.mode, t, this.vp);
    let view = target;
    if (this.blendFrom) {
      const u = (performance.now() - this.blendStart) / MODE_EASE_MS;
      if (u >= 1) this.blendFrom = null;
      else view = blendViews(this.blendFrom, target, easeOutQuint(u));
    }
    this.lastView = view;
    this.world.scale.set(view.zoom);
    this.world.position.set(
      this.vp.width / 2 - view.cx * view.zoom,
      this.vp.height / 2 - view.cy * view.zoom,
    );

    this.marks.update(frameAt(this.index, t));
    this.drawTrails(t);
    this.drawParticles(t);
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
    this.carNodes.forEach((node, car) => {
      const p = poseAt(this.index, car, t);
      node.root.position.set(p.x, p.y);
      node.root.rotation = p.heading;
      const isGhost = car === this.ghostCar;
      node.solid.visible = !isGhost;
      node.ghost.visible = isGhost;
      node.root.zIndex = isGhost ? 1 : 0;
      if (isGhost) {
        node.root.alpha = 1;
        node.glow.alpha = 0;
        return;
      }
      const focused = this.focusCar === null || this.focusCar === car || partners.has(car);
      node.root.alpha = focused ? 1 : 0.55;
      node.glow.alpha = focused ? node.halo + Math.min(CAR_HALO_SPEED, p.speed / 500) : 0.1;
    });
    this.app.render();
    return { t, view, viewport: this.vp };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.marks.destroy();
    this.app.destroy({ removeView: true }, { children: true, texture: true });
  }
}

/**
 * Tire marks baked into one track-space texture. Each frame of playback adds
 * only the strips laid since the last frame; a backward seek clears the
 * texture and re-bakes from the start. However long or mark-heavy the race,
 * the scene holds one sprite and the texture's fixed size.
 */
const MARK_MAX_TEXTURE = 4096;
/** How long a car that touched the followed car stays undimmed after the touch, replay seconds. */
const PARTNER_HOLD_S = 1.5;
const MARK_MAX_PX_PER_M = 8;
/** Frames baked per batch, to bound the size of one temporary mesh. */
const MARK_BATCH_FRAMES = 600;

class MarkLayer {
  readonly sprite: Sprite;
  private rt: RenderTexture;
  private data: MarkData;
  private quads = new QuadBuffer(2048);
  private bakedFrame = 0;
  private bakedStrips = 0;
  private scale: number;
  private originX: number;
  private originY: number;
  private empty = new Container();

  constructor(
    private app: Application,
    private index: ReplayIndex,
    private skip: number | null = null,
  ) {
    const b = index.replay.track.bounds;
    const pad = index.replay.track.width_m * 2;
    this.originX = b.min_x - pad;
    this.originY = b.min_y - pad;
    const w = b.max_x - b.min_x + pad * 2;
    const h = b.max_y - b.min_y + pad * 2;
    this.scale = Math.min(MARK_MAX_PX_PER_M, MARK_MAX_TEXTURE / Math.max(w, h, 1));
    this.rt = RenderTexture.create({
      width: Math.max(1, Math.ceil(w * this.scale)),
      height: Math.max(1, Math.ceil(h * this.scale)),
      resolution: 1,
      antialias: false,
    });
    this.sprite = new Sprite(this.rt);
    this.sprite.alpha = 0.72;
    this.sprite.position.set(this.originX, this.originY);
    this.sprite.scale.set(1 / this.scale);
    this.data = buildMarkData(index, skip);
    this.clear();
  }

  /** Leave one car's marks out (the ghost) and lay them again from the start. */
  setSkip(car: number | null): void {
    this.skip = car;
    this.data = buildMarkData(this.index, car);
    this.clear();
  }

  get stats() {
    return {
      baked: this.bakedStrips,
      frame: this.bakedFrame,
      width: this.rt.width,
      height: this.rt.height,
    };
  }

  private clear(): void {
    this.app.renderer.render({
      container: this.empty,
      target: this.rt,
      clear: true,
      clearColor: [0, 0, 0, 0],
    });
    this.bakedFrame = 0;
    this.bakedStrips = 0;
  }

  update(frame: number): void {
    if (this.data.total === 0) return;
    if (frame < this.bakedFrame) this.clear();
    while (frame > this.bakedFrame) {
      const to = Math.min(frame, this.bakedFrame + MARK_BATCH_FRAMES);
      this.quads.reset();
      this.bakedStrips += writeMarkQuads(this.index, this.data, this.bakedFrame, to, this.quads);
      this.drawQuads(this.quads.data, this.quads.count);
      this.bakedFrame = to;
    }
  }

  private drawQuads(src: Float32Array, count: number): void {
    if (count === 0) return;
    const positions = new Float32Array(count * 8);
    const s = this.scale;
    for (let i = 0; i < count * 8; i += 2) {
      positions[i] = ((src[i] ?? 0) - this.originX) * s;
      positions[i + 1] = ((src[i + 1] ?? 0) - this.originY) * s;
    }
    const indices = new Uint32Array(count * 6);
    for (let q = 0; q < count; q++) {
      const v = q * 4;
      indices.set([v, v + 1, v + 2, v, v + 2, v + 3], q * 6);
    }
    const geometry = new MeshGeometry({ positions, uvs: new Float32Array(count * 8), indices });
    const mesh = new Mesh({ geometry, texture: Texture.WHITE });
    // Opaque into the texture; the layer's alpha does the blending. Overlaps
    // and batch boundaries then cannot change a pixel, so a re-bake after a
    // seek is identical to baking the same stretch during playback.
    mesh.tint = PALETTE.rubber;
    this.app.renderer.render({ container: mesh, target: this.rt, clear: false });
    mesh.destroy();
    geometry.destroy();
  }

  destroy(): void {
    this.rt.destroy(true);
    this.empty.destroy();
  }
}
