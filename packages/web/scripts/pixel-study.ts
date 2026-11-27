/**
 * Pixel-art studies: draws the fixture cars and a patch of the fixture track
 * with the stage's own rasterizer and writes PNGs (each art pixel 2x2, the
 * stage's pixel size at 1x), for looking at the art outside the browser.
 * usage: tsx scripts/pixel-study.ts <outDir> [day]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { Design, Replay, TrackGeometry } from '@paddock/shared';
import { gtModel } from '../src/race/car-art';
import { liveryRim } from '../src/lib/palette';
import {
  buildMaster,
  carColors,
  CarScratch,
  drawCar,
  drawCarShadow,
  placeCar,
  type Frame,
} from '../src/pixel/car-sprite';
import { buildStagePalette, DAY_RAMPS, STAGE_RAMPS, type Palette } from '../src/pixel/palette';
import { rasterTile, TILE, TrackArt } from '../src/pixel/track-art';

const out = process.argv[2] ?? '../../.tmp/web-screens/round9/study';
const theme = process.argv[3] === 'day' ? 'day' : 'night';
mkdirSync(out, { recursive: true });
const root = join(import.meta.dirname, '..');
const replay = JSON.parse(
  readFileSync(join(root, 'fixtures', 'race-8.replay.json'), 'utf8'),
) as Replay;
const track: TrackGeometry = replay.track;

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function png(f: Frame, pal: Palette, scale: number): Buffer {
  const W = f.w * scale;
  const H = f.h * scale;
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0;
    for (let x = 0; x < W; x++) {
      const c = pal.rgba[f.px[Math.floor(y / scale) * f.w + Math.floor(x / scale)]!]!;
      const o = y * (W * 3 + 1) + 1 + x * 3;
      raw[o] = c & 255;
      raw[o + 1] = (c >>> 8) & 255;
      raw[o + 2] = (c >>> 16) & 255;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const { palette: base, at } = buildStagePalette(theme === 'day' ? DAY_RAMPS : STAGE_RAMPS);
const pal = base.clone();
const grid = replay.cars.map((_, c) => ({
  x: (replay.frames[c]![0] ?? 0) / 100,
  y: (replay.frames[c]![1] ?? 0) / 100,
}));
const art = new TrackArt(track, pal, at, { grid });

/** A patch of the venue at ppm, centered on world (cx, cy). */
function venue(ppm: number, cx: number, cy: number, w: number, h: number): Frame {
  const f: Frame = { w, h, px: new Uint8Array(w * h) };
  const ox = Math.floor(cx * ppm - w / 2);
  const oy = Math.floor(cy * ppm - h / 2);
  const tiles = new Map<string, Uint8Array>();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = ox + x;
      const py = oy + y;
      const tx = Math.floor(px / TILE);
      const ty = Math.floor(py / TILE);
      const key = `${tx},${ty}`;
      let t = tiles.get(key);
      if (!t) {
        t = rasterTile(art, pal, ppm, tx, ty);
        tiles.set(key, t);
      }
      f.px[y * w + x] = t[(py - ty * TILE) * TILE + (px - tx * TILE)]!;
    }
  }
  return Object.assign(f, { ox, oy });
}

const sc = new CarScratch();
const cars = replay.cars as {
  design: Design;
  body?: { front_m: number; rear_m: number; width_m: number };
}[];

// 1. The grid at the start, canvas zoom (8 px/m), with the cars on it.
{
  const ppm = 8;
  const f = venue(ppm, -14, 0, 420, 200) as Frame & { ox: number; oy: number };
  const placed = cars.map((c, i) => {
    const m = buildMaster(gtModel(c.design, c.body), ppm);
    const x = (replay.frames[i]![0] ?? 0) / 100;
    const y = (replay.frames[i]![1] ?? 0) / 100;
    const hd = (replay.frames[i]![2] ?? 0) / 1000;
    return { m, p: placeCar(m, x * ppm - f.ox, y * ppm - f.oy, hd, sc), c };
  });
  for (const { m, c } of placed) {
    const i = cars.indexOf(c);
    const x = (replay.frames[i]![0] ?? 0) / 100;
    const y = (replay.frames[i]![1] ?? 0) / 100;
    const p = placeCar(m, x * ppm - f.ox, y * ppm - f.oy, (replay.frames[i]![2] ?? 0) / 1000, sc);
    drawCarShadow(f, pal, sc, p, 1);
  }
  for (const { m, c } of placed) {
    const i = cars.indexOf(c);
    const x = (replay.frames[i]![0] ?? 0) / 100;
    const y = (replay.frames[i]![1] ?? 0) / 100;
    const p = placeCar(m, x * ppm - f.ox, y * ppm - f.oy, (replay.frames[i]![2] ?? 0) / 1000, sc);
    drawCar(
      f,
      pal,
      carColors(pal, at, c.design, liveryRim(c.design.cosmetic?.primary_color ?? '#fff')),
      sc,
      p,
    );
  }
  writeFileSync(join(out, `${theme}-grid.png`), png(f, pal, 2));
}

// 2. Every car at every eighth of a turn, canvas zoom, on asphalt; study A lit and outlined, B flat.
for (const flat of [false, true]) {
  const ppm = 8;
  const cell = 52;
  const f: Frame = {
    w: cell * 8,
    h: cell * cars.length,
    px: new Uint8Array(cell * 8 * cell * cars.length),
  };
  f.px.fill(at.asphalt + 3);
  cars.forEach((c, row) => {
    const m = buildMaster(gtModel(c.design, c.body), ppm);
    const colors = carColors(
      pal,
      at,
      c.design,
      liveryRim(c.design.cosmetic?.primary_color ?? '#fff'),
    );
    for (let k = 0; k < 8; k++) {
      const p = placeCar(
        m,
        k * cell + cell / 2,
        row * cell + cell / 2,
        (k * Math.PI) / 4 + 0.2,
        sc,
      );
      drawCarShadow(f, pal, sc, p, 1);
      drawCar(f, pal, colors, sc, p, { flat });
    }
  });
  writeFileSync(join(out, `${theme}-turns${flat ? '-flat' : ''}.png`), png(f, pal, 2));
}

// 3. Garage size: each car facing right at 28 px/m, on the sunk ground.
{
  const ppm = 28;
  const cw = 150;
  const ch = 70;
  const f: Frame = { w: cw * 4, h: ch * 2, px: new Uint8Array(cw * 4 * ch * 2) };
  f.px.fill(at.ground);
  cars.forEach((c, i) => {
    const m = buildMaster(gtModel(c.design), ppm);
    const colors = carColors(
      pal,
      at,
      c.design,
      liveryRim(c.design.cosmetic?.primary_color ?? '#fff'),
    );
    const p = placeCar(m, (i % 4) * cw + cw / 2, Math.floor(i / 4) * ch + ch / 2, 0, sc);
    drawCarShadow(f, pal, sc, p, 2);
    drawCar(f, pal, colors, sc, p);
  });
  writeFileSync(join(out, `${theme}-garage.png`), png(f, pal, 2));
  f.px.fill(at.ground);
  cars.forEach((c, i) => {
    const m = buildMaster(gtModel(c.design), ppm);
    const colors = carColors(
      pal,
      at,
      c.design,
      liveryRim(c.design.cosmetic?.primary_color ?? '#fff'),
    );
    const p = placeCar(m, (i % 4) * cw + cw / 2, Math.floor(i / 4) * ch + ch / 2, 0, sc);
    drawCarShadow(f, pal, sc, p, 2);
    drawCar(f, pal, colors, sc, p, { flat: true });
  });
  writeFileSync(join(out, `${theme}-garage-flat.png`), png(f, pal, 2));
}

// 4. The venue: T1's exit and T2 at broadcast zoom, the whole lap at track zoom.
{
  const c = track.centerline[Math.round(600 / track.ds_m)]!;
  writeFileSync(join(out, `${theme}-corner.png`), png(venue(8, c[0], c[1], 360, 220), pal, 2));
  const s = track.centerline[Math.round(10 / track.ds_m)]!;
  writeFileSync(
    join(out, `${theme}-straight.png`),
    png(venue(8, s[0] - 40, s[1] - 20, 360, 220), pal, 2),
  );
  const b = track.bounds;
  writeFileSync(
    join(out, `${theme}-lap.png`),
    png(venue(1.1, (b.min_x + b.max_x) / 2, (b.min_y + b.max_y) / 2, 600, 400), pal, 2),
  );
}
console.log('wrote', out, 'palette entries', pal.count);
