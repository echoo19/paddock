/**
 * The car that changes (SPEC.md "Showcase", team view; DESIGN.md section 9):
 * which role owns which part of a design, what changed between two designs,
 * where on the car each part is, the role colors, and where a scrub position
 * falls in a sequence of designs. Pure functions: the drawing is in
 * src/components/CarChange.tsx.
 */
import type { Design } from '@paddock/shared';
import { hexToRgb, oklchToRgb, rgbToHex, rgbToOklch, type Oklch } from '../pixel/color';
import type { GtModel } from '../race/car-art';

export const ROLES = ['aero', 'powertrain', 'chassis', 'race_engineer'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  aero: 'Aero',
  powertrain: 'Powertrain',
  chassis: 'Chassis',
  race_engineer: 'Race engineer',
};

/**
 * Role colors on the night palette, found by a search over OKLCH and held by test/car-change.test.ts: apart from each other and from
 * the product orange and the timing and status colors, with normal vision and
 * simulated protanopia, deuteranopia and tritanopia.
 */
export const ROLE_OKLCH: Record<Role, Oklch> = {
  aero: { l: 0.9, c: 0.11, h: 200 },
  powertrain: { l: 0.6, c: 0.17, h: 340 },
  chassis: { l: 0.78, c: 0.08, h: 280 },
  race_engineer: { l: 0.95, c: 0.11, h: 120 },
};

export const ROLE_HEX: Record<Role, string> = Object.fromEntries(
  ROLES.map((r) => [r, rgbToHex(oklchToRgb(ROLE_OKLCH[r]))]),
) as Record<Role, string>;

export const PARTS = [
  'front_wing',
  'rear_wing',
  'body_style',
  'engine_tier',
  'drivetrain',
  'gears',
  'wheelbase',
  'track_width',
  'weight_distribution',
  'roll_stiffness',
  'brakes',
  'tires',
] as const;
export type Part = (typeof PARTS)[number];

export const PART_OWNER: Record<Part, Role> = {
  front_wing: 'aero',
  rear_wing: 'aero',
  body_style: 'aero',
  engine_tier: 'powertrain',
  drivetrain: 'powertrain',
  gears: 'powertrain',
  wheelbase: 'chassis',
  track_width: 'chassis',
  weight_distribution: 'chassis',
  roll_stiffness: 'chassis',
  brakes: 'chassis',
  tires: 'race_engineer',
};

export const PART_LABEL: Record<Part, string> = {
  front_wing: 'Front wing',
  rear_wing: 'Rear wing',
  body_style: 'Body',
  engine_tier: 'Engine',
  drivetrain: 'Drivetrain',
  gears: 'Gearing',
  wheelbase: 'Wheelbase',
  track_width: 'Track width',
  weight_distribution: 'Weight split',
  roll_stiffness: 'Roll split',
  brakes: 'Brakes',
  tires: 'Tires',
};

/**
 * Parts whose change shows in the car's outline. The rest are inside the car
 * and are shown as a pin on the car and a callout row, never drawn as if
 * they could be seen.
 */
export const OUTSIDE: ReadonlySet<Part> = new Set<Part>([
  'front_wing',
  'rear_wing',
  'body_style',
  'wheelbase',
  'track_width',
  'tires',
]);

const pct = (v: number) => `${Math.round(v)}%`;

/** A part's value as a person reads it. */
export function partValue(d: Design, p: Part): string {
  switch (p) {
    case 'front_wing':
      return pct(d.aero.front_wing_pct);
    case 'rear_wing':
      return pct(d.aero.rear_wing_pct);
    case 'body_style':
      return d.cosmetic?.body_style ?? 'open_wheel';
    case 'engine_tier':
      return `Tier ${d.powertrain.engine_tier}`;
    case 'drivetrain':
      return d.powertrain.drivetrain;
    case 'gears':
      return `${d.powertrain.gear_ratios.length} speeds, final ${d.powertrain.final_drive.toFixed(2)}`;
    case 'wheelbase':
      return `${d.chassis.wheelbase_m.toFixed(2)} m`;
    case 'track_width':
      return `${d.chassis.track_width_m.toFixed(2)} m`;
    case 'weight_distribution':
      return `${pct(d.chassis.weight_dist_front_pct)} front`;
    case 'roll_stiffness':
      return `${pct(d.chassis.roll_stiffness_front_pct)} front`;
    case 'brakes':
      return `Tier ${d.brakes.size_tier}, ${pct(d.brakes.bias_front_pct)} front`;
    case 'tires':
      return `${d.tires.compound}, ${d.tires.width}`;
  }
}

/** The parts that differ between two designs, in part order. */
export function partsChanged(a: Design, b: Design): Part[] {
  return PARTS.filter((p) => partValue(a, p) !== partValue(b, p));
}

/** Where a part is on the car, in car meters (u forward from the axle midpoint, y right). */
export type PartPlace =
  | { kind: 'region'; contains: (u: number, y: number) => boolean }
  /** A part inside the car: one pin where it sits. */
  | { kind: 'pin'; at: [number, number] }
  /** A dimension: a line with end ticks beside the car, from one point to another. */
  | { kind: 'span'; from: [number, number]; to: [number, number] };

export function partPlace(m: GtModel, p: Part): PartPlace {
  const wheel = (u: number, y: number) =>
    [m.xF, m.xR].some((ax) => Math.abs(u - ax) <= m.tireL / 2 + 0.05) &&
    Math.abs(y) >= m.half - 0.55;
  switch (p) {
    case 'front_wing':
      return { kind: 'region', contains: (u) => u >= m.frontBody - 0.32 };
    case 'rear_wing': {
      const w = m.wing;
      const lead = w ? w.lead : -m.rearBody + 0.3;
      return { kind: 'region', contains: (u) => u <= lead + 0.05 };
    }
    case 'body_style':
      return { kind: 'region', contains: () => true };
    case 'wheelbase': {
      // Along the car, axle to axle, just outside the right-hand wheels.
      const y = m.half + 0.35;
      return { kind: 'span', from: [m.xR, y], to: [m.xF, y] };
    }
    case 'track_width': {
      // Across the car, wheel centre to wheel centre, just behind the tail.
      const u = -m.rear - 0.35;
      const t = m.design.chassis.track_width_m / 2;
      return { kind: 'span', from: [u, -t], to: [u, t] };
    }
    case 'tires':
      return { kind: 'region', contains: wheel };
    // One pin per part inside the car, each at its own place and in its own
    // shape (PIN_SHAPE), so a turn that changes several shows distinct marks.
    case 'engine_tier':
      // The engine bay: ahead of the cabin, or behind it on the mid-engined fastback.
      return {
        kind: 'pin',
        at: m.variant === 'fastback' ? [(m.bl + m.xR) / 2 + 0.15, 0] : [(m.xF + m.ws) / 2, 0],
      };
    case 'drivetrain': {
      // The differential, just inboard of the driven axle, right of centre; an
      // all-wheel-drive car's centre coupling.
      const dt = m.design.powertrain.drivetrain;
      const u = dt === 'FWD' ? m.xF - 0.3 : dt === 'RWD' ? m.xR + 0.3 : (m.xF + m.xR) / 2;
      return { kind: 'pin', at: [u, 0.32] };
    }
    case 'gears':
      // The transaxle, just behind the rear axle.
      return { kind: 'pin', at: [m.xR - 0.34, 0] };
    case 'weight_distribution': {
      // The centre of mass, where the split puts it along the wheelbase, left of centre.
      const wd = m.design.chassis.weight_dist_front_pct / 100;
      return { kind: 'pin', at: [m.xR + (m.xF - m.xR) * wd, -0.32] };
    }
    case 'roll_stiffness':
      // The front anti-roll bar, across the car just ahead of the front axle.
      return { kind: 'pin', at: [m.xF + 0.3, 0] };
    case 'brakes':
      // The front brake disc, inside the front wheel on the left.
      return { kind: 'pin', at: [m.xF, -(m.half - 0.3)] };
  }
}

/** The shape of each pin, on the car and in its row's swatch: a hint of the part itself. */
export type PinShape = 'block' | 'diamond' | 'triangle' | 'cross' | 'bar' | 'ring';
export const PIN_SHAPE: Partial<Record<Part, PinShape>> = {
  engine_tier: 'block',
  drivetrain: 'diamond',
  gears: 'triangle',
  weight_distribution: 'cross',
  roll_stiffness: 'bar',
  brakes: 'ring',
};

/** How a part is marked on the car: a pin, an outline, or a dimension line. */
export function partMark(p: Part): 'pin' | 'outline' | 'span' {
  if (p === 'wheelbase' || p === 'track_width') return 'span';
  return OUTSIDE.has(p) ? 'outline' : 'pin';
}

/** One step of a build: the design after it, and who made the change (none for the starting car). */
export interface ChangeStep {
  design: Design;
  role: Role | null;
  /** What the role said about it, for the caption. */
  note?: string;
}

/** How long a change takes to settle, in steps of the sequence (DESIGN.md section 9). */
export const SETTLE = 0.3;

export interface ChangeFrame {
  /** The step on screen. */
  index: number;
  from: Design;
  to: Design;
  role: Role | null;
  parts: Part[];
  /** 0 to 1: how far the car has gone from `from` to `to`, eased out. */
  mix: number;
  /** 0 to 1: how strong the owner's highlight is. */
  highlight: number;
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * The car at a scrub position: step `floor(pos)`, settled once `pos` is SETTLE
 * past it. A pure function of the position, so a still frame and a playing
 * one agree and a scrub interrupts nothing.
 */
export function changeAt(steps: readonly ChangeStep[], pos: number): ChangeFrame {
  const n = steps.length;
  const p = Math.min(Math.max(0, pos), n - 1);
  const index = Math.floor(p + 1e-9);
  const cur = steps[index]!;
  const prev = steps[Math.max(0, index - 1)]!;
  const local = index === 0 ? 1 : p - index;
  const t = index === n - 1 && p >= n - 1 ? 1 : Math.min(1, local / SETTLE);
  const parts = index === 0 ? [] : partsChanged(prev.design, cur.design);
  return {
    index,
    from: prev.design,
    to: cur.design,
    role: index === 0 ? null : cur.role,
    parts,
    mix: index === 0 ? 1 : easeOut(t),
    highlight: parts.length ? easeOut(t) : 0,
  };
}

// Color-vision simulation (Machado, Oliveira and Fernandes 2009, severity 1),
// applied in linear sRGB, for checking the role colors.
const MACHADO = {
  protan: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deutan: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritan: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
} as const;
export type Vision = 'normal' | keyof typeof MACHADO;
export const VISIONS: Vision[] = ['normal', 'protan', 'deutan', 'tritan'];

const lin = (v: number) => {
  const x = v / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
const gam = (v: number) => {
  const x = Math.min(1, Math.max(0, v));
  return Math.round((x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055) * 255);
};

export function simulate(hex: string, vision: Vision): string {
  if (vision === 'normal') return hex;
  const rgb = hexToRgb(hex).map(lin);
  const M = MACHADO[vision];
  const [r, g, b] = rgb as [number, number, number];
  const out = M.map(([x, y, z]) => x * r + y * g + z * b);
  return rgbToHex(out.map(gam));
}

/** Distance in OKLab between two colors. */
export function oklabDistance(a: string, b: string): number {
  const p = rgbToOklch(hexToRgb(a));
  const q = rgbToOklch(hexToRgb(b));
  const ax = p.c * Math.cos((p.h * Math.PI) / 180);
  const ay = p.c * Math.sin((p.h * Math.PI) / 180);
  const bx = q.c * Math.cos((q.h * Math.PI) / 180);
  const by = q.c * Math.sin((q.h * Math.PI) / 180);
  return Math.hypot(p.l - q.l, ax - bx, ay - by);
}
