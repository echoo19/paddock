/**
 * The stage palette: every color the pixel stage and the car renders can
 * draw, as ramps per material (DESIGN.md, "The stage palette"). The stage
 * draws palette indices into a byte buffer and converts them to colors once
 * per frame, so a pixel can only ever be a palette color: the stage ramps
 * below, or a ramp built from an entry's own three livery colors.
 *
 * Ramps run dark to light. Shading is a step along a ramp (`darker`,
 * `lighter`), a cast shadow drops to the ramp's darkest step, and a tire mark
 * darkens by one or two steps, so lighting never invents a color.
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

/** One material's ramp, dark to light, in OKLCH. */
export type RampSpec = readonly Oklch[];

/**
 * The stage, night circuit: the venue lit by floodlights on a dark ground
 * that is the page's own graphite, so the track reads as lit and the edge of
 * the venue falls off into the stage around it.
 */
export const STAGE_RAMPS = {
  /** The page ground the venue falls off into, and its first lifted step. */
  ground: [k(0.155, 0.004, 165), k(0.185, 0.006, 160)],
  /** Grass: the far step, the shadow step, two mowing stripes, the lit edge. */
  grass: [k(0.215, 0.03, 152), k(0.25, 0.038, 150), k(0.285, 0.045, 148), k(0.31, 0.05, 146)],
  /** Asphalt: cast shadow, heavy rubber, rubber, the surface, aggregate, a lifted section. */
  asphalt: [
    k(0.2, 0.005, 165),
    k(0.235, 0.005, 165),
    k(0.265, 0.005, 165),
    k(0.3, 0.006, 165),
    k(0.325, 0.006, 165),
    k(0.36, 0.007, 165),
  ],
  /** Line paint: shaded, the line, its lit edge. Held below a bright livery. */
  paint: [k(0.6, 0.006, 165), k(0.78, 0.006, 165), k(0.86, 0.006, 165)],
  /** Kerb red: shaded, the block, its lit edge. */
  kerb: [k(0.38, 0.11, 25), k(0.5, 0.15, 26), k(0.58, 0.15, 30)],
  /** Gravel: four warm greys, dithered together into a trap. */
  gravel: [k(0.33, 0.016, 75), k(0.38, 0.02, 78), k(0.43, 0.024, 80), k(0.48, 0.026, 82)],
  /** Tire walls and carbon: rubber black with a lit rim. */
  rubber: [k(0.13, 0.004, 250), k(0.18, 0.005, 250), k(0.25, 0.006, 250), k(0.34, 0.006, 250)],
  /** Armco and steel. */
  steel: [k(0.36, 0.008, 240), k(0.5, 0.008, 240), k(0.64, 0.006, 240)],
  /** Marshal posts: the one orange of the venue, the product's signal orange. */
  marshal: [k(0.55, 0.13, 52), k(0.68, 0.15, 56), k(0.77, 0.15, 60)],
  /** Grandstand seats and the crowd: muted, so a crowd never reads as confetti. */
  crowd: [
    k(0.25, 0.012, 250),
    k(0.3, 0.025, 30),
    k(0.31, 0.02, 220),
    k(0.33, 0.018, 80),
    k(0.35, 0.006, 165),
  ],
  /** Glass: tinted, the pane, the reflection. */
  glass: [k(0.15, 0.012, 250), k(0.21, 0.018, 245), k(0.3, 0.022, 240), k(0.52, 0.02, 235)],
  /** Lamps: head lamp, its lit core; tail lamp. */
  lamp: [k(0.84, 0.05, 95), k(0.95, 0.04, 100), k(0.5, 0.17, 25), k(0.62, 0.18, 28)],
  /** Smoke from tires, dark to light. */
  smoke: [k(0.5, 0.004, 165), k(0.62, 0.004, 165), k(0.74, 0.003, 165)],
  /** Dust thrown up off the track. */
  dust: [k(0.45, 0.035, 75), k(0.55, 0.04, 78)],
  /** Sparks: orange, yellow, white-hot. */
  spark: [k(0.72, 0.17, 55), k(0.88, 0.14, 88), k(0.97, 0.05, 100)],
  /** The car's outline, and the number ink. */
  ink: [k(0.11, 0.004, 165), k(0.17, 0.004, 165)],
  /** The ghost car's outline and the gates of a scoped section. */
  ghost: [k(0.88, 0.02, 175)],
} as const satisfies Record<string, RampSpec>;

/**
 * Study B (rejected; DESIGN.md, "Studies"): a daylight circuit, bright grass
 * and pale asphalt. Kept as data so the study can be redrawn.
 */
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

/** The most entries a palette holds: indices are bytes. */
export const PALETTE_MAX = 256;

export class Palette {
  /** Colors as little-endian RGBA words, by index. */
  readonly rgba = new Uint32Array(PALETTE_MAX);
  readonly hex: string[] = [];
  /** One step darker or lighter along the color's ramp (clamped at its ends). */
  readonly darker = new Uint8Array(PALETTE_MAX);
  readonly lighter = new Uint8Array(PALETTE_MAX);
  /** The darkest step of the color's ramp: where a cast shadow falls. */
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

/** Index of every stage ramp, by name. */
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
  // Ground steps never shade into something else: the far ground is the page.
  return { palette, at };
}

/** A car's livery ramp, dark to light: shadow, shade, the entry's own color, lit. */
export const LIVERY_STEPS = 4;
/** Index of the entry's own color within a livery ramp. */
export const LIVERY_BASE = 2;

/**
 * The four steps of a livery ramp from an entry's color. The base step is the
 * entry's color exactly, so the car on the stage, its tower bar and its garage
 * card agree; the shade steps cool toward blue and the lit step warms toward
 * yellow, the way a painted ramp would, instead of mixing in black and white.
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
 * The edges a car in this livery is outlined with, shadow side then lit side:
 * the color taken dark and cool, in the car's own hue, so the outline reads
 * as the body's edge turning away from the light rather than as a black
 * border drawn round it. The shadow side sits below the asphalt's lightness,
 * so it still closes the shape; the lit side is a step lighter, a rim of light
 * along the top and left.
 */
export function liveryEdge(hex: string): [[number, number, number], [number, number, number]] {
  const c = rgbToOklch(hexToRgb(hex));
  const h = c.c < 0.02 ? c.h : shiftHue(c.h, 265, 18);
  return [
    oklchToRgb({ l: Math.min(0.24, Math.max(0.13, c.l - 0.42)), c: Math.min(c.c * 0.7, 0.08), h }),
    oklchToRgb({ l: Math.min(0.46, Math.max(0.3, c.l - 0.3)), c: Math.min(c.c * 0.8, 0.12), h }),
  ];
}

/** One OKLCH color as a packed pixel, for marks drawn over a car render (the changing car's role colors). */
export function packOklch(c: Oklch): number {
  return packRgba(oklchToRgb(c));
}

/** The outline ink as a packed pixel. */
export const INK_PIXEL = packOklch(STAGE_RAMPS.ink[0]);
