/**
 * Car sprites: the shared car artwork (src/race/car-art.ts) sampled into
 * pixels. Per car and zoom, a master is sampled once at three samples per
 * pixel; each frame the car is drawn by stepping through the master at its
 * heading, so the car turns smoothly through every angle with no prerendered
 * set and no blur. Its origin sits on a pixel center, so a car driving
 * straight keeps the same pixels and steps a whole pixel at a time.
 *
 * Lighting is worked out on screen, after the turn, from one light up and to
 * the left: the paint's slope gives it a lit and a shaded side, and raised
 * parts (roof, mirrors, the wing) get a lit top-left edge and a shaded
 * bottom-right edge, so a car lights the same way whichever way it points.
 * A dark outline (or, for a livery too dark for the asphalt, a lifted tint of
 * it) closes the silhouette, and a short shadow falls down and to the right.
 */
import {
  DEFAULT_LIVERY,
  gtModel,
  MAT,
  sampleCar,
  type CarBody,
  type CarSample,
  type GtModel,
} from '../race/car-art';
import type { Design } from '@paddock/shared';
import { liveryEdge, liveryRamp, LIVERY_BASE, type Palette, type StageIndex } from './palette';
import { hexToRgb } from './color';

export const MASTER_K = 3;

export interface CarMaster {
  model: GtModel;
  ppm: number;
  step: number;
  u0: number;
  y0: number;
  nu: number;
  nv: number;
  mat: Uint8Array;
  hgt: Uint8Array;
  nx: Int8Array;
  ny: Int8Array;
  /** Radius in pixels that holds the car at any heading. */
  radius: number;
}

export function buildMaster(model: GtModel, ppm: number, k = MASTER_K): CarMaster {
  const step = 1 / (ppm * k);
  const u0 = -model.rear - step;
  const y0 = -model.half - step;
  const nu = Math.ceil((model.front + model.rear) / step) + 3;
  const nv = Math.ceil((model.half * 2) / step) + 3;
  const mat = new Uint8Array(nu * nv);
  const hgt = new Uint8Array(nu * nv);
  const nx = new Int8Array(nu * nv);
  const ny = new Int8Array(nu * nv);
  const s: CarSample = { mat: 0, height: 0, nx: 0, ny: 0 };
  const minM = 1 / ppm;
  for (let j = 0; j < nv; j++) {
    const y = y0 + (j + 0.5) * step;
    for (let i = 0; i < nu; i++) {
      const u = u0 + (i + 0.5) * step;
      sampleCar(model, u, y, minM, s);
      const at = j * nu + i;
      mat[at] = s.mat;
      hgt[at] = s.height;
      nx[at] = Math.round(s.nx * 100);
      ny[at] = Math.round(s.ny * 100);
    }
  }
  const reach = Math.hypot(Math.max(model.front, model.rear), model.half);
  return { model, ppm, step, u0, y0, nu, nv, mat, hgt, nx, ny, radius: Math.ceil(reach * ppm) + 2 };
}

/** The palette ramps a car draws with. */
export interface CarColors {
  /** Ramp start and base step per material. */
  start: Int16Array;
  base: Int8Array;
  len: Int8Array;
  /** The outline beside a pixel of each material: the paint's own edge, or `outline`. */
  edge: Int16Array;
  outline: number;
}

/** Add a car's livery ramps to the palette (deduplicated by color) and map its materials. */
export function carColors(
  pal: Palette,
  at: StageIndex,
  design: Design,
  rim: string | null,
): CarColors {
  const c = design.cosmetic ?? {};
  const livery = (hex: string) => {
    const key = `livery:${hex.toLowerCase()}`;
    const have = pal.ramps.get(key);
    if (have) return have.start;
    return pal.add(key, liveryRamp(hex));
  };
  const edgeOf = (hex: string) => {
    const key = `edge:${hex.toLowerCase()}`;
    return pal.ramps.get(key)?.start ?? pal.add(key, liveryEdge(hex));
  };
  const ph = c.primary_color ?? DEFAULT_LIVERY.primary;
  const p = livery(ph);
  const s = livery(c.secondary_color ?? DEFAULT_LIVERY.secondary);
  const a = livery(c.accent_color ?? DEFAULT_LIVERY.accent);
  const start = new Int16Array(16);
  const base = new Int8Array(16);
  const len = new Int8Array(16);
  const put = (m: number, st: number, b: number, l: number) => {
    start[m] = st;
    base[m] = b;
    len[m] = l;
  };
  put(MAT.paintPrimary, p, LIVERY_BASE, 4);
  put(MAT.paintSecondary, s, LIVERY_BASE, 4);
  put(MAT.paintAccent, a, LIVERY_BASE, 4);
  put(MAT.glass, at.glass, 1, 4);
  put(MAT.glint, at.glass, 3, 4);
  put(MAT.banner, at.paint, 1, 3);
  put(MAT.bannerInk, at.ink, 1, 2);
  put(MAT.carbon, at.rubber, 1, 4);
  put(MAT.vent, at.rubber, 0, 2);
  put(MAT.headLamp, at.lamp, 0, 2);
  put(MAT.tailLamp, at.lamp + 2, 0, 2);
  put(MAT.panel, at.paint, 2, 3);
  put(MAT.panelInk, at.ink, 0, 2);
  put(MAT.tire, at.rubber, 0, 2);
  let outline = at.ink;
  const edge = new Int16Array(16).fill(-1);
  if (rim) {
    // A livery too dark for the asphalt is closed by its lifted rim all round.
    const key = `rim:${rim}`;
    outline = pal.ramps.get(key)?.start ?? pal.add(key, [hexToRgb(rim)]);
  } else {
    // The primary's edge closes the whole car: the primary carries the
    // silhouette, and one edge pair per car keeps a twelve-car field inside
    // the palette (test/pixel-stage.test.ts).
    const e = edgeOf(ph);
    edge[MAT.paintPrimary] = e;
    edge[MAT.paintSecondary] = e;
    edge[MAT.paintAccent] = e;
  }
  return { start, base, len, edge, outline };
}

/** An indexed frame: one palette index per pixel. */
export interface Frame {
  w: number;
  h: number;
  px: Uint8Array;
}

/** Scratch space for one car's pixels around its origin. */
export class CarScratch {
  size = 0;
  mat = new Uint8Array(0);
  hgt = new Uint8Array(0);
  lit = new Int8Array(0);

  ensure(r: number): void {
    const size = r * 2 + 3;
    if (size <= this.size) return;
    this.size = size;
    this.mat = new Uint8Array(size * size);
    this.hgt = new Uint8Array(size * size);
    this.lit = new Int8Array(size * size);
  }
}

/** Light from up and to the left, on screen. */
const LIGHT_X = -0.6;
const LIGHT_Y = -0.8;

export interface PlacedCar {
  /** The origin pixel (its center is the car's origin). */
  ox: number;
  oy: number;
  r: number;
}

/**
 * Sample the master at a heading into the scratch, centered on the origin
 * pixel nearest (bx, by) (frame pixels, continuous).
 */
export function placeCar(
  m: CarMaster,
  bx: number,
  by: number,
  heading: number,
  sc: CarScratch,
): PlacedCar {
  const r = m.radius;
  sc.ensure(r);
  const size = sc.size;
  const ox = Math.round(bx - 0.5);
  const oy = Math.round(by - 0.5);
  const cs = Math.cos(heading);
  const sn = Math.sin(heading);
  const inv = 1 / m.ppm;
  const k = 1 / m.step;
  sc.mat.fill(0, 0, size * size);
  sc.hgt.fill(0, 0, size * size);
  for (let j = 0; j < size; j++) {
    const dj = j - r - 1;
    for (let i = 0; i < size; i++) {
      const di = i - r - 1;
      const u = (di * cs + dj * sn) * inv;
      const y = (-di * sn + dj * cs) * inv;
      const mi = Math.floor((u - m.u0) * k);
      const mj = Math.floor((y - m.y0) * k);
      if (mi < 0 || mj < 0 || mi >= m.nu || mj >= m.nv) continue;
      const at = mj * m.nu + mi;
      const mat = m.mat[at]!;
      if (mat === 0) continue;
      const o = j * size + i;
      sc.mat[o] = mat;
      sc.hgt[o] = m.hgt[at]!;
      // The paint's slope turned onto the screen, against the light.
      const nx = m.nx[at]! / 100;
      const ny = m.ny[at]! / 100;
      const sx = nx * cs - ny * sn;
      const sy = nx * sn + ny * cs;
      const lit = sx * LIGHT_X + sy * LIGHT_Y;
      sc.lit[o] = lit > 0.4 ? 1 : lit < -0.75 ? -2 : lit < -0.3 ? -1 : 0;
    }
  }
  return { ox, oy, r };
}

/** Darken the ground under the car's shadow, `off` pixels down and to the right. */
export function drawCarShadow(
  f: Frame,
  pal: Palette,
  sc: CarScratch,
  at: PlacedCar,
  off: number,
): void {
  const size = sc.size;
  const x0 = at.ox - at.r - 1 + off;
  const y0 = at.oy - at.r - 1 + off;
  for (let j = 0; j < size; j++) {
    const fy = y0 + j;
    if (fy < 0 || fy >= f.h) continue;
    for (let i = 0; i < size; i++) {
      if (sc.mat[j * size + i] === 0) continue;
      const fx = x0 + i;
      if (fx < 0 || fx >= f.w) continue;
      const p = fy * f.w + fx;
      f.px[p] = pal.shadow[f.px[p]!]!;
    }
  }
}

export interface DrawCarOptions {
  /** Dimmed: one ramp step down, for cars out of focus. */
  dim?: boolean;
  /** Drawn as the ghost overlay's ghost: an outline over a half-tone lift. */
  ghost?: number | null;
  /** Study B: flat color, no lighting and no outline (rejected; DESIGN.md, "Studies"). */
  flat?: boolean;
}

/** Draw the placed car into the frame. */
export function drawCar(
  f: Frame,
  pal: Palette,
  colors: CarColors,
  sc: CarScratch,
  at: PlacedCar,
  opts: DrawCarOptions = {},
): void {
  const size = sc.size;
  const x0 = at.ox - at.r - 1;
  const y0 = at.oy - at.r - 1;
  const { mat, hgt, lit } = sc;
  const ghost = opts.ghost ?? null;
  for (let j = 1; j < size - 1; j++) {
    const fy = y0 + j;
    if (fy < 0 || fy >= f.h) continue;
    for (let i = 1; i < size - 1; i++) {
      const fx = x0 + i;
      if (fx < 0 || fx >= f.w) continue;
      const o = j * size + i;
      const m = mat[o]!;
      const p = fy * f.w + fx;
      if (m === 0) {
        // The outline: an empty pixel beside the car, in the edge of the
        // paint it touches (a selective outline), or the ink beside carbon,
        // rubber and glass.
        if (opts.flat) continue;
        const n = mat[o - 1] || mat[o + 1] || mat[o - size] || mat[o + size];
        if (!n) continue;
        if (ghost !== null) {
          f.px[p] = ghost;
          continue;
        }
        const nb = [mat[o - 1]!, mat[o + 1]!, mat[o - size]!, mat[o + size]!];
        let e = -1;
        for (const k of nb) if (k && colors.edge[k]! >= 0) e = colors.edge[k]!;
        if (e < 0 || nb.some((k) => k && colors.edge[k]! < 0)) {
          f.px[p] = colors.outline;
          continue;
        }
        // The car lies to the right of or below this pixel: it is on the lit
        // (top-left) side and takes the lighter edge.
        const litSide = !mat[o - 1] && !mat[o - size];
        f.px[p] = e + (litSide ? 1 : 0);
        continue;
      }
      const h = hgt[o]!;
      const hUL = hgt[o - size - 1]!;
      const hDR = hgt[o + size + 1]!;
      if (ghost !== null) {
        // The ghost: raised edges in its pale line, the rest a half-tone lift.
        if (h > hUL && hUL > 0) f.px[p] = ghost;
        else if (((fx + fy) & 1) === 0) f.px[p] = pal.lighter[pal.lighter[f.px[p]!]!]!;
        continue;
      }
      let level = colors.base[m]!;
      const paint = m <= MAT.paintAccent;
      if (!opts.flat) {
        if (paint) level += lit[o]!;
        if (h > hUL) level += 1;
        else if (h > hDR) level -= 1;
      }
      if (opts.dim && paint) level -= 1;
      const len = colors.len[m]!;
      f.px[p] = colors.start[m]! + Math.max(0, Math.min(len - 1, level));
    }
  }
}

/** A car's model and colors from its design, for a render outside the stage. */
export function carSprite(design: Design, body?: CarBody): GtModel {
  return gtModel(design, body);
}
