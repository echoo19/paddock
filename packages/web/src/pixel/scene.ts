/**
 * The pixel stage: draws the complete frame for replay time t into a buffer
 * of palette indices. The venue comes from tiles cached per zoom; tire marks
 * are drawn into those tiles as playback passes them (a mark is a darkness
 * level per pixel, the deepest wins, so the order they are drawn in never
 * matters and a seek gives the same tile as playing up to it); then trails,
 * smoke, car shadows, the cars, the ghost and sparks are drawn on top, all
 * from the replay at t. Nothing here keeps playback state beyond caches.
 */
import { CH } from '@paddock/shared';
import { liveryRim } from '../lib/palette';
import { gtModel, primaryOf } from '../race/car-art';
import { ParticleBuffer, ParticleKind, particlesAt } from '../race/effects';
import { frameAt, frameChannel, poseAt, type ReplayIndex } from '../race/replay-index';
import { buildMarkData, markSegments, type MarkSegments } from '../race/tire-marks';
import {
  buildMaster,
  carColors,
  CarScratch,
  drawCar,
  drawCarShadow,
  placeCar,
  type CarColors,
  type CarMaster,
  type Frame,
} from './car-sprite';
import { bayer } from './dither';
import { buildStagePalette, LIVERY_BASE, type Palette, type StageIndex } from './palette';
import type { PixelView } from './pixel-camera';
import { rasterTile, TILE, TrackArt } from './track-art';

interface Tile {
  base: Uint8Array;
  mark: Uint8Array;
  /** Marks drawn up to and including this frame (-1: none). */
  frame: number;
  used: number;
}

/** Tiles kept across zooms before the least recently used go. */
const TILE_CACHE = 900;
/**
 * On the overview, cars are drawn at no fewer than this many pixels per meter
 * (about 11 pixels long), larger than the venue's scale, so each car is still
 * a car and its colors still read. At broadcast zoom they are drawn to scale.
 */
export const CAR_MIN_PPM = 2.4;

/** A puff's coverage from its strength; under the floor it would be scattered dots, and is left out. */
export const puffCover = (alpha: number) => Math.min(1, alpha * 1.7);
export const PUFF_MIN_COVER = 0.2;

/** Mark buckets, meters. */
const BUCKET_M = 16;

export interface SceneOptions {
  ghostCar?: number | null;
  section?: { fromM: number; toM: number } | null;
}

export class PixelScene {
  readonly palette: Palette;
  readonly at: StageIndex;
  readonly art: TrackArt;
  private colors: CarColors[];
  private masters = new Map<string, CarMaster>();
  private tiles = new Map<string, Tile>();
  private tick = 0;
  private marks: MarkSegments;
  private buckets: Map<number, number[]>;
  private bucketCols: number;
  private bx0: number;
  private by0: number;
  private particles = new ParticleBuffer();
  private scratch = new CarScratch();
  private ghostCar: number | null;
  /** Tiles drawn by the last frame, for diagnostics. */
  stats = { tilesMade: 0, marksDrawn: 0 };

  constructor(
    readonly index: ReplayIndex,
    opts: SceneOptions = {},
  ) {
    const { palette, at } = buildStagePalette();
    this.palette = palette.clone();
    this.at = at;
    const replay = index.replay;
    const grid = index.isRace
      ? replay.cars.map((_, c) => ({
          x: frameChannel(index, c, 0, CH.x_cm) / 100,
          y: frameChannel(index, c, 0, CH.y_cm) / 100,
        }))
      : [];
    this.art = new TrackArt(replay.track, this.palette, at, {
      grid,
      section: opts.section ?? null,
    });
    this.colors = replay.cars.map((car) =>
      carColors(this.palette, at, car.design, liveryRim(primaryOf(car.design))),
    );
    this.ghostCar = opts.ghostCar ?? null;
    const b = replay.track.bounds;
    this.bx0 = b.min_x - 200;
    this.by0 = b.min_y - 200;
    this.bucketCols = Math.ceil((b.max_x - b.min_x + 400) / BUCKET_M) + 1;
    this.marks = markSegments(index, buildMarkData(index, this.ghostCar));
    this.buckets = this.bucketMarks();
  }

  private bucketMarks(): Map<number, number[]> {
    const m = this.marks;
    const buckets = new Map<number, number[]>();
    for (let i = 0; i < m.count; i++) {
      const h = m.half[i]!;
      const x0 = Math.floor((Math.min(m.ax[i]!, m.bx[i]!) - h - this.bx0) / BUCKET_M);
      const x1 = Math.floor((Math.max(m.ax[i]!, m.bx[i]!) + h - this.bx0) / BUCKET_M);
      const y0 = Math.floor((Math.min(m.ay[i]!, m.by[i]!) - h - this.by0) / BUCKET_M);
      const y1 = Math.floor((Math.max(m.ay[i]!, m.by[i]!) + h - this.by0) / BUCKET_M);
      for (let by = y0; by <= y1; by++)
        for (let bx = x0; bx <= x1; bx++) {
          const key = by * this.bucketCols + bx;
          let list = buckets.get(key);
          if (!list) buckets.set(key, (list = []));
          list.push(i);
        }
    }
    return buckets;
  }

  /** Which car is the ghost: its marks leave the track and its smoke goes. */
  setGhost(car: number | null): void {
    if (car === this.ghostCar) return;
    this.ghostCar = car;
    this.marks = markSegments(this.index, buildMarkData(this.index, car));
    this.buckets = this.bucketMarks();
    for (const t of this.tiles.values()) {
      t.mark.fill(0);
      t.frame = -1;
    }
  }

  private master(car: number, venuePpm: number): CarMaster {
    const ppm = Math.max(venuePpm, CAR_MIN_PPM);
    const key = `${car}:${ppm}`;
    let m = this.masters.get(key);
    if (!m) {
      const c = this.index.replay.cars[car]!;
      m = buildMaster(gtModel(c.design, c.body), ppm);
      if (this.masters.size > 64) this.masters.clear();
      this.masters.set(key, m);
    }
    return m;
  }

  private tile(ppm: number, tx: number, ty: number, frame: number): Tile {
    const key = `${ppm}:${tx}:${ty}`;
    let t = this.tiles.get(key);
    if (!t) {
      t = {
        base: rasterTile(this.art, this.palette, ppm, tx, ty),
        mark: new Uint8Array(TILE * TILE),
        frame: -1,
        used: 0,
      };
      this.stats.tilesMade++;
      this.tiles.set(key, t);
      if (this.tiles.size > TILE_CACHE) this.evict();
    }
    t.used = ++this.tick;
    if (t.frame !== frame) this.syncMarks(t, ppm, tx, ty, frame);
    return t;
  }

  private evict(): void {
    const all = [...this.tiles.entries()].sort((a, b) => a[1].used - b[1].used);
    for (const [k] of all.slice(0, all.length - Math.floor(TILE_CACHE * 0.75)))
      this.tiles.delete(k);
  }

  /** Bring a tile's marks to `frame`: add the newer ones, or redraw from the start after a seek back. */
  private syncMarks(t: Tile, ppm: number, tx: number, ty: number, frame: number): void {
    let from = t.frame;
    if (frame < t.frame) {
      t.mark.fill(0);
      from = -1;
    }
    t.frame = frame;
    const m = this.marks;
    const x0 = (tx * TILE) / ppm;
    const y0 = (ty * TILE) / ppm;
    const x1 = ((tx + 1) * TILE) / ppm;
    const y1 = ((ty + 1) * TILE) / ppm;
    const bx0 = Math.floor((x0 - this.bx0) / BUCKET_M);
    const bx1 = Math.floor((x1 - this.bx0) / BUCKET_M);
    const by0 = Math.floor((y0 - this.by0) / BUCKET_M);
    const by1 = Math.floor((y1 - this.by0) / BUCKET_M);
    const seen = bx0 !== bx1 || by0 !== by1 ? new Set<number>() : null;
    for (let by = by0; by <= by1; by++) {
      for (let bx = bx0; bx <= bx1; bx++) {
        const list = this.buckets.get(by * this.bucketCols + bx);
        if (!list) continue;
        // The list is in frame order: start after `from`.
        let lo = 0;
        let hi = list.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (m.frame[list[mid]!]! <= from) lo = mid + 1;
          else hi = mid;
        }
        for (let k = lo; k < list.length; k++) {
          const i = list[k]!;
          if (m.frame[i]! > frame) break;
          if (seen) {
            if (seen.has(i)) continue;
            seen.add(i);
          }
          this.drawMark(t, ppm, tx, ty, i);
        }
      }
    }
  }

  private drawMark(t: Tile, ppm: number, tx: number, ty: number, i: number): void {
    const m = this.marks;
    const ax = m.ax[i]!;
    const ay = m.ay[i]!;
    const bx = m.bx[i]!;
    const by = m.by[i]!;
    const h = Math.max(m.half[i]!, 0.5 / ppm);
    const level = m.heavy[i] ? 2 : 1;
    const px0 = Math.max(tx * TILE, Math.floor((Math.min(ax, bx) - h) * ppm));
    const px1 = Math.min(tx * TILE + TILE - 1, Math.ceil((Math.max(ax, bx) + h) * ppm));
    const py0 = Math.max(ty * TILE, Math.floor((Math.min(ay, by) - h) * ppm));
    const py1 = Math.min(ty * TILE + TILE - 1, Math.ceil((Math.max(ay, by) + h) * ppm));
    if (px0 > px1 || py0 > py1) return;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1e-9;
    const h2 = h * h;
    this.stats.marksDrawn++;
    for (let py = py0; py <= py1; py++) {
      const y = (py + 0.5) / ppm;
      for (let px = px0; px <= px1; px++) {
        const x = (px + 0.5) / ppm;
        const u = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len2));
        const ex = x - ax - dx * u;
        const ey = y - ay - dy * u;
        if (ex * ex + ey * ey > h2) continue;
        const o = (py - ty * TILE) * TILE + (px - tx * TILE);
        if (t.mark[o]! < level) t.mark[o] = level;
      }
    }
  }

  /** Draw the frame for time t. */
  render(t: number, pv: PixelView, f: Frame, focus: number | null, partners: Set<number>): void {
    const pal = this.palette;
    const frame = frameAt(this.index, t);
    const ppm = pv.ppm;
    this.stats.tilesMade = 0;
    this.stats.marksDrawn = 0;
    // The venue, with its marks.
    const tx0 = Math.floor(pv.ox / TILE);
    const ty0 = Math.floor(pv.oy / TILE);
    const tx1 = Math.floor((pv.ox + f.w - 1) / TILE);
    const ty1 = Math.floor((pv.oy + f.h - 1) / TILE);
    const dk = pal.darker;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const tile = this.tile(ppm, tx, ty, frame);
        const x0 = Math.max(0, tx * TILE - pv.ox);
        const x1 = Math.min(f.w, tx * TILE + TILE - pv.ox);
        const y0 = Math.max(0, ty * TILE - pv.oy);
        const y1 = Math.min(f.h, ty * TILE + TILE - pv.oy);
        for (let y = y0; y < y1; y++) {
          const src = (y + pv.oy - ty * TILE) * TILE + (pv.ox - tx * TILE);
          const dst = y * f.w;
          for (let x = x0; x < x1; x++) {
            const v = tile.base[src + x]!;
            const mk = tile.mark[src + x]!;
            f.px[dst + x] = mk === 0 ? v : mk === 1 ? dk[v]! : dk[dk[v]!]!;
          }
        }
      }
    }
    this.drawTrails(t, pv, f);
    particlesAt(this.index, t, this.particles, this.ghostCar);
    this.drawSmoke(pv, f);
    // Cars: shadows first, then bodies, the car on camera last so it is never under another.
    const order = this.index.cars.map((_, c) => c).filter((c) => c !== this.ghostCar);
    if (pv.held !== null && order.includes(pv.held)) {
      order.splice(order.indexOf(pv.held), 1);
      order.push(pv.held);
    }
    const shadow = ppm >= 10 ? 2 : 1;
    const placed = order.map((car) => {
      const p = poseAt(this.index, car, t);
      const m = this.master(car, ppm);
      return { car, m, p };
    });
    for (const { m, p } of placed) {
      const at = placeCar(m, p.x * ppm - pv.ox, p.y * ppm - pv.oy, p.heading, this.scratch);
      drawCarShadow(f, pal, this.scratch, at, shadow);
    }
    for (const { car, m, p } of placed) {
      const at = placeCar(m, p.x * ppm - pv.ox, p.y * ppm - pv.oy, p.heading, this.scratch);
      const dim = focus !== null && focus !== car && !partners.has(car);
      drawCar(f, pal, this.colors[car]!, this.scratch, at, { dim });
    }
    if (this.ghostCar !== null && this.index.cars[this.ghostCar]) {
      const car = this.ghostCar;
      const p = poseAt(this.index, car, t);
      const at = placeCar(
        this.master(car, ppm),
        p.x * ppm - pv.ox,
        p.y * ppm - pv.oy,
        p.heading,
        this.scratch,
      );
      drawCar(f, pal, this.colors[car]!, this.scratch, at, { ghost: this.at.ghost });
    }
    this.drawSparks(pv, f);
  }

  /**
   * Trails: a line off each rear wheel along where it has just been, in the
   * car's lit livery, thinning out in an ordered dither with age. The window
   * grows with speed, so a trail reads as speed.
   */
  private drawTrails(t: number, pv: PixelView, f: Frame): void {
    const steps = 10;
    const ppm = pv.ppm;
    this.index.cars.forEach((info, car) => {
      if (car === this.ghostCar) return;
      const now = poseAt(this.index, car, t);
      if (now.speed < 1.5) return;
      const window = 0.1 + Math.min(0.36, now.speed * 0.0055);
      // The lit step of the livery; a livery too dark for the asphalt trails its rim.
      const colors = this.colors[car]!;
      const color =
        colors.outline !== this.at.ink ? colors.outline : colors.start[1]! + LIVERY_BASE + 1;
      let prev: [number, number, number, number] | null = null;
      for (let k = 0; k <= steps; k++) {
        const ts = Math.max(0, t - (window * k) / steps);
        const p = k === 0 ? now : poseAt(this.index, car, ts);
        const fx = Math.cos(p.heading);
        const fy = Math.sin(p.heading);
        const back = -info.axleRear + 0.3;
        const half = info.trackWidth / 2 - 0.05;
        const lx = (p.x - fx * back + fy * half) * ppm - pv.ox;
        const ly = (p.y - fy * back - fx * half) * ppm - pv.oy;
        const rx = (p.x - fx * back - fy * half) * ppm - pv.ox;
        const ry = (p.y - fy * back + fx * half) * ppm - pv.oy;
        if (prev) {
          const u0 = (k - 1) / steps;
          const u1 = k / steps;
          this.line(f, pv, prev[0], prev[1], lx, ly, u0, u1, color);
          this.line(f, pv, prev[2], prev[3], rx, ry, u0, u1, color);
        }
        prev = [lx, ly, rx, ry];
      }
    });
  }

  private line(
    f: Frame,
    pv: PixelView,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    u0: number,
    u1: number,
    color: number,
  ): void {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let s = 0; s < n; s++) {
      const k = s / n;
      const x = Math.floor(x0 + (x1 - x0) * k);
      const y = Math.floor(y0 + (y1 - y0) * k);
      if (x < 0 || y < 0 || x >= f.w || y >= f.h) continue;
      const u = u0 + (u1 - u0) * k;
      const fade = (1 - u) ** 1.4 * 0.9;
      if (bayer(x + pv.ox, y + pv.oy) < fade) f.px[y * f.w + x] = color;
    }
  }

  /** Smoke and dust as dithered puffs: a lighter core, a darker edge, thinning as they age. */
  private drawSmoke(pv: PixelView, f: Frame): void {
    const p = this.particles;
    const ppm = pv.ppm;
    const at = this.at;
    for (let i = 0; i < p.count; i++) {
      const kind = p.kind[i];
      if (kind === ParticleKind.Spark) continue;
      const cover = puffCover(p.alpha[i] ?? 0);
      // Under a fifth coverage a puff is only scattered dots: leave it out.
      if (cover < PUFF_MIN_COVER) continue;
      const cx = (p.x[i] ?? 0) * ppm - pv.ox;
      const cy = (p.y[i] ?? 0) * ppm - pv.oy;
      const r = Math.max(0.8, (p.a[i] ?? 0) * ppm);
      const x0 = Math.max(0, Math.floor(cx - r));
      const x1 = Math.min(f.w - 1, Math.ceil(cx + r));
      const y0 = Math.max(0, Math.floor(cy - r));
      const y1 = Math.min(f.h - 1, Math.ceil(cy + r));
      const dust = kind === ParticleKind.Dust;
      const r2 = r * r;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const dx = x + 0.5 - cx;
          const dy = y + 0.5 - cy;
          const d2 = (dx * dx + dy * dy) / r2;
          if (d2 > 1) continue;
          // A solid core and a dithered rim only: a puff that is all dither
          // reads as grime on the asphalt, not as smoke.
          const core = d2 < 0.35 && cover > 0.45;
          if (!core && bayer(x + pv.ox, y + pv.oy) >= cover * (1 - d2) * 0.8) continue;
          f.px[y * f.w + x] = dust ? at.dust + (core ? 1 : 0) : at.smoke + (core ? 2 : 1);
        }
      }
    }
  }

  /** Sparks: one-pixel streaks, white-hot when young, then yellow, then orange. */
  private drawSparks(pv: PixelView, f: Frame): void {
    const p = this.particles;
    const ppm = pv.ppm;
    for (let i = 0; i < p.count; i++) {
      if (p.kind[i] !== ParticleKind.Spark) continue;
      const age = p.age[i] ?? 0;
      const color = this.at.spark + (age < 0.3 ? 2 : age < 0.6 ? 1 : 0);
      const x0 = (p.x[i] ?? 0) * ppm - pv.ox;
      const y0 = (p.y[i] ?? 0) * ppm - pv.oy;
      const x1 = (p.a[i] ?? 0) * ppm - pv.ox;
      const y1 = (p.b[i] ?? 0) * ppm - pv.oy;
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
      const alpha = p.alpha[i] ?? 0;
      for (let s = 0; s <= n; s++) {
        const x = Math.floor(x0 + ((x1 - x0) * s) / n);
        const y = Math.floor(y0 + ((y1 - y0) * s) / n);
        if (x < 0 || y < 0 || x >= f.w || y >= f.h) continue;
        if (bayer(x + pv.ox, y + pv.oy) < alpha) f.px[y * f.w + x] = color;
      }
    }
  }

  /** Palette indices to RGBA words. */
  toRgba(f: Frame, out: Uint32Array): void {
    const rgba = this.palette.rgba;
    const n = f.w * f.h;
    for (let i = 0; i < n; i++) out[i] = rgba[f.px[i]!]!;
  }
}
