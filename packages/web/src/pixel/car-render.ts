/** One car facing right, with its stage shadow, into RGBA art pixels. Its origin lands on (cx, cy). */
import type { Design } from '@gt3/shared';
import { gtModel, primaryOf, type GtModel } from '../race/car-art';
import { liveryRim } from '../lib/palette';
import { buildMaster, carColors, CarScratch, drawCar, placeCar, type Frame } from './car-sprite';
import { buildStagePalette } from './palette';

/** The palette stays well under this index. */
const CLEAR = 255;

export interface CarPixels {
  w: number;
  h: number;
  /** 0 where nothing is drawn. */
  rgba: Uint32Array;
  /** The car and its outline, not its shadow. */
  body: Uint8Array;
  model: GtModel;
  ppm: number;
  ox: number;
  oy: number;
}

export function renderCarPixels(
  design: Design,
  w: number,
  h: number,
  ppm: number,
  cx = w / 2,
  cy = h / 2,
): CarPixels {
  const { palette, at } = buildStagePalette();
  const pal = palette.clone();
  const colors = carColors(pal, at, design, liveryRim(primaryOf(design)));
  const model = gtModel(design);
  const master = buildMaster(model, ppm, 2);
  const sc = new CarScratch();
  const f: Frame = { w, h, px: new Uint8Array(w * h).fill(CLEAR) };
  const placed = placeCar(master, cx, cy, 0, sc);
  const body = new Uint8Array(w * h);
  const off = ppm >= 10 ? 2 : 1;
  const size = sc.size;
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      if (!sc.mat[j * size + i]) continue;
      const x = placed.ox - placed.r - 1 + i;
      const y = placed.oy - placed.r - 1 + j;
      if (x >= 0 && y >= 0 && x < w && y < h) body[y * w + x] = 1;
      const sx = x + off;
      const sy = y + off;
      if (sx >= 0 && sy >= 0 && sx < w && sy < h) f.px[sy * w + sx] = at.ink;
    }
  drawCar(f, pal, colors, sc, placed);
  const rgba = new Uint32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const v = f.px[i]!;
    rgba[i] = v === CLEAR ? 0 : pal.rgba[v]!;
  }
  const car = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!rgba[i]) continue;
      if (
        body[i] ||
        (x > 0 && body[i - 1]) ||
        (x < w - 1 && body[i + 1]) ||
        (y > 0 && body[i - w]) ||
        (y < h - 1 && body[i + w])
      )
        car[i] = 1;
    }
  return { w, h, rgba, body: car, model, ppm, ox: placed.ox, oy: placed.oy };
}
