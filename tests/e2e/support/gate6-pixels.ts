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
    if (a.data[o] !== b.data[o] || a.data[o + 1] !== b.data[o + 1] || a.data[o + 2] !== b.data[o + 2]) {
      differ++;
    }
  }
  return differ / n;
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
    const gt3 = () => (window as unknown as { __gt3: Record<string, (...a: unknown[]) => unknown> }).__gt3;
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
        if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) n++;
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
        for (let y = Math.max(0, Math.floor(cy - reach)); y < Math.min(s.img.height, cy + reach); y++) {
          for (let x = Math.max(0, Math.floor(cx - reach)); x < Math.min(s.img.width, cx + reach); x++) {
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
       * Pixels inside a circle on the track (world metres) that belong to a colour class in
       * frame `a` and did not in frame `b` at the same place on the track, leaving out a box
       * round every car in either frame. Classes: `smoke` is a neutral grey clearly lighter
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
      ) => {
        const A = snaps.get(a)!;
        const B = snaps.get(b)!;
        const z = A.view.zoom;
        const is = (d: Uint8ClampedArray, i: number) => {
          const r = d[i]!;
          const g = d[i + 1]!;
          const bl = d[i + 2]!;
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
  return page.evaluate(
    ([name, list]) => {
      const api = (window as unknown as { __qa: Record<string, (...a: unknown[]) => unknown> }).__qa;
      return api[name as string]!(...(list as unknown[])) as T;
    },
    [fn, args] as const,
  ) as Promise<T>;
}

export interface FrameRead extends ImageStats {
  t: number;
  view: { cx: number; cy: number; zoom: number; width: number; height: number };
  cars: { x: number; y: number; heading: number }[];
}
