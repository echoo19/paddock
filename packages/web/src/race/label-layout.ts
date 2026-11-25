/**
 * Car labels on the race canvas, laid out so they never overlap
 * (DESIGN.md section 4, "Car labels").
 *
 * - Every label has a fixed size, so the layout needs no DOM measurement and
 *   the same inputs always give the same layout.
 * - Labels are placed in priority order: the followed car, the leader, then
 *   race order. Race order changes only at an overtake, so two cars side by
 *   side do not trade places frame to frame.
 * - Each label takes the first slot, from a fixed list, that does not touch a
 *   label already placed or another car's body and stays inside the viewport: above its car, raised
 *   one step, beside, raised two steps, below. A label away from its home slot
 *   gets a leader line back to its car.
 * - A label that fits nowhere is left off: when a pack is too dense to label
 *   every car, the followed car, the leader, and the cars nearest them in the
 *   race keep theirs.
 *
 * A pure function of (anchors, priorities, viewport): the race stage feeds it
 * the car positions for the replay time on screen, so a seek to the same time
 * gives the same layout.
 */

import { cameraAt, worldToScreen, type CameraMode, type View, type Viewport } from './camera';

/**
 * Slots are decided at steps of DECIDE_S replay seconds and held for the whole
 * step, so a label keeps its slot for at least that long and never flicks.
 * Each decision is tested against every label's box swept from SWEEP_BACK_S
 * before the step to its end, sampled every SWEEP_EVERY_S: the replay is known
 * ahead, so the choice is clear for the whole step, and a label that just left
 * a conflict waits a moment before going home.
 */
export const DECIDE_S = 0.25;
const SWEEP_BACK_S = 0.15;
const SWEEP_EVERY_S = 0.05;
import { poseAt, type ReplayIndex } from './replay-index';
import { orderAt } from './tower';

/** Width of the position box and the code box, and the label height, in CSS pixels. */
export const LABEL_POS_W = 16;
export const LABEL_CODE_W = 32;
export const LABEL_H = 18;
/** Space kept between two labels, and between a label and the viewport edge. */
const MARGIN = 2;
/** Gap between a car's top and its label in the home slot. */
const LIFT = 14;

export interface LabelAnchor {
  car: number;
  /** The car's center on screen. */
  x: number;
  y: number;
  /** Half the car's length on screen, px: how far its body reaches from the center. */
  reach: number;
  /** Label width (with or without the position box). */
  w: number;
  /** Lower is placed first. */
  priority: number;
  /** Off screen: never shown. */
  offscreen?: boolean;
  /**
   * Where the car was on screen over the last moments, as offsets from (x, y).
   * Slots are tested against the box swept over these too, so a label leaves
   * its home slot as soon as a neighbour arrives but comes back only once the
   * way has been clear for that long: no flicking at the edge of a conflict.
   */
  trail?: { dx: number; dy: number }[];
  /**
   * The car's body on screen (the box around its contact rectangle). Other
   * cars' labels stay off it, so a label never sits on a car it does not name.
   */
  body?: Box;
}

export interface LabelPlacement {
  car: number;
  visible: boolean;
  /** Top-left of the label, whole pixels. */
  x: number;
  y: number;
  /** Index of the slot used; 0 is home, above the car. */
  slot: number;
  /** Where a leader line from the car meets the label, when the label is displaced. */
  leash?: { x1: number; y1: number; x2: number; y2: number };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.w + MARGIN &&
  b.x < a.x + a.w + MARGIN &&
  a.y < b.y + b.h + MARGIN &&
  b.y < a.y + a.h + MARGIN;

/** Candidate slots for one label, home first: up, up again, beside, below. */
export function slots(a: LabelAnchor): Box[] {
  const top = a.y - a.reach - LIFT - LABEL_H;
  const step = LABEL_H + MARGIN * 2;
  const cx = a.x - a.w / 2;
  const side = a.w / 2 + MARGIN * 3;
  return [
    { x: cx, y: top, w: a.w, h: LABEL_H },
    { x: cx, y: top - step, w: a.w, h: LABEL_H },
    { x: cx, y: top - step * 2, w: a.w, h: LABEL_H },
    { x: cx + side, y: top - step / 2, w: a.w, h: LABEL_H },
    { x: cx - side, y: top - step / 2, w: a.w, h: LABEL_H },
    { x: cx, y: a.y + a.reach + LIFT, w: a.w, h: LABEL_H },
  ];
}

/** The box covering `box` at every offset of the trail (and where it is now). */
function sweep(box: Box, trail: { dx: number; dy: number }[] | undefined): Box {
  if (!trail || trail.length === 0) return box;
  let x0 = box.x;
  let y0 = box.y;
  let x1 = box.x + box.w;
  let y1 = box.y + box.h;
  for (const o of trail) {
    x0 = Math.min(x0, box.x + o.dx);
    y0 = Math.min(y0, box.y + o.dy);
    x1 = Math.max(x1, box.x + box.w + o.dx);
    y1 = Math.max(y1, box.y + box.h + o.dy);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function layoutLabels(
  anchors: LabelAnchor[],
  viewport: { width: number; height: number },
  /** Areas labels must stay out of (the broadcast panels), in the same pixels. */
  blocked: Box[] = [],
): LabelPlacement[] {
  const order = [...anchors].sort((a, b) => a.priority - b.priority || a.car - b.car);
  const placed: Box[] = [...blocked];
  const bodies = anchors
    .filter((a) => a.body && !a.offscreen)
    .map((a) => ({ car: a.car, box: sweep(a.body!, a.trail) }));
  const onBody = (car: number, box: Box) =>
    bodies.some(
      (b) =>
        b.car !== car &&
        box.x < b.box.x + b.box.w &&
        b.box.x < box.x + box.w &&
        box.y < b.box.y + b.box.h &&
        b.box.y < box.y + box.h,
    );
  const out = new Map<number, LabelPlacement>();
  for (const a of order) {
    let chosen: { box: Box; swept: Box; slot: number } | undefined;
    if (!a.offscreen) {
      const candidates = slots(a);
      // The followed car and the leader always keep a label when one fits
      // among the others: off other cars' bodies if it can be, on one if not.
      const passes = a.priority <= 1 ? [true, false] : [true];
      for (const avoidBodies of passes) {
        for (let i = 0; i < candidates.length && !chosen; i++) {
          const raw = candidates[i]!;
          const box = { ...raw, x: Math.round(raw.x), y: Math.round(raw.y) };
          const swept = sweep(box, a.trail);
          // The whole sweep stays inside the viewport, so a label at the edge
          // keeps or loses its place for a whole step, not frame by frame.
          const inside =
            swept.x >= MARGIN &&
            swept.y >= MARGIN &&
            swept.x + swept.w <= viewport.width - MARGIN &&
            swept.y + swept.h <= viewport.height - MARGIN;
          if (
            inside &&
            !placed.some((p) => overlaps(p, swept)) &&
            !(avoidBodies && onBody(a.car, swept))
          )
            chosen = { box, swept, slot: i };
        }
        if (chosen) break;
      }
    }
    if (!chosen) {
      out.set(a.car, { car: a.car, visible: false, x: 0, y: 0, slot: -1 });
      continue;
    }
    const { box, slot } = chosen;
    placed.push(chosen.swept);
    out.set(a.car, {
      car: a.car,
      visible: true,
      x: box.x,
      y: box.y,
      slot,
      ...leashFor(a, box, slot),
    });
  }
  return anchors.map((a) => out.get(a.car)!);
}

/** The order labels are placed in: followed car, leader, then race order. */
export function labelPriorities(order: number[], focus: number | null): Map<number, number> {
  const pri = new Map<number, number>();
  order.forEach((car, i) => pri.set(car, i + 2));
  if (order[0] !== undefined) pri.set(order[0], 1);
  if (focus !== null) pri.set(focus, 0);
  return pri;
}

/**
 * The layout the race stage draws at replay time t: slots decided for the
 * step containing t (from every car's sweep through that step, prioritized by
 * the race order at its start), drawn at the cars' positions at t.
 */
export function stageLabelLayout(
  index: ReplayIndex,
  t: number,
  view: View,
  vp: Viewport,
  focus: number | null,
  blocked: Box[] = [],
  /** The camera mode: the sweep follows each car relative to the camera of each moment. */
  mode: CameraMode = { kind: 'leader' },
): LabelPlacement[] {
  const multi = index.cars.length > 1;
  const w = (multi ? LABEL_POS_W : 0) + LABEL_CODE_W;
  const step = Math.floor(t / DECIDE_S + 1e-9) * DECIDE_S;
  const stepView = cameraAt(index, mode, step, vp);
  const pri = labelPriorities(orderAt(index, step), focus);
  const samples: { t: number; view: View }[] = [];
  for (let s = step - SWEEP_BACK_S; s <= step + DECIDE_S + 1e-9; s += SWEEP_EVERY_S) {
    const ts = Math.min(index.duration, Math.max(0, s));
    samples.push({ t: ts, view: cameraAt(index, mode, ts, vp) });
  }
  const screenAt = (car: number, ts: number, v: View) => {
    const p = poseAt(index, car, ts);
    return worldToScreen(v, vp, p.x, p.y);
  };
  const bodyBox = (car: number, ts: number, v: View): Box => {
    const p = poseAt(index, car, ts);
    const info = index.cars[car]!;
    const front = info.body?.front_m ?? info.wheelbase / 2 + 1;
    const rear = info.body?.rear_m ?? info.wheelbase / 2 + 0.8;
    const half = (info.body?.width_m ?? info.trackWidth + info.tireWidth) / 2;
    const c = Math.cos(p.heading);
    const sn = Math.sin(p.heading);
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const [u, w] of [
      [front, half],
      [front, -half],
      [-rear, half],
      [-rear, -half],
    ] as const) {
      const [sx, sy] = worldToScreen(v, vp, p.x + c * u - sn * w, p.y + sn * u + c * w);
      x0 = Math.min(x0, sx);
      y0 = Math.min(y0, sy);
      x1 = Math.max(x1, sx);
      y1 = Math.max(y1, sy);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
  const offscreen = (x: number, y: number) =>
    x < -40 || y < -40 || x > vp.width + 40 || y > vp.height + 40;
  // Decide at the start of the step, sweeping each car through it.
  const decision = layoutLabels(
    index.cars.map((_, car) => {
      const [x, y] = screenAt(car, step, stepView);
      return {
        car,
        x,
        y,
        reach: stepView.zoom * 1.6,
        w,
        priority: pri.get(car) ?? car + 2,
        offscreen: offscreen(x, y),
        body: bodyBox(car, step, stepView),
        trail: samples.map((smp) => {
          const [sx, sy] = screenAt(car, smp.t, smp.view);
          return { dx: sx - x, dy: sy - y };
        }),
      };
    }),
    vp,
    blocked,
  );
  // Draw at t, in the decided slots.
  return index.cars.map((_, car) => {
    const d = decision[car]!;
    const [x, y] = screenAt(car, t, view);
    const anchor = { car, x, y, reach: view.zoom * 1.6, w, priority: 0 };
    if (!d.visible || offscreen(x, y)) return { car, visible: false, x: 0, y: 0, slot: -1 };
    const raw = slots(anchor)[d.slot]!;
    const box = { ...raw, x: Math.round(raw.x), y: Math.round(raw.y) };
    const inside =
      box.x >= 0 && box.y >= 0 && box.x + box.w <= vp.width && box.y + box.h <= vp.height;
    if (!inside) return { car, visible: false, x: 0, y: 0, slot: -1 };
    return {
      car,
      visible: true,
      x: box.x,
      y: box.y,
      slot: d.slot,
      ...leashFor(anchor, box, d.slot),
    };
  });
}

function leashFor(
  a: { x: number; y: number; reach: number },
  box: Box,
  slot: number,
): { leash?: { x1: number; y1: number; x2: number; y2: number } } {
  if (slot === 0) return {};
  const below = box.y > a.y;
  return {
    leash: {
      x1: Math.round(a.x),
      y1: Math.round(below ? a.y + a.reach : a.y - a.reach),
      x2: Math.round(Math.min(box.x + box.w, Math.max(box.x, a.x))),
      y2: below ? box.y : box.y + box.h,
    },
  };
}
