/**
 * The circuit as pixel art. Every world pixel is worked out from where it
 * lies relative to the track: its distance along the lap (s) and across it
 * (d, positive to the right of the driving direction). From those come the
 * asphalt and its line paint, the kerbs, the run-off (grass, and gravel on
 * the outside of corners), the barriers (armco, tire walls), the trackside
 * dressing (braking boards, marshal posts, a grandstand on the main straight),
 * the start line and the grid boxes, and the floodlit falloff into the stage
 * ground. Then one pass lights it: raised things get a lit top-left edge, a
 * shaded bottom-right edge, and a cast shadow down and to the right.
 *
 * Patterns are sized in meters but never under a pixel or two at the zoom
 * being drawn, so kerb blocks, stacks and slats do not alias into noise when
 * the camera pulls back (DESIGN.md, "Pixel grid").
 */
import type { TrackGeometry } from '@paddock/shared';
import { bayer, hash2 } from './dither';
import type { Palette, StageIndex } from './palette';

/** Nearest-centerline lookup over a coarse world grid. */
export class TrackField {
  readonly cell = 2;
  readonly reach: number;
  private ox: number;
  private oy: number;
  private nx: number;
  private ny: number;
  private nearest: Int32Array;
  private cx: Float64Array;
  private cy: Float64Array;
  private tx: Float64Array;
  private ty: Float64Array;
  private segLen: Float64Array;
  readonly n: number;
  readonly ds: number;
  readonly length: number;

  constructor(
    readonly track: TrackGeometry,
    reach = 64,
  ) {
    this.reach = reach;
    const pts = track.centerline;
    const n = pts.length;
    this.n = n;
    this.ds = track.ds_m;
    this.length = track.length_m;
    this.cx = new Float64Array(n);
    this.cy = new Float64Array(n);
    this.tx = new Float64Array(n);
    this.ty = new Float64Array(n);
    this.segLen = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const [x, y] = pts[i]!;
      const [x2, y2] = pts[(i + 1) % n]!;
      this.cx[i] = x;
      this.cy[i] = y;
      const len = Math.hypot(x2 - x, y2 - y) || 1e-6;
      this.segLen[i] = len;
      this.tx[i] = (x2 - x) / len;
      this.ty[i] = (y2 - y) / len;
    }
    const b = track.bounds;
    const pad = reach + track.width_m;
    this.ox = b.min_x - pad;
    this.oy = b.min_y - pad;
    this.nx = Math.ceil((b.max_x - b.min_x + pad * 2) / this.cell) + 1;
    this.ny = Math.ceil((b.max_y - b.min_y + pad * 2) / this.cell) + 1;
    this.nearest = new Int32Array(this.nx * this.ny).fill(-1);
    const best = new Float32Array(this.nx * this.ny).fill(Infinity);
    const r = reach + track.width_m / 2;
    for (let i = 0; i < n; i++) {
      const x0 = this.cx[i]!;
      const y0 = this.cy[i]!;
      const x1 = x0 + this.tx[i]! * this.segLen[i]!;
      const y1 = y0 + this.ty[i]! * this.segLen[i]!;
      const gx0 = Math.max(0, Math.floor((Math.min(x0, x1) - r - this.ox) / this.cell));
      const gx1 = Math.min(this.nx - 1, Math.ceil((Math.max(x0, x1) + r - this.ox) / this.cell));
      const gy0 = Math.max(0, Math.floor((Math.min(y0, y1) - r - this.oy) / this.cell));
      const gy1 = Math.min(this.ny - 1, Math.ceil((Math.max(y0, y1) + r - this.oy) / this.cell));
      for (let gy = gy0; gy <= gy1; gy++) {
        const py = this.oy + (gy + 0.5) * this.cell;
        for (let gx = gx0; gx <= gx1; gx++) {
          const px = this.ox + (gx + 0.5) * this.cell;
          const d = this.segDist2(i, px, py);
          const at = gy * this.nx + gx;
          if (d < best[at]! && d <= r * r) {
            best[at] = d;
            this.nearest[at] = i;
          }
        }
      }
    }
  }

  private segDist2(i: number, px: number, py: number): number {
    const dx = px - this.cx[i]!;
    const dy = py - this.cy[i]!;
    const t = Math.min(this.segLen[i]!, Math.max(0, dx * this.tx[i]! + dy * this.ty[i]!));
    const ex = dx - this.tx[i]! * t;
    const ey = dy - this.ty[i]! * t;
    return ex * ex + ey * ey;
  }

  /**
   * Where (x, y) lies: sample index, distance along the lap, and signed
   * distance across (right positive). Returns false beyond the reach.
   */
  locate(x: number, y: number, out: { i: number; s: number; d: number }): boolean {
    const gx = Math.floor((x - this.ox) / this.cell);
    const gy = Math.floor((y - this.oy) / this.cell);
    if (gx < 0 || gy < 0 || gx >= this.nx || gy >= this.ny) return false;
    const i0 = this.nearest[gy * this.nx + gx]!;
    if (i0 < 0) return false;
    const n = this.n;
    let bestD = Infinity;
    let bestI = i0;
    let bestT = 0;
    let bestSide = 0;
    for (let k = -2; k <= 2; k++) {
      const i = (i0 + k + n) % n;
      const dx = x - this.cx[i]!;
      const dy = y - this.cy[i]!;
      const t = Math.min(this.segLen[i]!, Math.max(0, dx * this.tx[i]! + dy * this.ty[i]!));
      const ex = dx - this.tx[i]! * t;
      const ey = dy - this.ty[i]! * t;
      const d2 = ex * ex + ey * ey;
      if (d2 < bestD) {
        bestD = d2;
        bestI = i;
        bestT = t;
        // Right of the driving direction is (-ty, tx) with y down.
        bestSide = dx * -this.ty[i]! + dy * this.tx[i]!;
      }
    }
    out.i = bestI;
    out.s = (bestI * this.ds + (bestT / this.segLen[bestI]!) * this.ds) % this.length;
    out.d = Math.sign(bestSide) * Math.sqrt(bestD);
    return Math.abs(out.d) <= this.reach + this.track.width_m / 2;
  }

  /** The centerline point and right normal at sample i. */
  frame(i: number): { x: number; y: number; rx: number; ry: number } {
    const k = ((i % this.n) + this.n) % this.n;
    return { x: this.cx[k]!, y: this.cy[k]!, rx: -this.ty[k]!, ry: this.tx[k]! };
  }
}

/** Trackside objects, in track coordinates. */
interface SideObject {
  kind: 'board' | 'marshal' | 'stand';
  s0: number;
  s1: number;
  a0: number;
  a1: number;
  /** Braking boards: how many bars. */
  bars: number;
}

/** A grid box: the line across in front of a car's grid slot, in track coordinates. */
interface GridBox {
  s: number;
  d: number;
}

export interface TrackArtOptions {
  /** The cars' starting positions, for the grid boxes. */
  grid?: { x: number; y: number }[];
  /** A section of track to mark, m along the lap (the ghost overlay's scope). */
  section?: { fromM: number; toM: number } | null;
}

/** Where the venue fades into the stage ground, m outside the track edge. */
export const FADE_FROM_M = 24;
export const FADE_TO_M = 36;
const ARMCO_M = 7;
const GRAVEL_FROM_M = 2.6;
const KERB_M = 1.1;

/**
 * The venue around one track: what is on each side at each sample, worked
 * out once, and the per-pixel art from it.
 */
export class TrackArt {
  readonly field: TrackField;
  private kerb: Uint8Array[];
  private gravel: Float32Array[];
  private wall: Float32Array[];
  private wallTires: Uint8Array[];
  private objects: SideObject[][];
  private objectAt: Int16Array[];
  private grid: GridBox[];
  private section: { fromM: number; toM: number } | null;
  private loc = { i: 0, s: 0, d: 0 };

  constructor(
    readonly track: TrackGeometry,
    private pal: Palette,
    private at: StageIndex,
    opts: TrackArtOptions = {},
  ) {
    this.field = new TrackField(track, FADE_TO_M + 4);
    const n = this.field.n;
    const ds = track.ds_m;
    const L = track.length_m;
    this.kerb = [new Uint8Array(n), new Uint8Array(n)];
    this.gravel = [new Float32Array(n), new Float32Array(n)];
    this.wall = [new Float32Array(n).fill(ARMCO_M), new Float32Array(n).fill(ARMCO_M)];
    this.wallTires = [new Uint8Array(n), new Uint8Array(n)];
    const idx = (s: number) => ((Math.round(s / ds) % n) + n) % n;
    const span = (a: number, b: number) => (b >= a ? b - a : b + L - a);
    const each = (from: number, to: number, f: (i: number, u: number) => void) => {
      const len = span(((from % L) + L) % L, ((to % L) + L) % L);
      const steps = Math.max(1, Math.round(len / ds));
      for (let k = 0; k <= steps; k++) f(idx(from + (len * k) / steps), k / steps);
    };
    // Side 1 is the right of the driving direction, 0 the left.
    const sideOf = (dir: 'left' | 'right', inside: boolean) =>
      (dir === 'right') === inside ? 1 : 0;
    for (const c of track.corners) {
      const entry = span(c.start_m, c.apex_m);
      const exit = span(c.apex_m, c.end_m);
      const inside = sideOf(c.direction, true);
      const outside = sideOf(c.direction, false);
      each(c.apex_m - entry * 0.4, c.apex_m + exit * 0.35, (i) => (this.kerb[inside]![i] = 1));
      each(c.apex_m + exit * 0.5, c.apex_m + exit, (i) => (this.kerb[outside]![i] = 1));
      // A gravel trap on the outside, deepest past the apex, tapering at both ends.
      const depth = Math.min(9, Math.max(4.5, 3.5 + c.angle_deg * 0.035));
      each(c.apex_m - entry * 0.15, c.end_m + 20, (i, u) => {
        const g = depth * Math.sin(Math.PI * u) ** 0.6;
        if (g > this.gravel[outside]![i]!) this.gravel[outside]![i] = g;
      });
    }
    for (let side = 0; side < 2; side++) {
      for (let i = 0; i < n; i++) {
        const g = this.gravel[side]![i]!;
        if (g > 1.5) {
          this.wall[side]![i] = Math.max(ARMCO_M, GRAVEL_FROM_M + g + 0.9);
          this.wallTires[side]![i] = 1;
        }
      }
    }
    // Dressing: braking boards before each corner and a marshal post at each
    // apex on the outside; a grandstand along the main straight on the side
    // away from the infield.
    this.objects = [[], []];
    for (const c of track.corners) {
      const outside = sideOf(c.direction, false);
      for (const [bars, back] of [
        [3, 120],
        [2, 80],
        [1, 40],
      ] as const) {
        const s = (((c.start_m - back) % L) + L) % L;
        this.objects[outside]!.push({
          kind: 'board',
          s0: s - 0.7,
          s1: s + 0.7,
          a0: 3.6,
          a1: 4.0,
          bars,
        });
      }
      const apex = c.apex_m;
      const w = this.wall[outside]![idx(apex)]!;
      this.objects[outside]!.push({
        kind: 'marshal',
        s0: apex - 1.6,
        s1: apex + 1.6,
        a0: w + 2.2,
        a1: w + 4.6,
        bars: 0,
      });
    }
    let turn = 0;
    for (const k of track.curvature) turn += k;
    const outer = turn >= 0 ? 0 : 1;
    const standW = this.wall[outer]![0]!;
    this.objects[outer]!.push({
      kind: 'stand',
      s0: -70,
      s1: 50,
      a0: standW + 3,
      a1: standW + 13,
      bars: 0,
    });
    this.objectAt = [new Int16Array(n).fill(-1), new Int16Array(n).fill(-1)];
    for (let side = 0; side < 2; side++) {
      this.objects[side]!.forEach((o, k) =>
        each(o.s0 - 2, o.s1 + 2, (i) => (this.objectAt[side]![i] = k)),
      );
    }
    this.grid = [];
    for (const g of opts.grid ?? []) {
      const loc = { i: 0, s: 0, d: 0 };
      if (this.field.locate(g.x, g.y, loc)) this.grid.push({ s: loc.s, d: loc.d });
    }
    this.section = opts.section ?? null;
  }

  /**
   * Base palette index and height of world pixel (px, py) at ppm pixels per
   * meter, before lighting. Heights: 0 sunken (gravel), 1 ground, 2 kerb,
   * 3 boards, 4 barriers, 6 buildings.
   */
  pixel(px: number, py: number, ppm: number, out: { c: number; h: number }): void {
    const at = this.at;
    const x = (px + 0.5) / ppm;
    const y = (py + 0.5) / ppm;
    const loc = this.loc;
    if (!this.field.locate(x, y, loc)) {
      out.c = at.ground;
      out.h = 1;
      return;
    }
    const track = this.track;
    const half = track.width_m / 2;
    const a = Math.abs(loc.d) - half;
    const side = loc.d >= 0 ? 1 : 0;
    const L = track.length_m;
    const minM = 1 / ppm;
    out.h = 1;
    // Run-off and barrier distances blend between samples, so their edges are smooth curves.
    const i1 = (loc.i + 1) % this.field.n;
    const fr = Math.min(1, Math.max(0, loc.s / track.ds_m - loc.i));

    if (a < 0) {
      // Start line: two rows of checks across the track.
      const cell = Math.max(0.7, 2 * minM);
      const sl = loc.s < L / 2 ? loc.s : loc.s - L;
      if (sl >= -cell && sl < cell) {
        const ci = Math.floor((loc.d + half) / cell);
        out.c = (ci + (sl < 0 ? 1 : 0)) % 2 === 0 ? at.paint + 2 : at.ink + 1;
        return;
      }
      // Grid boxes: a line across in front of each slot, and two short legs.
      for (const g of this.grid) {
        let ds = loc.s - g.s;
        if (ds > L / 2) ds -= L;
        if (ds < -L / 2) ds += L;
        const dd = loc.d - g.d;
        const lw = Math.max(0.22, minM);
        if (Math.abs(dd) < 1.15 && ds > 2.55 && ds < 2.55 + lw) {
          out.c = at.paint + 1;
          return;
        }
        if (Math.abs(Math.abs(dd) - 1.15) < lw / 2 + 0.01 && ds > 1.6 && ds <= 2.55 + lw) {
          out.c = at.paint + 1;
          return;
        }
      }
      // The scoped section's gates, dashed across the track.
      const sec = this.section;
      if (sec) {
        const gw = Math.max(0.45, minM);
        for (const g of [sec.fromM, sec.toM]) {
          let ds = loc.s - g;
          if (ds > L / 2) ds -= L;
          if (ds < -L / 2) ds += L;
          if (ds >= 0 && ds < gw) {
            const dash = Math.max(0.8, 2 * minM);
            if (Math.floor((loc.d + half) / dash) % 2 === 0) {
              out.c = at.ghost;
              return;
            }
          }
        }
      }
      // Edge paint.
      if (a > -Math.max(0.26, minM)) {
        out.c = at.paint + 1;
        return;
      }
      // Asphalt with a little aggregate; lifted inside the scoped section.
      let c = hash2(px, py, 11) < 0.06 ? at.asphalt + 4 : at.asphalt + 3;
      if (sec && inRange(loc.s, sec.fromM, sec.toM)) c = this.pal.lighter[c]!;
      out.c = c;
      return;
    }

    // Kerbs: red and white blocks outside the line, a lit lip on the track side.
    if (this.kerb[side]![loc.i]! && a < KERB_M) {
      const block = Math.max(1.5, 3 * minM);
      const red = Math.floor(loc.s / block) % 2 === 0;
      out.c = red ? at.kerb + 1 : at.paint + 1;
      out.h = 2;
      return;
    }

    // Trackside objects.
    const ok = this.objectAt[side]![loc.i]!;
    if (ok >= 0) {
      const o = this.objects[side]![ok]!;
      let sl = loc.s;
      if (o.s0 < 0 && sl > L / 2) sl -= L;
      if (sl >= o.s0 && sl <= o.s1 && a >= o.a0 && a <= o.a1) {
        if (this.object(o, sl, a, px, py, minM, out)) return;
      }
    }

    // Barriers.
    const w = this.wall[side]![loc.i]! * (1 - fr) + this.wall[side]![i1]! * fr;
    if (this.wallTires[side]![loc.i]!) {
      if (a >= w && a < w + 1.5) {
        this.tireWall(loc.s, a - w, ppm, out);
        return;
      }
    } else if (a >= w && a < w + Math.max(0.32, minM)) {
      out.c = ppm < 3 ? at.steel : at.steel + 1;
      out.h = 4;
      return;
    } else if (a >= w + Math.max(0.32, minM) && a < w + 0.55 && ppm >= 4) {
      const post = 3.5;
      if (((loc.s % post) + post) % post < Math.max(0.16, minM)) {
        out.c = at.steel;
        out.h = 3;
        return;
      }
    }

    // Gravel on the outside of corners.
    const g = this.gravel[side]![loc.i]! * (1 - fr) + this.gravel[side]![i1]! * fr;
    if (g > 0.4 && a >= GRAVEL_FROM_M && a < GRAVEL_FROM_M + g) {
      const r = hash2(px, py, 7);
      const edge =
        a - GRAVEL_FROM_M < Math.max(0.35, minM) || GRAVEL_FROM_M + g - a < Math.max(0.35, minM);
      out.c = edge ? at.gravel : r < 0.16 ? at.gravel + 3 : r < 0.5 ? at.gravel + 2 : at.gravel + 1;
      out.h = 0;
      return;
    }

    // Grass: mowing stripes near the track, darker further out, then the
    // floodlights fall off into the stage ground in an ordered dither.
    if (a >= FADE_TO_M) {
      out.c = at.ground;
      return;
    }
    const stripe = Math.floor((x * 0.71 + y * 0.71) / 6) & 1;
    if (a < 16) {
      out.c = at.grass + 2 + (stripe ^ 1);
      return;
    }
    if (a < FADE_FROM_M) {
      out.c = at.grass + 1 + (stripe ^ 1);
      return;
    }
    const u = (a - FADE_FROM_M) / (FADE_TO_M - FADE_FROM_M);
    const th = bayer(px, py);
    out.c =
      u < th * 0.5 ? at.grass + 1 : u < 0.5 + th * 0.5 ? at.grass : at.ground + (u < th ? 1 : 0);
  }

  private tireWall(s: number, a: number, ppm: number, out: { c: number; h: number }): void {
    const at = this.at;
    out.h = 4;
    if (ppm < 3.4) {
      out.c = at.rubber + 1;
      return;
    }
    const pitch = 0.76;
    const row = a < 0.75 ? 0 : 1;
    const ac = 0.38 + row * 0.72;
    const sOff = s + row * pitch * 0.5;
    const k = Math.floor(sOff / pitch);
    const sc = (k + 0.5) * pitch;
    const r = Math.hypot(sOff - sc, a - ac);
    if (r > 0.37) {
      out.c = at.rubber;
      out.h = 3;
      return;
    }
    if (ppm >= 7 && r < 0.13) {
      out.c = at.rubber;
      out.h = 3;
      return;
    }
    out.c = row === 0 && ((k % 8) + 8) % 8 === 0 ? at.paint : at.rubber + 1;
  }

  private object(
    o: SideObject,
    s: number,
    a: number,
    px: number,
    py: number,
    minM: number,
    out: { c: number; h: number },
  ): boolean {
    const at = this.at;
    if (o.kind === 'board') {
      out.h = 3;
      out.c = at.paint + 2;
      // The bars, when there is room to draw them.
      if (minM < 0.12) {
        const u = (s - o.s0) / (o.s1 - o.s0);
        const slot = Math.floor(u * 7);
        if (slot % 2 === 1 && (slot - 1) / 2 < o.bars) out.c = at.ink + 1;
      }
      return true;
    }
    if (o.kind === 'marshal') {
      // A marshal's hut from above: a steel platform with a rail along the
      // side facing the track, under an orange pitched roof whose ridge runs
      // along the track, one slope toward the light and one away.
      const edge = Math.max(0.3, minM);
      const ds = Math.min(s - o.s0, o.s1 - s);
      if (ds < edge || a > o.a1 - edge) {
        out.c = at.steel + 1;
        out.h = 3;
        return true;
      }
      if (a < o.a0 + edge) {
        // The rail.
        out.c = at.steel + 2;
        out.h = 4;
        return true;
      }
      out.h = 6;
      const ridge = (o.a0 + o.a1) / 2;
      // Too few pixels for a ridge: one roof tone.
      if (minM > 0.3) {
        out.c = at.marshal + 1;
        return true;
      }
      if (Math.abs(a - ridge) < minM * 0.5) out.c = at.marshal;
      else out.c = a < ridge ? at.marshal + 2 : at.marshal + 1;
      return true;
    }
    // Grandstand: a rail, terraced seats with a crowd, a ribbed roof behind.
    const depth = a - o.a0;
    if (depth < Math.max(0.3, minM)) {
      out.c = at.steel + 2;
      out.h = 4;
      return true;
    }
    if (depth < 4.6) {
      out.h = 3;
      const rowLine = Math.max(0.8, 2 * minM);
      if (depth % rowLine < minM * 0.9 + 0.05) {
        out.c = at.crowd;
        return true;
      }
      // Seated people, one per seat-sized cell, about half the seats taken, in a
      // narrow band of dark tones: a crowd in the floodlight spill, not confetti.
      const seat = Math.max(0.6, 2 * minM);
      const si = Math.floor(s / seat);
      const ri = Math.floor(depth / rowLine);
      // Stairs every twelve seats break the stand into sections.
      if (((si % 12) + 12) % 12 === 0) {
        out.c = at.steel;
        return true;
      }
      out.c = hash2(si, ri, 3) < 0.5 ? at.crowd : at.crowd + 1 + Math.floor(hash2(si, ri, 5) * 4);
      return true;
    }
    out.h = 6;
    const rib = Math.max(4, 3 * minM);
    // The roof is backdrop: dark panels, darker ribs, nothing to pull the eye.
    out.c = ((s % rib) + rib) % rib < Math.max(0.3, minM) ? at.rubber + 2 : at.steel;
    return true;
  }
}

function inRange(s: number, from: number, to: number): boolean {
  return from <= to ? s >= from && s <= to : s >= from || s <= to;
}

/** Tile edge, in pixels. */
export const TILE = 64;
/** Extra pixels rasterized around a tile for the lighting pass. */
const MARGIN = 4;

/**
 * Rasterize one tile of the static venue at ppm: base indices with the
 * lighting applied. Pure: the same (ppm, tx, ty) always gives the same tile.
 */
export function rasterTile(
  art: TrackArt,
  pal: Palette,
  ppm: number,
  tx: number,
  ty: number,
): Uint8Array {
  const W = TILE + MARGIN * 2;
  const c = new Uint8Array(W * W);
  const h = new Uint8Array(W * W);
  const px0 = tx * TILE - MARGIN;
  const py0 = ty * TILE - MARGIN;
  const tmp = { c: 0, h: 0 };
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      art.pixel(px0 + i, py0 + j, ppm, tmp);
      c[j * W + i] = tmp.c;
      h[j * W + i] = tmp.h;
    }
  }
  const out = new Uint8Array(TILE * TILE);
  // Cast shadows reach further from taller things, a pixel or two at most
  // at broadcast zoom, so the venue reads as built rather than printed.
  const reach = (hq: number) => Math.max(1, Math.min(MARGIN, Math.round(hq * 0.09 * ppm)));
  for (let j = 0; j < TILE; j++) {
    for (let i = 0; i < TILE; i++) {
      const at = (j + MARGIN) * W + (i + MARGIN);
      const hp = h[at]!;
      let v = c[at]!;
      const hUL = h[at - W - 1]!;
      const hDR = h[at + W + 1]!;
      if (hp > hUL) v = pal.lighter[v]!;
      else if (hp > hDR) v = pal.darker[v]!;
      else {
        for (let k = 1; k <= MARGIN; k++) {
          const hq = h[at - k * (W + 1)]!;
          if (hq - hp >= 3 && k <= reach(hq)) {
            v = pal.shadow[v]!;
            break;
          }
        }
      }
      out[j * TILE + i] = v;
    }
  }
  return out;
}
