/**
 * Top-down car artwork built from a design. Returns plain shapes in meters,
 * car facing +x, so the same drawing feeds the PixiJS race view and the SVG car
 * renders in the garage and entry pages.
 *
 * What visibly comes from the spec:
 * - length and wheel positions from the wheelbase
 * - width and wheel spacing from the track width
 * - tire width from the tire width choice
 * - front and rear wing chord and span from the wing percentages (0% = no wing)
 * - silhouette from the body style
 * - primary, secondary, and accent colors, and the race number
 */
import type { Design } from '@paddock/shared';
import { liveryRim } from '../lib/palette';

export type CarShape =
  | {
      type: 'poly';
      points: number[];
      fill: string;
      alpha?: number;
      /** An outline, in meters: a rim on a livery too dark to stand off the asphalt. */
      stroke?: { color: string; width: number };
    }
  | {
      type: 'rect';
      x: number;
      y: number;
      w: number;
      h: number;
      r?: number;
      fill: string;
      alpha?: number;
    }
  | { type: 'ellipse'; x: number; y: number; rx: number; ry: number; fill: string; alpha?: number }
  | { type: 'number'; x: number; y: number; r: number; text: string; fill: string; ink: string };

export interface CarArt {
  shapes: CarShape[];
  /** Bounding box in meters, for framing. */
  minX: number;
  maxX: number;
  halfWidth: number;
}

/** Tire widths by choice, m: what the drawing uses for its tires. */
export const TIRE_WIDTH_M = { narrow: 0.25, standard: 0.31, wide: 0.39 } as const;

const TIRE_LENGTH = 0.66;
const TIRE = '#262a33';
const TIRE_HUB = '#4b5263';
const GLASS = '#0a0d14';

function rect(
  cx: number,
  cy: number,
  w: number,
  h: number,
  fill: string,
  r = 0,
  alpha?: number,
): CarShape {
  return {
    type: 'rect',
    x: cx - w / 2,
    y: cy - h / 2,
    w,
    h,
    r,
    fill,
    ...(alpha !== undefined ? { alpha } : {}),
  };
}

/** Mirror a list of [x, y] points from the right side to make a symmetric polygon. */
function symmetric(right: [number, number][]): number[] {
  const pts: number[] = [];
  for (const [x, y] of right) pts.push(x, y);
  for (let i = right.length - 1; i >= 0; i--) {
    const p = right[i];
    if (p) pts.push(p[0], -p[1]);
  }
  return pts;
}

function wheels(xF: number, xR: number, tw: number, tireW: number): CarShape[] {
  const out: CarShape[] = [];
  for (const x of [xF, xR]) {
    for (const side of [-1, 1]) {
      out.push(rect(x, (side * tw) / 2, TIRE_LENGTH, tireW, TIRE, 0.08));
      out.push(rect(x, (side * tw) / 2, TIRE_LENGTH * 0.42, tireW * 0.34, TIRE_HUB, 0.03));
    }
  }
  return out;
}

function frontWing(
  x: number,
  span: number,
  pct: number,
  accent: string,
  secondary: string,
): CarShape[] {
  if (pct <= 0) return [];
  const chord = 0.1 + 0.62 * (pct / 100);
  const out: CarShape[] = [rect(x + chord / 2, 0, chord, span, accent, 0.04)];
  // Extra flap elements make high-downforce wings read as busier, not just deeper.
  const flaps = pct >= 66 ? 2 : pct >= 33 ? 1 : 0;
  for (let i = 1; i <= flaps; i++) {
    const fx = x + chord * (i / (flaps + 1));
    out.push(rect(fx, 0, 0.035, span * 0.92, secondary, 0, 0.75));
  }
  out.push(rect(x + chord / 2, span / 2, chord + 0.08, 0.06, secondary));
  out.push(rect(x + chord / 2, -span / 2, chord + 0.08, 0.06, secondary));
  return out;
}

function rearWing(
  x: number,
  span: number,
  pct: number,
  accent: string,
  secondary: string,
): CarShape[] {
  if (pct <= 0) return [];
  const chord = 0.1 + 0.68 * (pct / 100);
  const out: CarShape[] = [rect(x - chord / 2, 0, chord, span, accent, 0.04)];
  const flaps = pct >= 66 ? 2 : pct >= 33 ? 1 : 0;
  for (let i = 1; i <= flaps; i++) {
    out.push(rect(x - chord * (i / (flaps + 1)), 0, 0.035, span * 0.92, secondary, 0, 0.75));
  }
  out.push(rect(x - chord / 2, span / 2, chord + 0.1, 0.07, secondary));
  out.push(rect(x - chord / 2, -span / 2, chord + 0.1, 0.07, secondary));
  return out;
}

/** The contact rectangle a race replay carries, from the center of gravity (SIM_API "Body"). */
export interface CarBody {
  front_m: number;
  rear_m: number;
  width_m: number;
}

/**
 * Where the axles sit along the car, in meters from the point a replay
 * positions (+ forward). With a body the replay position is the center of
 * gravity, so the axles sit by the weight distribution; without one the
 * drawing is centered between them, as it always was.
 */
export function axleOffsets(design: Design, body?: CarBody): { front: number; rear: number } {
  const wb = design.chassis.wheelbase_m;
  if (!body) return { front: wb / 2, rear: -wb / 2 };
  const wd = design.chassis.weight_dist_front_pct / 100;
  return { front: wb * (1 - wd), rear: -wb * wd };
}

/**
 * The drawing of a car, facing +x. Given the replay's body, the drawing is
 * fitted to it exactly: the wheels sit on the true axles around the center
 * of gravity, the nose ends at `front_m`, the tail at `rear_m`, and the
 * widest point is `width_m`, so two cars drawn touching are touching in the
 * simulator. The overhangs ahead of the front axle and behind the rear axle
 * stretch or shrink to reach the body; between the axles nothing changes.
 */
export function buildCarArt(design: Design, body?: CarBody): CarArt {
  const art = drawCar(design);
  return body ? fitToBody(art, design, body) : art;
}

/**
 * Where the drawn wheels are, for marks, smoke and trails: the axle offsets
 * from the replay position and the distance between the left and right
 * wheel centers.
 */
export function wheelGeometry(
  design: Design,
  body?: CarBody,
): { front: number; rear: number; track: number } {
  const axles = axleOffsets(design, body);
  const tw = design.chassis.track_width_m;
  if (!body) return { ...axles, track: tw };
  const sy = body.width_m / 2 / extents(drawCar(design).shapes).halfWidth;
  return { ...axles, track: tw * sy };
}

function fitToBody(art: CarArt, design: Design, body: CarBody): CarArt {
  const wb = design.chassis.wheelbase_m;
  const axles = axleOffsets(design, body);
  // The drawing is centered between the axles; move it onto the center of gravity.
  const shift = axles.front - wb / 2;
  const xF = axles.front;
  const xR = axles.rear;
  // Parts centered on an axle (tires, hubs, suspension arms) keep their size
  // and stay on it; everything else beyond the axles is fitted to the body.
  const onAxle = (sh: CarShape): boolean =>
    sh.type === 'rect' && [wb / 2, -wb / 2].some((ax) => Math.abs(sh.x + sh.w / 2 - ax) < 1e-9);
  const ext = extents(art.shapes.filter((sh) => !onAxle(sh)));
  const maxX = ext.maxX + shift;
  const minX = ext.minX + shift;
  const front = maxX > xF ? (body.front_m - xF) / (maxX - xF) : 1;
  const rear = minX < xR ? (body.rear_m + xR) / (xR - minX) : 1;
  const sy = body.width_m / 2 / extents(art.shapes).halfWidth;
  const mx = (x0: number): number => {
    const x = x0 + shift;
    if (x > xF) return xF + (x - xF) * front;
    if (x < xR) return xR - (xR - x) * rear;
    return x;
  };
  const slope = (x0: number): number => {
    const x = x0 + shift;
    return x > xF ? front : x < xR ? rear : 1;
  };
  const shapes = art.shapes.map((sh): CarShape => {
    switch (sh.type) {
      case 'poly': {
        const points = sh.points.map((v, i) => (i % 2 === 0 ? mx(v) : v * sy));
        return { ...sh, points };
      }
      case 'rect': {
        if (onAxle(sh)) return { ...sh, x: sh.x + shift, y: sh.y * sy, h: sh.h * sy };
        const x0 = mx(sh.x);
        const x1 = mx(sh.x + sh.w);
        return { ...sh, x: x0, w: x1 - x0, y: sh.y * sy, h: sh.h * sy };
      }
      case 'ellipse':
        return { ...sh, x: mx(sh.x), y: sh.y * sy, rx: sh.rx * slope(sh.x), ry: sh.ry * sy };
      case 'number':
        return { ...sh, x: mx(sh.x), y: sh.y * sy, r: sh.r * Math.min(slope(sh.x), sy) };
    }
  });
  return { shapes, minX: -body.rear_m, maxX: body.front_m, halfWidth: body.width_m / 2 };
}

/** The true extents of the drawn shapes, in meters, rims left out. */
export function extents(shapes: CarShape[]): { minX: number; maxX: number; halfWidth: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let half = 0;
  const add = (x: number, y: number) => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    half = Math.max(half, Math.abs(y));
  };
  for (const sh of shapes) {
    if (sh.type === 'poly')
      for (let i = 0; i < sh.points.length; i += 2) add(sh.points[i]!, sh.points[i + 1]!);
    else if (sh.type === 'rect') {
      add(sh.x, sh.y);
      add(sh.x + sh.w, sh.y + sh.h);
    } else if (sh.type === 'ellipse') {
      add(sh.x - sh.rx, sh.y - sh.ry);
      add(sh.x + sh.rx, sh.y + sh.ry);
    } else {
      add(sh.x - sh.r, sh.y - sh.r);
      add(sh.x + sh.r, sh.y + sh.r);
    }
  }
  return { minX, maxX, halfWidth: half };
}

function drawCar(design: Design): CarArt {
  const wb = design.chassis.wheelbase_m;
  const tw = design.chassis.track_width_m;
  const tireW = TIRE_WIDTH_M[design.tires.width];
  const fw = design.aero.front_wing_pct;
  const rw = design.aero.rear_wing_pct;
  const c = design.cosmetic ?? {};
  const primary = c.primary_color ?? '#e2e8f0';
  const secondary = c.secondary_color ?? '#1e293b';
  const accent = c.accent_color ?? '#f472b6';
  const style = c.body_style ?? 'open_wheel';
  const number = c.number !== undefined ? String(c.number) : '';
  const xF = wb / 2;
  const xR = -wb / 2;
  const fwChord = 0.1 + 0.62 * (fw / 100);
  const rwChord = 0.1 + 0.68 * (rw / 100);
  const shapes: CarShape[] = [];
  let minX: number;
  let maxX: number;
  let halfWidth = tw / 2 + tireW / 2;

  if (style === 'open_wheel') {
    const podW = Math.min(tw - tireW - 0.18, 1.25) / 2;
    shapes.push(...wheels(xF, xR, tw, tireW));
    // Suspension arms.
    for (const x of [xF, xR]) {
      shapes.push(rect(x, 0, 0.07, tw - tireW * 0.4, secondary, 0, 0.9));
    }
    const noseTip = xF + 0.55;
    shapes.push({
      type: 'poly',
      fill: primary,
      points: symmetric([
        [noseTip, 0.1],
        [xF - 0.1, 0.2],
        [xF - 0.55, 0.36],
        [xF - 0.75, podW],
        [xR + 0.55, podW],
        [xR + 0.15, 0.3],
        [xR - 0.32, 0.18],
      ]),
    });
    // Livery: secondary spine, accent pinstripes.
    shapes.push({
      type: 'poly',
      fill: secondary,
      points: symmetric([
        [noseTip - 0.05, 0.035],
        [xF - 0.6, 0.09],
        [xR + 0.2, 0.09],
        [xR - 0.28, 0.05],
      ]),
    });
    shapes.push(rect((xF + xR) / 2 - 0.1, podW - 0.06, wb - 1.3, 0.05, accent));
    shapes.push(rect((xF + xR) / 2 - 0.1, -podW + 0.06, wb - 1.3, 0.05, accent));
    shapes.push({ type: 'ellipse', x: xF - 0.95, y: 0, rx: 0.42, ry: 0.2, fill: GLASS });
    shapes.push({ type: 'ellipse', x: xF - 0.9, y: 0, rx: 0.14, ry: 0.12, fill: accent });
    shapes.push(...frontWing(noseTip - 0.05, tw + tireW * 0.7, fw, accent, secondary));
    shapes.push(...rearWing(xR - 0.3, Math.min(1.05, tw * 0.62), rw, accent, secondary));
    if (number)
      shapes.push({
        type: 'number',
        x: xF - 0.15,
        y: 0,
        r: 0.17,
        text: number,
        fill: '#f8fafc',
        ink: '#0b0d12',
      });
    maxX = Math.max(noseTip + (fw > 0 ? fwChord : 0), xF + TIRE_LENGTH / 2);
    minX = xR - 0.3 - (rw > 0 ? rwChord : 0.1);
  } else if (style === 'prototype') {
    // A closed-cockpit prototype: a tapered nose, the four fenders shaped
    // into the outline with a waist between them, a canopy that comes to a
    // point forward and ends square, and a squarer tail. The front reads as
    // the front at any size.
    const half = tw / 2 + tireW / 2 + 0.06;
    const front = xF + 0.8;
    const rear = xR - 0.6;
    const waist = half * 0.76;
    shapes.push(...wheels(xF, xR, tw, tireW));
    shapes.push({
      type: 'poly',
      fill: primary,
      points: symmetric([
        [front, half * 0.3],
        [front - 0.22, half * 0.52],
        [xF + 0.42, half * 0.8],
        [xF + 0.18, half],
        [xF - 0.32, half],
        [xF - 0.62, waist],
        [xR + 0.62, waist],
        [xR + 0.36, half],
        [xR - 0.3, half],
        [rear + 0.08, half * 0.9],
        [rear, half * 0.84],
      ]),
    });
    // The fender tops in the secondary color, following the outline.
    for (const [x0, x1] of [
      [xF - 0.3, xF + 0.2],
      [xR - 0.28, xR + 0.34],
    ] as const) {
      shapes.push({
        type: 'poly',
        fill: secondary,
        alpha: 0.7,
        points: [x1, half * 0.97, x0, half * 0.97, x0, half * 0.82, x1, half * 0.82],
      });
      shapes.push({
        type: 'poly',
        fill: secondary,
        alpha: 0.7,
        points: [x1, -half * 0.97, x0, -half * 0.97, x0, -half * 0.82, x1, -half * 0.82],
      });
    }
    // An accent stripe that narrows toward the nose.
    shapes.push({
      type: 'poly',
      fill: accent,
      points: symmetric([
        [front - 0.04, 0.035],
        [rear + 0.1, 0.09],
      ]),
    });
    // Canopy: pointed forward, square at the back.
    shapes.push({
      type: 'poly',
      fill: GLASS,
      points: symmetric([
        [xF - 0.2, 0.07],
        [xF - 0.48, 0.3],
        [xF - 0.8, 0.42],
        [-0.3, 0.42],
        [-0.36, 0.36],
      ]),
    });
    if (fw > 0) {
      const lip = 0.06 + 0.4 * (fw / 100);
      shapes.push(rect(front + lip / 2 - 0.04, 0, lip, half * 1.5, accent, 0.05));
    }
    shapes.push(...rearWing(rear + 0.05, half * 1.8, rw, accent, secondary));
    if (number)
      shapes.push({
        type: 'number',
        x: xF + 0.12,
        y: 0,
        r: 0.26,
        text: number,
        fill: '#f8fafc',
        ink: '#0b0d12',
      });
    halfWidth = Math.max(halfWidth, half);
    maxX = front + (fw > 0 ? 0.06 + 0.4 * (fw / 100) : 0);
    minX = rear + 0.05 - (rw > 0 ? rwChord : 0);
  } else if (style === 'wedge') {
    const rearHalf = tw / 2 + tireW * 0.2;
    const nose = xF + 0.95;
    shapes.push(...wheels(xF, xR, tw, tireW));
    shapes.push({
      type: 'poly',
      fill: primary,
      points: symmetric([
        [nose, 0.05],
        [xF + 0.2, 0.32],
        [xF - 0.4, tw / 2 - tireW * 0.75],
        [xR + 0.5, rearHalf],
        [xR - 0.45, rearHalf],
      ]),
    });
    shapes.push({
      type: 'poly',
      fill: secondary,
      points: symmetric([
        [nose - 0.1, 0.03],
        [xF - 0.1, 0.22],
        [xR - 0.4, rearHalf * 0.55],
      ]),
      alpha: 0.85,
    });
    shapes.push({
      type: 'poly',
      fill: accent,
      points: [nose - 0.12, 0, xR - 0.42, rearHalf * 0.12, xR - 0.42, -rearHalf * 0.12],
    });
    shapes.push({
      type: 'poly',
      fill: GLASS,
      points: symmetric([
        [xF - 0.2, 0.08],
        [xF - 0.5, 0.36],
        [-0.3, 0.42],
        [-0.45, 0.2],
      ]),
    });
    shapes.push(...frontWing(nose - 0.4, tw * 0.75, fw, accent, secondary));
    shapes.push(...rearWing(xR - 0.4, rearHalf * 1.7, rw, accent, secondary));
    if (number)
      shapes.push({
        type: 'number',
        x: xR + 0.2,
        y: 0,
        r: 0.22,
        text: number,
        fill: '#f8fafc',
        ink: '#0b0d12',
      });
    halfWidth = Math.max(halfWidth, rearHalf);
    maxX = nose - 0.4 + (fw > 0 ? Math.max(fwChord, 0.4) : 0.4);
    minX = xR - 0.45 - (rw > 0 ? rwChord : 0);
  } else {
    // roadster
    const half = tw / 2 + tireW * 0.15;
    const front = xF + 0.75;
    const rear = xR - 0.6;
    shapes.push(...wheels(xF, xR, tw, tireW));
    shapes.push({
      type: 'poly',
      fill: primary,
      points: symmetric([
        [front, 0.15],
        [front - 0.12, half * 0.55],
        [xF - 0.1, half * 0.95],
        [xF - 0.55, half * 0.78],
        [xR + 0.55, half * 0.78],
        [xR + 0.05, half * 0.95],
        [rear + 0.12, half * 0.8],
        [rear, half * 0.4],
      ]),
    });
    shapes.push(rect((front + rear) / 2, half * 0.32, front - rear - 0.5, 0.12, secondary));
    shapes.push(rect((front + rear) / 2, -half * 0.32, front - rear - 0.5, 0.12, secondary));
    // Windscreen and two seats.
    shapes.push(rect(0.15, 0, 0.08, half * 1.2, accent, 0.04));
    shapes.push({ type: 'ellipse', x: -0.25, y: half * 0.28, rx: 0.3, ry: 0.2, fill: GLASS });
    shapes.push({ type: 'ellipse', x: -0.25, y: -half * 0.28, rx: 0.3, ry: 0.2, fill: GLASS });
    shapes.push(...frontWing(front - 0.05, half * 1.6, fw, accent, secondary));
    shapes.push(...rearWing(rear + 0.1, half * 1.5, rw, accent, secondary));
    if (number)
      shapes.push({
        type: 'number',
        x: xF - 0.3,
        y: 0,
        r: 0.22,
        text: number,
        fill: '#f8fafc',
        ink: '#0b0d12',
      });
    maxX = front - 0.05 + (fw > 0 ? fwChord : 0.05);
    minX = rear + 0.1 - (rw > 0 ? rwChord : 0);
  }
  // A dark livery disappears into the asphalt: give its body a rim in a
  // lifted tint of itself, so the silhouette holds without a bigger halo.
  const rim = liveryRim(primary);
  if (rim) {
    const body = shapes.find((sh) => sh.type === 'poly' && sh.fill === primary);
    if (body && body.type === 'poly') body.stroke = { color: rim, width: RIM_WIDTH };
  }
  return { shapes, minX, maxX, halfWidth };
}

/** The dark-livery rim, in meters. */
const RIM_WIDTH = 0.12;
