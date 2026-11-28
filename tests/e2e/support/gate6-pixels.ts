/**
 * Pixels for the Phase 6 gate, read two ways:
 *
 * - `decodePng`: a Playwright screenshot (what is composited to the screen, DOM overlays
 *   included) decoded here with zlib, so "the screenshot is not blank" is an assertion and not
 *   an impression.
 * - `installReader`: copies the race canvas itself into a 2D canvas inside the page and reads
 *   it back, so "the race canvas renders" is checked on the canvas's own pixels, without the
 *   timing tower, the minimap or the labels that sit above it in the DOM.
 *
 * The reader also holds the small image measurements the checklist tests need (a colour
 * count, a 2x2 block test, a world-aligned comparison of two frames). They run in the page
 * because a 1440x848 frame is 4.9 MB of RGBA and there is no reason to ship it to Node.
 */
import { inflateSync } from 'node:zlib';
import type { Page } from '@playwright/test';

export interface Image {
  width: number;
  height: number;
  /** RGBA, 8 bits a channel. */
  data: Uint8Array;
}

/** Decodes an 8-bit RGB or RGBA, non-interlaced PNG (what Chromium's screenshots are). */
export function decodePng(png: Buffer): Image {
  const signature = '89504e470d0a1a0a';
  if (png.subarray(0, 8).toString('hex') !== signature) throw new Error('not a PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('latin1');
    const body = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const depth = body[8];
      const colour = body[9];
      const interlace = body[12];
      if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) {
        throw new Error(`unsupported PNG: depth ${depth}, colour type ${colour}`);
      }
      channels = colour === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);
  const line = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const start = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels]! : 0;
      const b = prev[x]!;
      const c = x >= channels ? prev[x - channels]! : 0;
      const v = raw[start + x]!;
      let value: number;
      if (filter === 0) value = v;
      else if (filter === 1) value = v + a;
      else if (filter === 2) value = v + b;
      else if (filter === 3) value = v + ((a + b) >> 1);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        value = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else throw new Error(`bad PNG filter ${filter}`);
      line[x] = value & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      out[o] = line[x * channels]!;
      out[o + 1] = line[x * channels + 1]!;
      out[o + 2] = line[x * channels + 2]!;
      out[o + 3] = channels === 4 ? line[x * channels + 3]! : 255;
    }
    prev.set(line);
  }
  return { width, height, data: out };
}

export interface ImageStats {
  width: number;
  height: number;
  /** Distinct RGB colours. */
  colours: number;
  /** Share of the pixels that have the most common colour, 0 to 1. */
  topShare: number;
}

export function imageStats(image: Image): ImageStats {
  const counts = new Map<number, number>();
  const n = image.width * image.height;
  for (let i = 0; i < n; i++) {
    const key = (image.data[i * 4]! << 16) | (image.data[i * 4 + 1]! << 8) | image.data[i * 4 + 2]!;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let top = 0;
  for (const c of counts.values()) if (c > top) top = c;
  return { width: image.width, height: image.height, colours: counts.size, topShare: top / n };
}

/** The share of pixels that differ between two images of the same size, 0 to 1. */
export function differingShare(a: Image, b: Image): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  let differ = 0;
  const n = a.width * a.height;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (
      a.data[o] !== b.data[o] ||
      a.data[o + 1] !== b.data[o + 1] ||
      a.data[o + 2] !== b.data[o + 2]
    ) {
      differ++;
    }
  }
  return differ / n;
}

/** Where two captures of one size differ: how many pixels, and the box that holds them all. */
export function differingBox(
  a: Image,
  b: Image,
): { pixels: number; left: number; top: number; right: number; bottom: number } {
  const box = { pixels: 0, left: a.width, top: a.height, right: -1, bottom: -1 };
  if (a.width !== b.width || a.height !== b.height) return { ...box, pixels: a.width * a.height };
  for (let i = 0; i < a.width * a.height; i++) {
    const o = i * 4;
    if (
      a.data[o] === b.data[o] &&
      a.data[o + 1] === b.data[o + 1] &&
      a.data[o + 2] === b.data[o + 2]
    )
      continue;
    const x = i % a.width;
    const y = Math.floor(i / a.width);
    box.pixels++;
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y);
    box.bottom = Math.max(box.bottom, y);
  }
  return box;
}

// ---------------------------------------------------------------------------------------------
// In the page
// ---------------------------------------------------------------------------------------------

/**
 * Installs `window.__qa` on the page. Everything it reads comes from the canvas with
 * data-testid="race-canvas" that is on screen, and from `window.__gt3.state()` for where the
 * camera is (documented in packages/web/README.md: a world point (x, y) in metres is drawn at
 * ((x - cx) * zoom + width / 2, (y - cy) * zoom + height / 2) in CSS pixels).
 */
export async function installReader(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Snap = {
      img: ImageData;
      view: { cx: number; cy: number; zoom: number; width: number; height: number };
      cars: { x: number; y: number; heading: number }[];
      t: number;
    };
    const w = window as unknown as Record<string, unknown>;
    const gt3 = () =>
      (window as unknown as { __gt3: Record<string, (...a: unknown[]) => unknown> }).__gt3;
    const snaps = new Map<string, Snap>();

    /** The canvas's own pixels, right now. Valid straight after a draw (seek draws at once). */
    const read = (): ImageData => {
      const stages = [...document.querySelectorAll<HTMLCanvasElement>('[data-testid=race-canvas]')];
      const canvas = stages[stages.length - 1]!;
      const copy = document.createElement('canvas');
      copy.width = canvas.width;
      copy.height = canvas.height;
      const ctx = copy.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(canvas, 0, 0);
      return ctx.getImageData(0, 0, canvas.width, canvas.height);
    };
    const key = (d: Uint8ClampedArray, i: number) => (d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!;
    const stats = (img: ImageData) => {
      const counts = new Map<number, number>();
      const n = img.width * img.height;
      for (let i = 0; i < n; i++) {
        const k = key(img.data, i * 4);
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      let top = 0;
      for (const c of counts.values()) if (c > top) top = c;
      return { width: img.width, height: img.height, colours: counts.size, topShare: top / n };
    };
    const differ = (a: ImageData, b: ImageData) => {
      if (a.width !== b.width || a.height !== b.height) return 1;
      let n = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        if (
          a.data[i] !== b.data[i] ||
          a.data[i + 1] !== b.data[i + 1] ||
          a.data[i + 2] !== b.data[i + 2]
        )
          n++;
      }
      return n / (a.width * a.height);
    };
    const snap = (name: string, t?: number): Snap => {
      if (t !== undefined) gt3().seek!(t);
      const img = read();
      const s = gt3().state!() as { t: number; view: Snap['view']; cars: Snap['cars'] };
      const out = { img, view: s.view, cars: s.cars, t: s.t };
      snaps.set(name, out);
      return out;
    };
    const toScreen = (s: Snap, x: number, y: number): [number, number] => [
      (x - s.view.cx) * s.view.zoom + s.view.width / 2,
      (y - s.view.cy) * s.view.zoom + s.view.height / 2,
    ];

    w.__qa = {
      /** Reads the canvas after the next animation frame has been drawn (for playback). */
      nextFrame: (name: string) =>
        new Promise((resolve) => {
          requestAnimationFrame(() => {
            const s = snap(name);
            resolve({ ...stats(s.img), t: s.t });
          });
        }),
      /** Seeks to t (which draws that frame at once) and reads the canvas. */
      at: (name: string, t: number) => {
        const s = snap(name, t);
        return { ...stats(s.img), t: s.t, view: s.view, cars: s.cars };
      },
      /** Reads the canvas as it is, without seeking (after a draw in the same task). */
      now: (name: string) => {
        const s = snap(name);
        return { ...stats(s.img), t: s.t, view: s.view, cars: s.cars };
      },
      differ: (a: string, b: string) => differ(snaps.get(a)!.img, snaps.get(b)!.img),
      /**
       * Is the frame made of 2x2 blocks of one colour? For each of the four possible grid
       * phases, the number of 2x2 cells whose four pixels are not all the same colour.
       */
      blocks: (name: string) => {
        const img = snaps.get(name)!.img;
        const out: { ox: number; oy: number; cells: number; mixed: number }[] = [];
        for (const ox of [0, 1]) {
          for (const oy of [0, 1]) {
            let cells = 0;
            let mixed = 0;
            for (let y = oy; y + 1 < img.height; y += 2) {
              for (let x = ox; x + 1 < img.width; x += 2) {
                cells++;
                const i = (y * img.width + x) * 4;
                const k = key(img.data, i);
                if (
                  key(img.data, i + 4) !== k ||
                  key(img.data, i + img.width * 4) !== k ||
                  key(img.data, i + img.width * 4 + 4) !== k
                ) {
                  mixed++;
                }
              }
            }
            out.push({ ox, oy, cells, mixed });
          }
        }
        return out;
      },
      /** The colour at a world point, as [r, g, b], or null when it is off the canvas. */
      colourAt: (name: string, x: number, y: number) => {
        const s = snaps.get(name)!;
        const [sx, sy] = toScreen(s, x, y);
        const px = Math.round(sx);
        const py = Math.round(sy);
        if (px < 0 || py < 0 || px >= s.img.width || py >= s.img.height) return null;
        const i = (py * s.img.width + px) * 4;
        return [s.img.data[i], s.img.data[i + 1], s.img.data[i + 2]];
      },
      /**
       * Colours in a rectangle fixed to a car: `ahead` and `behind` metres along its heading
       * from its centre, `side` metres either way across. Returns each colour with its count
       * and, per colour, the furthest it reaches behind the centre.
       */
      aroundCar: (name: string, car: number, ahead: number, behind: number, side: number) => {
        const s = snaps.get(name)!;
        const c = s.cars[car]!;
        const z = s.view.zoom;
        const [cx, cy] = toScreen(s, c.x, c.y);
        const cos = Math.cos(c.heading);
        const sin = Math.sin(c.heading);
        const reach = Math.ceil((Math.max(ahead, behind) + side) * z);
        const colours = new Map<number, { n: number; back: number; fwd: number }>();
        for (
          let y = Math.max(0, Math.floor(cy - reach));
          y < Math.min(s.img.height, cy + reach);
          y++
        ) {
          for (
            let x = Math.max(0, Math.floor(cx - reach));
            x < Math.min(s.img.width, cx + reach);
            x++
          ) {
            const dx = (x + 0.5 - cx) / z;
            const dy = (y + 0.5 - cy) / z;
            const along = dx * cos + dy * sin;
            const across = -dx * sin + dy * cos;
            if (along > ahead || along < -behind || Math.abs(across) > side) continue;
            const k = key(s.img.data, (y * s.img.width + x) * 4);
            const e = colours.get(k) ?? { n: 0, back: 0, fwd: 0 };
            e.n++;
            if (-along > e.back) e.back = -along;
            if (along > e.fwd) e.fwd = along;
            colours.set(k, e);
          }
        }
        return [...colours.entries()].map(([k, e]) => ({
          rgb: [k >> 16, (k >> 8) & 255, k & 255],
          n: e.n,
          back: e.back,
          fwd: e.fwd,
        }));
      },
      /**
       * What the frame shows at each distance from the track's centreline. Every fourth
       * pixel each way is classed by colour (asphalt: dark neutral grey; rubber: darker
       * than asphalt; grass: green; kerb: red; paint: near white; gravel: tan; object:
       * anything else) and counted in a band: `track` (inside the edge by half a metre or
       * more), `edge` (from a metre inside the edge to 2.5 m outside), `runoff` (from there
       * to 15 m outside) and `beyond`. Pixels within `carMargin` metres of a car are left
       * out.
       */
      surface: (
        name: string,
        centerline: [number, number][],
        halfWidth: number,
        carMargin: number,
      ) => {
        const s = snaps.get(name)!;
        const z = s.view.zoom;
        const cell = 16;
        const grid = new Map<string, [number, number][]>();
        for (const p of centerline) {
          const k = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`;
          const list = grid.get(k);
          if (list) list.push(p);
          else grid.set(k, [p]);
        }
        const distance = (x: number, y: number) => {
          const gx = Math.floor(x / cell);
          const gy = Math.floor(y / cell);
          let best = Infinity;
          for (let ring = 0; ring <= 3; ring++) {
            for (let ix = gx - ring; ix <= gx + ring; ix++) {
              for (let iy = gy - ring; iy <= gy + ring; iy++) {
                if (Math.max(Math.abs(ix - gx), Math.abs(iy - gy)) !== ring) continue;
                for (const p of grid.get(`${ix},${iy}`) ?? []) {
                  const d = Math.hypot(p[0] - x, p[1] - y);
                  if (d < best) best = d;
                }
              }
            }
            if (best < ring * cell) break;
          }
          return best;
        };
        const classOf = (r: number, g: number, b: number) => {
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          if (g >= r + 8 && g >= b + 8) return 'grass';
          if (r >= 0x8c && g <= r * 0.6 && b <= r * 0.6) return 'kerb';
          if (max - min <= 14 && min >= 0xa8) return 'paint';
          if (max - min <= 14 && max <= 0x26) return 'rubber';
          if (max - min <= 14 && max <= 0x48) return 'asphalt';
          if (r >= g && r >= b + 10 && max >= 0x38 && max <= 0xa0 && g >= r * 0.7) return 'gravel';
          return 'object';
        };
        const bands: Record<string, Record<string, number>> = {
          track: {},
          edge: {},
          runoff: {},
          beyond: {},
        };
        for (let py = 0; py < s.img.height; py += 4) {
          for (let px = 0; px < s.img.width; px += 4) {
            const x = (px - s.view.width / 2) / z + s.view.cx;
            const y = (py - s.view.height / 2) / z + s.view.cy;
            if (s.cars.some((c) => Math.hypot(c.x - x, c.y - y) < carMargin)) continue;
            const d = distance(x, y);
            const band =
              d <= halfWidth - 1
                ? 'track'
                : d <= halfWidth + 2.5
                  ? 'edge'
                  : d <= halfWidth + 15
                    ? 'runoff'
                    : 'beyond';
            const i = (py * s.img.width + px) * 4;
            const cls = classOf(s.img.data[i]!, s.img.data[i + 1]!, s.img.data[i + 2]!);
            const counts = bands[band === 'track' && d > halfWidth - 0.5 ? 'edge' : band]!;
            counts[cls] = (counts[cls] ?? 0) + 1;
          }
        }
        return bands;
      },
      /**
       * A close-up of the canvas's own pixels (no DOM overlay): the square of `radius` metres
       * round a point on the track in each of the named frames, side by side in the order
       * given, enlarged `scale` times without smoothing. Returns a PNG data URL.
       */
      closeup: (names: string[], x: number, y: number, radius: number, scale: number) => {
        const first = snaps.get(names[0]!)!;
        const size = Math.round(2 * radius * first.view.zoom);
        const out = document.createElement('canvas');
        const gap = 4;
        out.width = names.length * size * scale + (names.length - 1) * gap;
        out.height = size * scale;
        const ctx = out.getContext('2d')!;
        ctx.imageSmoothingEnabled = false;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, out.width, out.height);
        names.forEach((name, i) => {
          const s = snaps.get(name)!;
          const [sx, sy] = toScreen(s, x, y);
          const tile = document.createElement('canvas');
          tile.width = s.img.width;
          tile.height = s.img.height;
          tile.getContext('2d')!.putImageData(s.img, 0, 0);
          ctx.drawImage(
            tile,
            Math.round(sx - size / 2),
            Math.round(sy - size / 2),
            size,
            size,
            i * (size * scale + gap),
            0,
            size * scale,
            size * scale,
          );
        });
        return out.toDataURL('image/png');
      },
      /**
       * For each point of a path on the track (world metres), whether a pixel of one of the
       * given colours ("r,g,b") lies within `radius` metres of it. Used to follow a car's
       * trail back along where the replay says the car has just been.
       */
      alongPath: (name: string, points: [number, number][], radius: number, colours: string[]) => {
        const s = snaps.get(name)!;
        const z = s.view.zoom;
        const wanted = new Set(colours);
        return points.map(([x, y]) => {
          const [sx, sy] = toScreen(s, x, y);
          const r = Math.ceil(radius * z);
          for (let py = Math.floor(sy - r); py <= sy + r; py++) {
            for (let px = Math.floor(sx - r); px <= sx + r; px++) {
              if (px < 0 || py < 0 || px >= s.img.width || py >= s.img.height) continue;
              if (Math.hypot(px - sx, py - sy) > r) continue;
              const i = (py * s.img.width + px) * 4;
              if (wanted.has(`${s.img.data[i]},${s.img.data[i + 1]},${s.img.data[i + 2]}`))
                return true;
            }
          }
          return false;
        });
      },
      /**
       * A car's outline measured from the frame, in metres in the car's own axes. Looks at
       * the box `reach` metres ahead of and behind the car's centre and `half` metres to each
       * side, in slices of 0.125 m (one art pixel at the close camera) along the car. A slice
       * is part of the body when it has an unbroken run of cells that are not road wider
       * than `minWidth` metres: that leaves out the two thin trail lines behind the rear
       * wheels. Returns the body's length, its greatest width, how far the nose and the tail
       * are from the centre, the width of each slice from tail to nose, the colours of the
       * body with their pixel counts, and the body's cells slice by slice from the tail.
       */
      outline: (
        name: string,
        car: number,
        reach: number,
        minWidth: number,
        emptyName?: string,
        half = 1.8,
      ) => {
        const s = snaps.get(name)!;
        // With `emptyName`: a second frame in which the same piece of road is empty. A cell
        // is then car when it is not plain asphalt, not a painted line, and the empty frame
        // does not show the same colour at that place on the track, within two device
        // pixels. So a tire mark under the car is not taken for the car, and a black tire on
        // asphalt or a dark splitter is.
        const empty = emptyName ? snaps.get(emptyName)! : null;
        const inEmpty = (x: number, y: number, k: number) => {
          if (!empty) return false;
          const [ex, ey] = toScreen(empty, x, y);
          for (let oy = -2; oy <= 2; oy++) {
            for (let ox = -2; ox <= 2; ox++) {
              const qx = Math.round(ex) + ox;
              const qy = Math.round(ey) + oy;
              if (qx < 0 || qy < 0 || qx >= empty.img.width || qy >= empty.img.height) continue;
              if (key(empty.img.data, (qy * empty.img.width + qx) * 4) === k) return true;
            }
          }
          return false;
        };
        // Painted lines (the grid slot's bracket, the start line) are two light greys,
        // dithered in a pattern that is not fixed to the track, and the cars lay rubber over
        // them at the start, so the empty frame cannot be relied on to show the same shade
        // at the same place. They are taken as road by their colour instead: a neutral grey
        // between 0xa8 and 0xe0. A car's own white is brighter than that.
        const isPaint = (r: number, g: number, b: number) => {
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          return max - min <= 14 && min >= 0xa8 && max <= 0xe0;
        };
        const c = s.cars[car]!;
        const z = s.view.zoom;
        const [cx, cy] = toScreen(s, c.x, c.y);
        const cos = Math.cos(c.heading);
        const sin = Math.sin(c.heading);
        const step = 0.125;
        const slices = Math.round((2 * reach) / step);
        const across = Math.round((2 * half) / step);
        const widths: number[] = [];
        const solid: boolean[] = [];
        const cells: number[][] = [];
        const isRoad = (r: number, g: number, b: number) => {
          const max = Math.max(r, g, b);
          return max - Math.min(r, g, b) <= 14 && max <= 0x48;
        };
        for (let i = 0; i < slices; i++) {
          const along = -reach + (i + 0.5) * step;
          let n = 0;
          const row: number[] = [];
          for (let j = 0; j < across; j++) {
            const side = -half + (j + 0.5) * step;
            const px = Math.floor(cx + (along * cos - side * sin) * z);
            const py = Math.floor(cy + (along * sin + side * cos) * z);
            if (px < 0 || py < 0 || px >= s.img.width || py >= s.img.height) {
              row.push(-1);
              continue;
            }
            const o = (py * s.img.width + px) * 4;
            const r = s.img.data[o]!;
            const g = s.img.data[o + 1]!;
            const b = s.img.data[o + 2]!;
            const k = (r << 16) | (g << 8) | b;
            const road = empty
              ? (isRoad(r, g, b) && Math.max(r, g, b) > 0x26) ||
                isPaint(r, g, b) ||
                inEmpty(c.x + along * cos - side * sin, c.y + along * sin + side * cos, k)
              : isRoad(r, g, b);
            if (road) row.push(-1);
            else {
              row.push((r << 16) | (g << 8) | b);
              n++;
            }
          }
          // The slice's width is the span from its first car cell to its last; it is part
          // of the body when it has an unbroken run of car cells wider than `minWidth`.
          let run = 0;
          let longest = 0;
          for (const k of row) {
            run = k >= 0 ? run + 1 : 0;
            if (run > longest) longest = run;
          }
          const firstCell = row.findIndex((k) => k >= 0);
          const lastCell = row.length - 1 - [...row].reverse().findIndex((k) => k >= 0);
          widths.push(n === 0 ? 0 : (lastCell - firstCell + 1) * step);
          solid.push(longest * step > minWidth);
          cells.push(row);
        }
        const body = solid;
        const first = body.indexOf(true);
        const last = body.lastIndexOf(true);
        const colours = new Map<number, number>();
        for (let i = first; i >= 0 && i <= last; i++) {
          for (const k of cells[i]!) if (k >= 0) colours.set(k, (colours.get(k) ?? 0) + 1);
        }
        return {
          length: first < 0 ? 0 : (last - first + 1) * step,
          width: first < 0 ? 0 : Math.max(...widths.slice(first, last + 1)),
          tail: first < 0 ? 0 : reach - first * step,
          nose: first < 0 ? 0 : (last + 1) * step - reach,
          widths: widths.map((w) => +w.toFixed(3)),
          colours: [...colours.entries()]
            .sort((p, q) => q[1] - p[1])
            .map(([k, n]) => ({ rgb: [k >> 16, (k >> 8) & 255, k & 255], n })),
          cells: first < 0 ? [] : cells.slice(first, last + 1),
        };
      },
      /**
       * Pixels inside a circle on the track (world metres) that belong to a colour class in
       * frame `a` and did not in frame `b` at the same place on the track, leaving out a
       * circle of `carMargin` metres round every car in either frame. Classes: `smoke` is a neutral grey clearly lighter
       * than asphalt; `spark` is a bright warm yellow or orange; `dark` is darker than the
       * asphalt's own two shades (rubber laid on the track).
       */
      newPixels: (
        a: string,
        b: string,
        cls: 'smoke' | 'spark' | 'dark',
        x: number,
        y: number,
        radius: number,
        carMargin: number,
        exclude: string[] = [],
      ) => {
        const A = snaps.get(a)!;
        const B = snaps.get(b)!;
        const z = A.view.zoom;
        // Colours never counted ("r,g,b"): the cars' own, when the cars are not masked out.
        const never = new Set(exclude);
        const is = (d: Uint8ClampedArray, i: number) => {
          const r = d[i]!;
          const g = d[i + 1]!;
          const bl = d[i + 2]!;
          if (never.size && never.has(`${r},${g},${bl}`)) return false;
          const max = Math.max(r, g, bl);
          const min = Math.min(r, g, bl);
          if (cls === 'smoke') return max - min <= 10 && min >= 0x50 && max <= 0xe0;
          if (cls === 'spark') return r >= 0xd0 && g >= 0x90 && r - bl >= 0x28;
          return max <= 0x26 && max - min <= 12;
        };
        const nearCar = (s: Snap, px: number, py: number) =>
          s.cars.some((c) => {
            const [sx, sy] = toScreen(s, c.x, c.y);
            return Math.hypot(px - sx, py - sy) < carMargin * z;
          });
        const [ax, ay] = toScreen(A, x, y);
        const [bx, by] = toScreen(B, x, y);
        const dx = Math.round(bx - ax);
        const dy = Math.round(by - ay);
        const r = Math.ceil(radius * z);
        let looked = 0;
        let inA = 0;
        let fresh = 0;
        for (let py = Math.floor(ay - r); py <= ay + r; py++) {
          for (let px = Math.floor(ax - r); px <= ax + r; px++) {
            if (Math.hypot(px - ax, py - ay) > r) continue;
            const qx = px + dx;
            const qy = py + dy;
            if (px < 0 || py < 0 || px >= A.img.width || py >= A.img.height) continue;
            if (qx < 0 || qy < 0 || qx >= B.img.width || qy >= B.img.height) continue;
            if (nearCar(A, px, py) || nearCar(B, qx, qy)) continue;
            looked++;
            if (!is(A.img.data, (py * A.img.width + px) * 4)) continue;
            inA++;
            // One device pixel of slack either way: the two frames' art grids can be a
            // device pixel out of phase.
            let wasThere = false;
            for (let oy = -2; oy <= 2 && !wasThere; oy++) {
              for (let ox = -2; ox <= 2 && !wasThere; ox++) {
                const ex = qx + ox;
                const ey = qy + oy;
                if (ex < 0 || ey < 0 || ex >= B.img.width || ey >= B.img.height) continue;
                if (is(B.img.data, (ey * B.img.width + ex) * 4)) wasThere = true;
              }
            }
            if (!wasThere) fresh++;
          }
        }
        return { looked, inA, fresh };
      },
    };
  });
}

/** Calls a function of `window.__qa` in the page. */
export function qa<T>(page: Page, fn: string, ...args: unknown[]): Promise<T> {
  return page.evaluate<T, [string, unknown[]]>(
    ([name, list]) => {
      const api = (window as unknown as { __qa: Record<string, (...a: unknown[]) => unknown> })
        .__qa;
      return api[name]!(...list) as T;
    },
    [fn, args],
  );
}

export interface FrameRead extends ImageStats {
  t: number;
  view: { cx: number; cy: number; zoom: number; width: number; height: number };
  cars: { x: number; y: number; heading: number }[];
}
