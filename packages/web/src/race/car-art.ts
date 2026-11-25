/**
 * The shared car artwork: a GT3-style car built from a design, as a function
 * from a point on the car (meters, car facing +x, y to its right) to what is
 * there: a material, a height for the pixel lighting, and the slope of the
 * paint. The pixel rasterizer (src/pixel/car-sprite.ts) samples it for the
 * race stage, the ghost, and the car renders in the garage, entry, standings,
 * workshop and timing tower, so every surface shows the same car.
 *
 * What comes from the design (DESIGN.md, "Cars"):
 * - length and the axles from the wheelbase; width and the arches from the
 *   track width and the tire width
 * - the splitter's depth and the dive planes from the front wing
 * - the swan-neck rear wing's chord and span from the rear wing (no wing at
 *   0%, a ducktail lip instead)
 * - a GT body variant from the body style, and a livery layout from the
 *   name and number, in the entry's three colors, with its number on the roof
 *
 * A race replay that carries `cars[].body` gets the car fitted to it: the
 * nose (splitter lip) ends at `front_m`, the tail (diffuser) at `rear_m`, the
 * arches are `width_m` across, and the axles sit by the weight distribution,
 * so two cars drawn touching are touching in the simulator.
 */
import type { Design } from '@paddock/shared';

/** Tire widths by choice, m. */
export const TIRE_WIDTH_M = { narrow: 0.25, standard: 0.31, wide: 0.39 } as const;
export const TIRE_LENGTH_M = 0.66;

/** The contact rectangle a race replay carries, from the center of gravity (SIM_API "Body"). */
export interface CarBody {
  front_m: number;
  rear_m: number;
  width_m: number;
}

/** The livery a design that names no colors is drawn in. */
export const DEFAULT_LIVERY = { primary: '#e2e8f0', secondary: '#1e293b', accent: '#f472b6' };

/** The primary color a design is drawn in. */
export const primaryOf = (design: Design): string =>
  design.cosmetic?.primary_color ?? DEFAULT_LIVERY.primary;

/** What a point on the car is. Paint takes the livery channel's colors. */
export const MAT = {
  none: 0,
  paintPrimary: 1,
  paintSecondary: 2,
  paintAccent: 3,
  glass: 4,
  banner: 5,
  bannerInk: 6,
  carbon: 7,
  vent: 8,
  headLamp: 9,
  tailLamp: 10,
  panel: 11,
  panelInk: 12,
  tire: 13,
  glint: 14,
} as const;
export type Mat = (typeof MAT)[keyof typeof MAT];

/** Heights for the lighting: the splitter sits low, the roof high, the wing highest. */
export const HEIGHT = { low: 1, tire: 1, body: 2, glass: 3, roof: 4, mirror: 4, stalk: 5, wing: 6 };

export const BODY_VARIANTS = ['classic', 'endurance', 'wedge', 'fastback'] as const;
export type BodyVariant = (typeof BODY_VARIANTS)[number];

/** Body style (design.cosmetic.body_style) to the GT body drawn for it. */
export const VARIANT_OF: Record<string, BodyVariant> = {
  open_wheel: 'classic',
  prototype: 'endurance',
  wedge: 'wedge',
  roadster: 'fastback',
};

/**
 * Livery layouts. The primary color always carries the silhouette; the
 * secondary and accent are marks inside it (stripes, a sash, a colored nose),
 * never a half of the car or a pattern, so a car's shape survives at race size.
 */
export const LIVERY_LAYOUTS = ['stripes', 'sash', 'sides', 'arrow', 'nose'] as const;
export type LiveryLayout = (typeof LIVERY_LAYOUTS)[number];

/** A deterministic livery layout from the design: its name and number, never its performance. */
export function liveryLayout(design: Design): LiveryLayout {
  const c = design.cosmetic ?? {};
  const key = `${c.name ?? ''}#${c.number ?? ''}`;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return LIVERY_LAYOUTS[(h >>> 0) % LIVERY_LAYOUTS.length]!;
}

/**
 * Where the axles sit along the car, in meters from the point a replay
 * positions (+ forward). With a body the replay position is the center of
 * gravity, so the axles sit by the weight distribution; without one the car
 * is centered between them.
 */
export function axleOffsets(design: Design, body?: CarBody): { front: number; rear: number } {
  const wb = design.chassis.wheelbase_m;
  if (!body) return { front: wb / 2, rear: -wb / 2 };
  const wd = design.chassis.weight_dist_front_pct / 100;
  return { front: wb * (1 - wd), rear: -wb * wd };
}

/** The unfitted half width: the arches just clear the tires. */
function naturalHalf(design: Design): number {
  return design.chassis.track_width_m / 2 + TIRE_WIDTH_M[design.tires.width] / 2 + 0.03;
}

/**
 * Where the drawn wheels are, for marks, smoke and trails: the axle offsets
 * from the replay position and the distance between the left and right
 * wheel centers (scaled with the arches when the body sets the width).
 */
export function wheelGeometry(
  design: Design,
  body?: CarBody,
): { front: number; rear: number; track: number } {
  const axles = axleOffsets(design, body);
  const tw = design.chassis.track_width_m;
  if (!body) return { ...axles, track: tw };
  return { ...axles, track: tw * (body.width_m / 2 / naturalHalf(design)) };
}

/** Everything the car's shape needs, worked out once from the design. */
export interface GtModel {
  design: Design;
  variant: BodyVariant;
  layout: LiveryLayout;
  number: string;
  /** Extents: nose tip ahead of the origin, tail behind it (positive), half width. */
  front: number;
  rear: number;
  half: number;
  xF: number;
  xR: number;
  tireL: number;
  /** Where the bodywork ends, ahead of the splitter lip and the diffuser. */
  frontBody: number;
  rearBody: number;
  waist: number;
  noseHalf: number;
  tailHalf: number;
  archR: number;
  noseR: number;
  tailR: number;
  /** Half width of the front arches (the wedge's are narrower than its rear ones). */
  frontArch: number;
  /** How far ahead of the front axle the hood narrows to the nose, m. */
  noseTaper: number;
  /** The wedge's nose: half width at the tip, a straight taper back to the front arches. */
  tipHalf: number;
  /** The endurance car's fender channels, as a fraction of the half width (0: none). */
  channel: number;
  /** Louvres in the fastback's long back light. */
  louvres: boolean;
  /** Greenhouse: windscreen base, roof front, roof rear, back light end; and half widths. */
  ws: number;
  rf: number;
  rr: number;
  bl: number;
  ghWs: number;
  ghRoof: number;
  ghBl: number;
  splitHalf: number;
  canards: number;
  wing: { lead: number; trail: number; half: number; flap: boolean } | null;
  stalkY: number;
  /** The paint channel the wing takes: the livery color that stands off the asphalt best. */
  wingMat: Mat;
}

const hashCode = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h >>> 0;
};

function lum(hex: string): number {
  const h = hex.replace('#', '');
  const n = Number.parseInt(h.length === 3 ? h.replace(/(.)/g, '$1$1') : h.slice(0, 6), 16);
  if (!Number.isFinite(n)) return 0.5;
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}

/**
 * The four GT bodies in plan, each a different answer to the same dimensions,
 * so the styles stay apart at race size even in one color:
 *
 * - classic: a front-engined coupe. A long hood that tapers hard to a narrow
 *   nose, a deep waist between standing arches, the cabin set far back behind
 *   an upright windscreen, a short square deck.
 * - endurance: a prototype-bodied car. Flush and wide, nearly a rectangle in
 *   plan, a blunt nose split from the fenders by two channels, a narrow canopy
 *   pulled forward behind a long raked screen, a long flat deck with a fin.
 * - wedge: a straight taper from a pointed nose to the widest point at the
 *   rear arches, a long raked screen, a square-cut tail.
 * - fastback: a mid-engined car. A short round nose, the cabin forward, a long
 *   back light with louvres over the engine, a teardrop tail.
 *
 * Fractions are of the half width; lengths are meters; `cabin` places the
 * windscreen's base along the wheelbase from the rear axle.
 */
const SHAPES: Record<
  BodyVariant,
  {
    waist: number;
    noseHalf: number;
    noseTaper: number;
    noseR: number;
    tip: number;
    frontArch: number;
    tailHalf: number;
    tailR: number;
    channel: number;
    cabin: number;
    screen: number;
    roof: number;
    backLight: number;
    fastback?: boolean;
    ghWs: number;
    ghRoof: number;
    ghBl: number;
  }
> = {
  classic: {
    waist: 1.25,
    noseHalf: 0.64,
    noseTaper: 0.75,
    noseR: 0.3,
    tip: 0,
    frontArch: 1,
    tailHalf: 0.94,
    tailR: 0.14,
    channel: 0,
    cabin: 0.5,
    screen: 0.24,
    roof: 0.78,
    backLight: 0.26,
    ghWs: 0.7,
    ghRoof: 0.62,
    ghBl: 0.54,
  },
  endurance: {
    waist: 0.35,
    noseHalf: 0.97,
    noseTaper: 0.3,
    noseR: 0.2,
    tip: 0,
    frontArch: 1,
    tailHalf: 0.99,
    tailR: 0.08,
    channel: 0.5,
    cabin: 0.72,
    screen: 0.66,
    roof: 0.46,
    backLight: 0.18,
    ghWs: 0.5,
    ghRoof: 0.42,
    ghBl: 0.36,
  },
  wedge: {
    waist: 0.55,
    noseHalf: 0.8,
    noseTaper: 0.4,
    noseR: 0,
    tip: 0.5,
    frontArch: 1,
    tailHalf: 1,
    tailR: 0.04,
    channel: 0,
    cabin: 0.66,
    screen: 0.62,
    roof: 0.5,
    backLight: 0.24,
    ghWs: 0.64,
    ghRoof: 0.54,
    ghBl: 0.48,
  },
  fastback: {
    waist: 0.75,
    noseHalf: 0.8,
    noseTaper: 0.5,
    noseR: 0.55,
    tip: 0,
    frontArch: 1,
    tailHalf: 0.76,
    tailR: 0.5,
    channel: 0,
    cabin: 0.8,
    screen: 0.38,
    roof: 0.42,
    backLight: 0,
    fastback: true,
    ghWs: 0.7,
    ghRoof: 0.6,
    ghBl: 0.42,
  },
};

export function gtModel(design: Design, body?: CarBody): GtModel {
  const wb = design.chassis.wheelbase_m;
  const tireW = TIRE_WIDTH_M[design.tires.width];
  const fw = Math.min(100, Math.max(0, design.aero.front_wing_pct));
  const rw = Math.min(100, Math.max(0, design.aero.rear_wing_pct));
  const c = design.cosmetic ?? {};
  const variant = VARIANT_OF[c.body_style ?? 'open_wheel'] ?? 'classic';
  const axles = axleOffsets(design, body);
  const xF = axles.front;
  const xR = axles.rear;
  const front = body ? body.front_m : xF + 0.95;
  const rear = body ? body.rear_m : -xR + 0.7;
  const half = body ? body.width_m / 2 : naturalHalf(design);
  const splitDepth = 0.05 + 0.17 * (fw / 100);
  const frontBody = front - splitDepth;
  const rearBody = rear - 0.07;
  // Wider tires pull the arches further out from the waist.
  const inset = 0.1 + 0.4 * tireW;
  const shape = SHAPES[variant];
  const ws = xR + shape.cabin * wb;
  const rf = ws - shape.screen;
  const rr = rf - shape.roof;
  const bl = shape.fastback ? Math.max(-rearBody + 0.42, rr - 1.05) : rr - shape.backLight;
  const wingT = 0.16 + 0.3 * (rw / 100);
  const wingHalf = half * (0.74 + 0.2 * (rw / 100));
  const s = c.secondary_color ?? DEFAULT_LIVERY.secondary;
  const a = c.accent_color ?? DEFAULT_LIVERY.accent;
  // The wing takes whichever of secondary and accent stands further off the
  // asphalt (relative luminance about 0.035), so its size always reads.
  const off = (hex: string) => Math.abs(Math.log((lum(hex) + 0.05) / 0.085));
  const wingMat = off(s) >= off(a) ? MAT.paintSecondary : MAT.paintAccent;
  return {
    design,
    variant,
    layout: liveryLayout(design),
    number: c.number !== undefined ? String(c.number) : '',
    front,
    rear,
    half,
    xF,
    xR,
    tireL: TIRE_LENGTH_M,
    frontBody,
    rearBody,
    waist: half - inset * shape.waist,
    noseHalf: half * shape.noseHalf,
    tailHalf: half * shape.tailHalf,
    archR: TIRE_LENGTH_M / 2 + 0.13,
    // The nose and tail round off ahead of and behind the wheels, never over them.
    noseR: Math.max(0.04, Math.min(shape.noseR, frontBody - xF - TIRE_LENGTH_M / 2 - 0.02)),
    tailR: Math.max(0.04, Math.min(shape.tailR, rearBody + xR - TIRE_LENGTH_M / 2 - 0.02)),
    frontArch: half * shape.frontArch,
    noseTaper: shape.noseTaper,
    tipHalf: half * shape.tip,
    channel: shape.channel,
    louvres: !!shape.fastback,
    ws,
    rf,
    rr,
    bl,
    ghWs: half * shape.ghWs,
    ghRoof: half * shape.ghRoof,
    ghBl: half * shape.ghBl,
    // The splitter follows the nose: under the wedge's point it is narrow too.
    splitHalf: Math.min(half * 0.82, shape.tip > 0 ? half * (shape.tip + 0.14) : half),
    canards: fw >= 70 ? 2 : fw >= 40 ? 1 : 0,
    wing:
      rw > 5
        ? { lead: -rear + 0.05 + wingT, trail: -rear + 0.05, half: wingHalf, flap: rw >= 50 }
        : null,
    stalkY: half * 0.3,
    wingMat,
  };
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** The body's half width at u: arches over the axles, a waist between, the nose and tail of its style. */
export function halfWidthAt(m: GtModel, u: number): number {
  if (u > m.frontBody || u < -m.rearBody) return 0;
  const bump = (axle: number) => {
    const d = Math.abs(u - axle);
    return d <= m.archR ? 1 : 1 - smooth(m.archR, m.archR + 0.34, d);
  };
  const arch = Math.max(
    m.waist + (m.frontArch - m.waist) * bump(m.xF),
    m.waist + (m.half - m.waist) * bump(m.xR),
  );
  let base = m.waist;
  if (u > m.xF) base = m.waist + (m.noseHalf - m.waist) * smooth(m.xF, m.xF + m.noseTaper, u);
  if (u < m.xR) base = m.waist + (m.tailHalf - m.waist) * smooth(-m.xR, -m.xR + 0.4, -u);
  let hw = Math.max(arch, base);
  if (m.tipHalf > 0) {
    // The wedge: flat sides, then one straight taper from just ahead of the
    // front arches to a pointed nose; the arches still cover the tires.
    const from = m.xF + m.archR;
    if (u > from) {
      const k = Math.min(1, (u - from) / (m.frontBody - from));
      hw = Math.min(hw, m.half + (m.tipHalf - m.half) * k);
    }
    return Math.max(0, hw);
  }
  // Nose: rounded off at its radius.
  const n0 = m.frontBody - m.noseR;
  if (u > n0 && m.noseR > 0) {
    const d = u - n0;
    hw -= m.noseR - Math.sqrt(Math.max(0, m.noseR * m.noseR - d * d));
  }
  const t0 = -m.rearBody + m.tailR;
  if (u < t0) {
    const d = t0 - u;
    hw -= m.tailR - Math.sqrt(Math.max(0, m.tailR * m.tailR - d * d));
  }
  return Math.max(0, hw);
}

/** The greenhouse's half width at u (windscreen to back light), or 0 outside it. */
function greenhouseAt(m: GtModel, u: number, v: number): number {
  // The windscreen's base bows forward in the middle.
  const base = m.ws + 0.12 * (1 - Math.min(1, (v / m.ghWs) ** 2));
  if (u > base || u < m.bl) return 0;
  if (u > m.ws) return m.ghWs;
  if (u >= m.rf) return m.ghRoof + ((m.ghWs - m.ghRoof) * (u - m.rf)) / (m.ws - m.rf);
  if (u >= m.rr) return m.ghRoof;
  return m.ghBl + ((m.ghRoof - m.ghBl) * (u - m.bl)) / (m.rr - m.bl);
}

/** 3x5 digits for the roof number. */
const DIGITS = [
  '111101101101111',
  '010110010010111',
  '111001111100111',
  '111001111001111',
  '101101111001001',
  '111100111001111',
  '111100111101111',
  '111001010010010',
  '111101111101111',
  '111101111001111',
];

/** Which livery channel paints the body at (u, v = |y|). */
function liveryAt(m: GtModel, u: number, v: number, y: number, minM: number): Mat {
  const P = MAT.paintPrimary;
  const S = MAT.paintSecondary;
  const A = MAT.paintAccent;
  const h = m.half;
  switch (m.layout) {
    case 'stripes': {
      // Twin stripes nose to tail, an accent pinstripe outside each.
      // With too few pixels for two stripes and a gap, one stripe down the middle.
      if (minM > 0.12) return v < minM * 0.5 ? S : P;
      const pin = Math.max(0.05, minM);
      if (v >= 0.07 * h && v < 0.21 * h) return S;
      if (v >= 0.21 * h && v < 0.21 * h + pin) return A;
      return P;
    }
    case 'sash': {
      // One band across the car behind the cabin, swept back toward the flanks.
      const b = m.bl - 0.05 - (v / h) * 0.35;
      const w = Math.max(0.3, minM * 2);
      if (u <= b && u > b - w) return S;
      if (u > b && u <= b + Math.max(0.06, minM)) return A;
      return P;
    }
    case 'sides': {
      // A sweep along the flanks, the hood and roof clean.
      const line = 0.76 * h - (u - m.xR) * 0.03;
      const w = Math.max(0.06, minM);
      if (v > line + w) return S;
      if (v > line) return A;
      if (u > m.frontBody - 0.16) return A;
      return P;
    }
    case 'arrow': {
      // An accent chevron on the hood pointing forward; a secondary tail.
      const tip = m.frontBody - 0.3;
      const d = tip - u - v * 1.15;
      const w = Math.max(0.16, minM * 1.5);
      if (d >= 0 && d < w && u > m.ws) return A;
      if (u < -m.rearBody + 0.3) return S;
      return P;
    }
    case 'nose': {
      // An endurance nose: the secondary from the splitter to the front arches,
      // an accent line where it meets the primary.
      const edge = m.xF + (v / h) * 0.25;
      if (u > edge) return S;
      if (minM < 0.12 && u > edge - Math.max(0.06, minM)) return A;
      return P;
    }
  }
}

/** One sample of the car: material, height, and the paint's slope (toward x, toward y). */
export interface CarSample {
  mat: Mat;
  height: number;
  nx: number;
  ny: number;
}

/**
 * What is at (u, y) on the car. `minM` is the size of one pixel in meters at
 * the resolution being drawn: thin parts (endplates, stalks, the wing's flap
 * line, pinstripes) are never thinner than it, so none drops out of a small
 * car, and small details (louvres, digits, banner lettering) appear only
 * when there are pixels to draw them with.
 */
export function sampleCar(
  m: GtModel,
  u: number,
  y: number,
  minM: number,
  out: CarSample,
): CarSample {
  out.mat = MAT.none;
  out.height = 0;
  out.nx = 0;
  out.ny = 0;
  const v = Math.abs(y);
  if (u > m.front || u < -m.rear || v > m.half) return out;
  const thin = Math.max(0.05, minM);

  // The rear wing, its endplates, its swan-neck mounts: the highest parts.
  const w = m.wing;
  if (w) {
    if (u >= w.trail && u <= w.lead && v <= w.half) {
      if (v >= w.half - thin) return set(out, MAT.carbon, HEIGHT.wing);
      if (w.flap && u < w.trail + thin) return set(out, MAT.vent, HEIGHT.wing);
      return set(out, m.wingMat, HEIGHT.wing);
    }
    // The swan-neck mounts, when there are pixels to draw them with.
    if (minM < 0.07 && Math.abs(v - m.stalkY) <= thin / 2 && u > w.lead && u < w.lead + 0.34)
      return set(out, MAT.carbon, HEIGHT.stalk);
  }

  const hw = halfWidthAt(m, u);
  // The wing's shadow on the deck: one dark pixel between the blade and the
  // tail, so the wing reads as a wing standing over the car, not as its end.
  if (w && u > w.lead && u <= w.lead + Math.max(0.06, minM) && v <= Math.min(hw, w.half))
    return set(out, MAT.vent, HEIGHT.body);
  if (v > hw || hw === 0) {
    // The splitter lip ahead of the nose, the dive planes, the diffuser behind.
    if (u > m.frontBody - 0.12 && v <= m.splitHalf) return set(out, MAT.carbon, HEIGHT.low);
    for (let i = 0; i < m.canards; i++) {
      const cu = m.frontBody - 0.42 - i * 0.2;
      if (u <= cu && u > cu - thin * 1.4 && v <= Math.min(m.half, hw + 0.09))
        return set(out, MAT.carbon, HEIGHT.low);
    }
    if (u < -m.rearBody + 0.02 && v <= m.half * 0.72) {
      const strake = Math.max(0.1, minM * 2);
      return set(out, Math.floor(v / strake) % 2 === 0 ? MAT.carbon : MAT.vent, HEIGHT.low);
    }
    return out;
  }

  // Lamps at the corners.
  const hl0 = m.frontBody - 0.34;
  if (u > hl0 && u < m.frontBody - 0.05 && v > hw * 0.54 && v < hw - thin * 0.7) {
    const k = v - hw * 0.54 - (u - hl0) * 0.9;
    if (k < 0 && k > -Math.max(0.13, minM * 1.6)) return set(out, MAT.headLamp, HEIGHT.body);
  }
  if (u < -m.rearBody + Math.max(0.09, minM) && v > hw * 0.52 && v < hw - thin * 0.6)
    return set(out, MAT.tailLamp, HEIGHT.body);

  // The tire's shoulder under the arch edge.
  for (const axle of [m.xF, m.xR]) {
    if (Math.abs(u - axle) < m.tireL / 2 && v > m.half - Math.max(0.045, minM * 0.9))
      return set(out, MAT.tire, HEIGHT.tire);
  }

  // The greenhouse: windscreen with the class banner, roof with the number, back light.
  const gh = greenhouseAt(m, u, v);
  if (gh > 0 && v <= gh) {
    if (u >= m.rf) {
      const bh = Math.max(0.12, minM);
      if (u < m.rf + bh) {
        // Lettering: a row of short dashes, only when the banner has room for it.
        if (bh >= minM * 3 && Math.abs(u - (m.rf + bh / 2)) < minM * 0.5) {
          const dash = Math.floor((y + gh) / (minM * 2));
          if (dash % 3 !== 2 && v < gh * 0.8) return set(out, MAT.bannerInk, HEIGHT.glass);
        }
        return set(out, MAT.banner, HEIGHT.glass);
      }
      return set(
        out,
        glint(m, u, y, (m.rf + m.ws) / 2, minM) ? MAT.glint : MAT.glass,
        HEIGHT.glass,
      );
    }
    if (u >= m.rr) {
      // Side windows only when the car is large: at race size a pixel of
      // glass down each side framed the roof as a pale panel.
      if (minM < 0.07 && v > gh - Math.max(0.07, minM)) return set(out, MAT.glass, HEIGHT.glass);
      const uc = (m.rf + m.rr) / 2;
      const pl = Math.min(0.25, (m.rf - m.rr) * 0.34);
      const pw = Math.min(0.31, gh * 0.6);
      // The number panel, when the car is large enough to carry its digits.
      if (
        Math.abs(u - uc) <= pl &&
        v <= pw &&
        m.number &&
        digitsFit(m.number, pl * 2, pw * 2, minM)
      ) {
        if (digitInk(m.number, u - (uc - pl), y + pw, pl * 2, pw * 2, minM))
          return set(out, MAT.panelInk, HEIGHT.roof);
        return set(out, MAT.panel, HEIGHT.roof);
      }
      set(out, liveryAt(m, u, v, y, minM), HEIGHT.roof);
      out.ny = Math.sign(y) * smooth(0.55, 1, v / gh) * 0.9;
      return out;
    }
    // The fastback's long back light, slatted over the engine.
    if (m.louvres && Math.floor((u - m.bl) / Math.max(0.09, minM * 2)) % 2 === 1)
      return set(out, MAT.vent, HEIGHT.glass);
    return set(out, glint(m, u, y, (m.rr + m.bl) / 2, minM) ? MAT.glint : MAT.glass, HEIGHT.glass);
  }
  // The endurance car's fender channels, splitting the nose from the fenders.
  if (
    m.channel > 0 &&
    u > m.ws + 0.1 &&
    u < m.frontBody - 0.1 &&
    Math.abs(v - m.channel * m.half) <= Math.max(0.05, minM) / 2
  )
    return set(out, MAT.vent, HEIGHT.body);
  // Mirrors on stalks beside the A-pillars.
  const mg = m.ghWs;
  if (u < m.ws + 0.02 && u > m.ws - 0.2 && v > mg + 0.03 && v < Math.min(hw - 0.02, mg + 0.24))
    return set(out, u > m.ws - 0.12 ? liveryAt(m, u, v, y, minM) : MAT.carbon, HEIGHT.mirror);

  // Vents: louvres over the front arches, a hood vent, intakes on the endurance car.
  // Louvres over the front arches: slats when there are pixels for them, a
  // dark patch at broadcast zoom, nothing when the car is a few pixels wide.
  if (minM < 0.085 && Math.abs(u - (m.xF + 0.02)) < 0.24 && v > m.half - 0.46 && v < m.half - 0.2) {
    if (Math.floor((u - m.xF) / Math.max(0.05, minM)) % 2 === 0)
      return set(out, MAT.vent, HEIGHT.body);
  }
  if (m.variant === 'endurance') {
    if (u > m.xR + 0.42 && u < m.xR + 0.82 && v > hw * 0.64 && v < hw * 0.84)
      return set(out, MAT.vent, HEIGHT.body);
    if (u < m.bl && w && u > w.lead && v < thin / 2) return set(out, MAT.carbon, HEIGHT.glass);
  }

  set(out, liveryAt(m, u, v, y, minM), HEIGHT.body);
  // The paint falls away at the flanks, the nose and the tail.
  out.ny = Math.sign(y) * smooth(0.66, 1, v / hw) * 0.95;
  out.nx =
    smooth(m.frontBody - 0.5, m.frontBody, u) * 0.85 -
    smooth(-m.rearBody + 0.32, -m.rearBody, u) * 0.85;
  return out;
}

function digitsFit(num: string, pl: number, pw: number, minM: number): boolean {
  const n = Math.min(3, num.length);
  return Math.floor(Math.min(pl / (4 * n + 1), pw / 7) / minM + 1e-6) >= 1;
}

/** One hand-placed glint across a pane: a short diagonal stroke. */
function glint(m: GtModel, u: number, y: number, at: number, minM: number): boolean {
  return Math.abs(u - at + y * 0.45 - m.half * 0.12) < Math.max(0.035, minM * 0.55) && y < 0;
}

function set(out: CarSample, mat: Mat, height: number): CarSample {
  out.mat = mat;
  out.height = height;
  return out;
}

/**
 * Whether the number's ink covers (a, b) inside a panel of length pl and width
 * pw: digits read upright when the car faces right, the text running nose-ward
 * along the car. None when a digit cell would be under a pixel.
 */
function digitInk(num: string, a: number, b: number, pl: number, pw: number, minM: number) {
  const n = Math.min(3, num.length);
  const cols = 4 * n + 1;
  const cellPx = Math.floor(Math.min(pl / cols, pw / 7) / minM + 1e-6);
  if (cellPx < 1) return false;
  const cell = cellPx * minM;
  const tw = (4 * n - 1) * cell;
  const th = 5 * cell;
  const x0 = (pl - tw) / 2;
  const y0 = (pw - th) / 2;
  const cx = Math.floor((a - x0) / cell);
  const cy = Math.floor((b - y0) / cell);
  if (cx < 0 || cy < 0 || cy >= 5 || cx >= 4 * n - 1) return false;
  const d = Math.floor(cx / 4);
  const col = cx % 4;
  if (col === 3) return false;
  const digit = DIGITS[Number(num[num.length - n + d])] ?? '';
  return digit[cy * 3 + col] === '1';
}

/** The car's extents in meters, for framing and the contact footprint. */
export function carExtents(design: Design, body?: CarBody) {
  const m = gtModel(design, body);
  return { minX: -m.rear, maxX: m.front, halfWidth: m.half };
}

/** A stable key for caches: everything the drawing depends on. */
export function carKey(design: Design, body?: CarBody): string {
  return String(
    hashCode(JSON.stringify([design.chassis, design.tires, design.aero, design.cosmetic, body])),
  );
}
