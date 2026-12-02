/**
 * The stage draws palette indices into a byte buffer, so a pixel can only be a palette color.
 * Ramps run dark to light; shading steps along a ramp, so lighting never invents a color.
 */
import {
  hexToRgb,
  oklchToRgb,
  packRgba,
  rgbToHex,
  rgbToOklch,
  shiftHue,
  type Oklch,
} from './color';

const k = (l: number, c: number, h: number): Oklch => ({ l, c, h });

export type RampSpec = readonly Oklch[];

/** Night circuit on the page's own graphite, so the venue falls off into the stage. */
export const STAGE_RAMPS = {
  ground: [k(0.155, 0.004, 165), k(0.185, 0.006, 160)],
  grass: [k(0.215, 0.03, 152), k(0.25, 0.038, 150), k(0.285, 0.045, 148), k(0.31, 0.05, 146)],
  /** Cast shadow, heavy rubber, rubber, the surface, aggregate, a lifted section. */
  asphalt: [
    k(0.2, 0.005, 165),
    k(0.235, 0.005, 165),
    k(0.265, 0.005, 165),
    k(0.3, 0.006, 165),
    k(0.325, 0.006, 165),
    k(0.36, 0.007, 165),
  ],
  /** Held below a bright livery. */
  paint: [k(0.6, 0.006, 165), k(0.78, 0.006, 165), k(0.86, 0.006, 165)],
  kerb: [k(0.38, 0.11, 25), k(0.5, 0.15, 26), k(0.58, 0.15, 30)],
  gravel: [k(0.33, 0.016, 75), k(0.38, 0.02, 78), k(0.43, 0.024, 80), k(0.48, 0.026, 82)],
  rubber: [k(0.13, 0.004, 250), k(0.18, 0.005, 250), k(0.25, 0.006, 250), k(0.34, 0.006, 250)],
  steel: [k(0.36, 0.008, 240), k(0.5, 0.008, 240), k(0.64, 0.006, 240)],
  /** The venue's only orange. */
  marshal: [k(0.55, 0.13, 52), k(0.68, 0.15, 56), k(0.77, 0.15, 60)],
  crowd: [
    k(0.25, 0.012, 250),
    k(0.3, 0.025, 30),
    k(0.31, 0.02, 220),
    k(0.33, 0.018, 80),
    k(0.35, 0.006, 165),
  ],
  glass: [k(0.15, 0.012, 250), k(0.21, 0.018, 245), k(0.3, 0.022, 240), k(0.52, 0.02, 235)],
  /** Head lamp, its lit core, then the tail lamp's two steps. */
  lamp: [k(0.84, 0.05, 95), k(0.95, 0.04, 100), k(0.5, 0.17, 25), k(0.62, 0.18, 28)],
  smoke: [k(0.5, 0.004, 165), k(0.62, 0.004, 165), k(0.74, 0.003, 165)],
  dust: [k(0.45, 0.035, 75), k(0.55, 0.04, 78)],
  spark: [k(0.72, 0.17, 55), k(0.88, 0.14, 88), k(0.97, 0.05, 100)],
  ink: [k(0.11, 0.004, 165), k(0.17, 0.004, 165)],
  ghost: [k(0.88, 0.02, 175)],
} as const satisfies Record<string, RampSpec>;

/** An unused daylight variant, kept as data so it can be redrawn. */
export const DAY_RAMPS: { [K in keyof typeof STAGE_RAMPS]: RampSpec } = {
  ...STAGE_RAMPS,
  ground: [k(0.4, 0.06, 140), k(0.44, 0.07, 140)],
  grass: [k(0.46, 0.08, 140), k(0.52, 0.1, 138), k(0.56, 0.11, 136), k(0.6, 0.11, 132)],
  asphalt: [
    k(0.4, 0.004, 250),
    k(0.45, 0.004, 250),
    k(0.5, 0.004, 250),
    k(0.55, 0.004, 250),
    k(0.58, 0.004, 250),
    k(0.63, 0.004, 250),
  ],
  paint: [k(0.8, 0.004, 250), k(0.93, 0.003, 250), k(0.98, 0.002, 250)],
  gravel: [k(0.62, 0.04, 80), k(0.68, 0.045, 82), k(0.73, 0.045, 84), k(0.78, 0.04, 86)],
};

export type StageRamps = { [K in keyof typeof STAGE_RAMPS]: RampSpec };
export type RampName = keyof typeof STAGE_RAMPS;

/** Indices are bytes. */
export const PALETTE_MAX = 256;

export class Palette {
  /** Little-endian RGBA words. */
  readonly rgba = new Uint32Array(PALETTE_MAX);
  readonly hex: string[] = [];
  /** One step along the color's ramp, clamped at its ends. */
  readonly darker = new Uint8Array(PALETTE_MAX);
  readonly lighter = new Uint8Array(PALETTE_MAX);
  /** The ramp's darkest step. */
  readonly shadow = new Uint8Array(PALETTE_MAX);
  readonly ramps = new Map<string, { start: number; length: number }>();
  count = 0;

  add(name: string, rgbs: readonly (readonly [number, number, number])[]): number {
    if (this.count + rgbs.length > PALETTE_MAX) throw new Error('stage palette is full');
    const start = this.count;
    rgbs.forEach((rgb, i) => {
      const at = start + i;
      this.rgba[at] = packRgba(rgb);
      this.hex[at] = rgbToHex(rgb);
      this.darker[at] = start + Math.max(0, i - 1);
      this.lighter[at] = start + Math.min(rgbs.length - 1, i + 1);
      this.shadow[at] = start;
    });
    this.count += rgbs.length;
    this.ramps.set(name, { start, length: rgbs.length });
    return start;
  }

  ramp(name: string): { start: number; length: number } {
    const r = this.ramps.get(name);
    if (!r) throw new Error(`no ramp ${name}`);
    return r;
  }

  clone(): Palette {
    const p = new Palette();
    p.rgba.set(this.rgba);
    p.darker.set(this.darker);
    p.lighter.set(this.lighter);
    p.shadow.set(this.shadow);
    p.hex.push(...this.hex);
    for (const [n, r] of this.ramps) p.ramps.set(n, { ...r });
    p.count = this.count;
    return p;
  }
}

export type StageIndex = { [K in RampName]: number };

export function buildStagePalette(ramps: StageRamps = STAGE_RAMPS): {
  palette: Palette;
  at: StageIndex;
} {
  const palette = new Palette();
  const at = {} as StageIndex;
  for (const name of Object.keys(ramps) as RampName[]) {
    at[name] = palette.add(
      name,
      ramps[name].map((c) => oklchToRgb(c)),
    );
  }
  return { palette, at };
}

/** Shadow, shade, the entry's own color, lit. */
export const LIVERY_STEPS = 4;
export const LIVERY_BASE = 2;

/**
 * The base step is the entry's color exactly, so stage, tower and garage agree. Shades cool
 * toward blue and the lit step warms toward yellow instead of mixing in black and white.
 */
export function liveryRamp(hex: string): [number, number, number][] {
  const base = hexToRgb(hex);
  const c = rgbToOklch(base);
  const light = c.l > 0.9;
  const step = (dl: number, dc: number, toward: number, by: number) =>
    oklchToRgb({
      l: Math.min(0.97, Math.max(0.08, c.l + dl)),
      c: c.c * dc,
      h: c.c < 0.02 ? c.h : shiftHue(c.h, toward, by),
    });
  return [
    step(light ? -0.3 : -0.22, 0.8, 265, 14),
    step(light ? -0.14 : -0.1, 0.92, 265, 7),
    base,
    step(light ? 0.03 : 0.085, 0.88, 95, 9),
  ];
}

/**
 * Outline colors, shadow side then lit side, dark and cool in the car's own hue rather than
 * black. The shadow side stays below the asphalt's lightness so it still closes the shape.
 */
export function liveryEdge(hex: string): [[number, number, number], [number, number, number]] {
  const c = rgbToOklch(hexToRgb(hex));
  const h = c.c < 0.02 ? c.h : shiftHue(c.h, 265, 18);
  return [
    oklchToRgb({ l: Math.min(0.24, Math.max(0.13, c.l - 0.42)), c: Math.min(c.c * 0.7, 0.08), h }),
    oklchToRgb({ l: Math.min(0.46, Math.max(0.3, c.l - 0.3)), c: Math.min(c.c * 0.8, 0.12), h }),
  ];
}

export function packOklch(c: Oklch): number {
  return packRgba(oklchToRgb(c));
}

export const INK_PIXEL = packOklch(STAGE_RAMPS.ink[0]);
