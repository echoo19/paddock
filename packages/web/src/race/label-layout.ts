// Non-overlapping car labels. Fixed label sizes, so no DOM measurement. A pure function of
// replay, time, camera mode and viewport, so a seek gives the same layout.

import { viewportKey, worldToScreen, type CameraMode, type View, type Viewport } from './camera';
import { renderedView } from '../pixel/pixel-camera';
import { poseAt, type ReplayIndex } from './replay-index';
import { contactMomentAt, orderAt } from './tower';

/**
 * Slots are decided per DECIDE_S step and held for it, so labels never flick. Each decision
 * tests the box swept from SWEEP_BACK_S before the step to its end, so a label that just left
 * a conflict waits a moment before going home.
 */
export const DECIDE_S = 0.25;
const SWEEP_BACK_S = 0.15;
const SWEEP_EVERY_S = 0.05;

/** CSS px. */
export const LABEL_POS_W = 16;
export const LABEL_CODE_W = 32;
export const LABEL_H = 18;
const MARGIN = 2;
export const LABEL_GAP = 6;
/** Replay seconds the two cars of a named contact keep top label priority. */
const CONTACT_LABEL_S = 1.5;

export interface LabelAnchor {
  car: number;
  x: number;
  y: number;
  /** Half the car's length on screen, px. */
  reach: number;
  w: number;
  /** Lower is placed first. */
  priority: number;
  offscreen?: boolean;
  /** Recent screen offsets from (x, y). Slots are tested against the swept box. */
  trail?: { dx: number; dy: number }[];
  /** Screen box of the contact rectangle. Other cars' labels stay off it. */
  body?: Box;
  /** Last step's slot, tried first. */
  prefer?: number;
}

export interface LabelPlacement {
  car: number;
  visible: boolean;
  /** Top-left, whole pixels. */
  x: number;
  y: number;
  /** 0 is home, above the car. */
  slot: number;
  leash?: { x1: number; y1: number; x2: number; y2: number };
  /** Another car this label also names (ghost overlay). */
  shared?: number;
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

/** In preference order. */
export const SLOT = { home: 0, right: 1, left: 2, below: 3, raised: 4, raised2: 5 } as const;

export function slots(a: LabelAnchor): Box[] {
  const b = a.body ?? { x: a.x - a.reach, y: a.y - a.reach, w: a.reach * 2, h: a.reach * 2 };
  // Centered on the drawn body, not the center of gravity.
  const cx = b.x + b.w / 2 - a.w / 2;
  const top = b.y - LABEL_GAP - LABEL_H;
  const step = LABEL_H + MARGIN * 2;
  const mid = b.y + b.h / 2 - LABEL_H / 2;
  return [
    { x: cx, y: top, w: a.w, h: LABEL_H },
    { x: b.x + b.w + LABEL_GAP, y: mid, w: a.w, h: LABEL_H },
    { x: b.x - LABEL_GAP - a.w, y: mid, w: a.w, h: LABEL_H },
    { x: cx, y: b.y + b.h + LABEL_GAP, w: a.w, h: LABEL_H },
    { x: cx, y: top - step, w: a.w, h: LABEL_H },
    { x: cx, y: top - step * 2, w: a.w, h: LABEL_H },
  ];
}

/** The box covering `box` at every trail offset and now. */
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
      const tryOrder = candidates.map((_, i) => i);
      if (a.prefer !== undefined && a.prefer >= 0 && a.prefer < candidates.length) {
        tryOrder.splice(tryOrder.indexOf(a.prefer), 1);
        tryOrder.unshift(a.prefer);
      }
      // The followed car and the front two may sit on another car's body if nothing else fits.
      const passes = a.priority < 2 ? [true, false] : [true];
      for (const avoidBodies of passes) {
        for (const i of tryOrder) {
          if (chosen) break;
          const raw = candidates[i]!;
          const box = { ...raw, x: Math.round(raw.x), y: Math.round(raw.y) };
          const swept = sweep(box, a.trail);
          // The whole sweep must fit, so an edge label changes per step, not per frame.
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

/** The followed car, the front two, a named contact's two cars, then race order. */
export function labelPriorities(
  order: number[],
  focus: number | null,
  contact: [number, number] | null = null,
): Map<number, number> {
  const pri = new Map<number, number>();
  order.forEach((car, i) => pri.set(car, i + 2));
  if (contact) {
    pri.set(contact[0], Math.min(pri.get(contact[0]) ?? 99, 1.8));
    pri.set(contact[1], Math.min(pri.get(contact[1]) ?? 99, 1.9));
  }
  if (order[1] !== undefined) pri.set(order[1], 1.5);
  if (order[0] !== undefined) pri.set(order[0], 1);
  if (focus !== null) pri.set(focus, 0);
  return pri;
}

function bodyBox(index: ReplayIndex, car: number, ts: number, v: View, vp: Viewport): Box {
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
}

const boxesMeet = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function drawnCamera(index: ReplayIndex, mode: CameraMode, ts: number, vp: Viewport): View {
  return renderedView(index, mode, ts, vp).view;
}

interface StepDecision {
  placements: LabelPlacement[];
  shared: boolean;
}

const decisions = new WeakMap<ReplayIndex, Map<string, StepDecision>>();

function decideStep(
  index: ReplayIndex,
  step: number,
  vp: Viewport,
  focus: number | null,
  blocked: Box[],
  mode: CameraMode,
  ghost: number | null,
  withMemory: boolean,
): StepDecision {
  let cache = decisions.get(index);
  if (!cache) decisions.set(index, (cache = new Map<string, StepDecision>()));
  const key = [
    step.toFixed(3),
    JSON.stringify(mode),
    focus,
    ghost,
    withMemory ? 'm' : '',
    viewportKey(vp),
    blocked
      .map((b) => `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.w)},${Math.round(b.h)}`)
      .join(';'),
  ].join('|');
  const hit = cache.get(key);
  if (hit) return hit;

  const multi = index.cars.length > 1;
  const w = (multi && ghost === null ? LABEL_POS_W : 0) + LABEL_CODE_W;
  const stepView = drawnCamera(index, mode, step, vp);
  const contact = contactMomentAt(index, step, focus);
  const pair: [number, number] | null =
    contact && step - contact.at < CONTACT_LABEL_S ? [contact.car, contact.other] : null;
  const pri = labelPriorities(orderAt(index, step), focus, pair);
  const samples: { t: number; view: View }[] = [];
  for (let s = step - SWEEP_BACK_S; s <= step + DECIDE_S + 1e-9; s += SWEEP_EVERY_S) {
    const ts = Math.min(index.duration, Math.max(0, s));
    const view = drawnCamera(index, mode, ts, vp);
    // A zoom change is a cut; frames at another zoom say nothing about this step.
    if (view.zoom === stepView.zoom) samples.push({ t: ts, view });
  }
  const screenAt = (car: number, ts: number, v: View) => {
    const p = poseAt(index, car, ts);
    return worldToScreen(v, vp, p.x, p.y);
  };
  const offscreen = (x: number, y: number) =>
    x < -40 || y < -40 || x > vp.width + 40 || y > vp.height + 40;

  // Ghost overlay: one label names both cars only if their bodies meet for the whole step,
  // else it would go on naming both after they visibly parted.
  let shared = false;
  if (ghost !== null && index.cars.length === 2) {
    const solid = 1 - ghost;
    shared = samples.every((smp) =>
      boxesMeet(
        bodyBox(index, solid, smp.t, smp.view, vp),
        bodyBox(index, ghost, smp.t, smp.view, vp),
      ),
    );
  }

  const prev =
    withMemory && step >= DECIDE_S
      ? decideStep(index, step - DECIDE_S, vp, focus, blocked, mode, ghost, false).placements
      : null;
  const anchors: LabelAnchor[] = index.cars.map((_, car) => {
    const [x, y] = screenAt(car, step, stepView);
    const before = prev?.[car];
    const prefer = before?.visible ? before.slot : undefined;
    return {
      car,
      x,
      y,
      reach: 0,
      w: shared && car !== ghost ? w * 2 : w,
      priority: pri.get(car) ?? car + 2,
      offscreen: offscreen(x, y) || (shared && car === ghost),
      body: bodyBox(index, car, step, stepView, vp),
      ...(prefer !== undefined ? { prefer } : {}),
      trail: samples.map((smp) => {
        const [sx, sy] = screenAt(car, smp.t, smp.view);
        return { dx: sx - x, dy: sy - y };
      }),
    };
  });
  const decision = { placements: layoutLabels(anchors, vp, blocked), shared };
  if (cache.size > 64) cache.clear();
  cache.set(key, decision);
  return decision;
}

/** Slots come from the step containing t; positions from the cars at t. */
export function stageLabelLayout(
  index: ReplayIndex,
  t: number,
  view: View,
  vp: Viewport,
  focus: number | null,
  blocked: Box[] = [],
  mode: CameraMode = { kind: 'leader' },
  ghost: number | null = null,
): LabelPlacement[] {
  const multi = index.cars.length > 1;
  const w = (multi && ghost === null ? LABEL_POS_W : 0) + LABEL_CODE_W;
  const step = Math.floor(t / DECIDE_S + 1e-9) * DECIDE_S;
  const { placements, shared } = decideStep(index, step, vp, focus, blocked, mode, ghost, true);
  return index.cars.map((_, car) => {
    const d = placements[car]!;
    const p = poseAt(index, car, t);
    const [x, y] = worldToScreen(view, vp, p.x, p.y);
    const lw = shared && car !== ghost ? w * 2 : w;
    const anchor = {
      car,
      x,
      y,
      reach: 0,
      w: lw,
      priority: 0,
      body: bodyBox(index, car, t, view, vp),
    };
    if (!d.visible || x < -40 || y < -40 || x > vp.width + 40 || y > vp.height + 40)
      return { car, visible: false, x: 0, y: 0, slot: -1 };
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
      ...(shared && car !== ghost && ghost !== null ? { shared: ghost } : {}),
    };
  });
}

/** A leader line from the car's body to any label off its home slot. */
function leashFor(
  a: { x: number; y: number; body?: Box },
  box: Box,
  slot: number,
): { leash?: { x1: number; y1: number; x2: number; y2: number } } {
  if (slot === SLOT.home) return {};
  const b = a.body ?? { x: a.x, y: a.y, w: 0, h: 0 };
  const cx = Math.round(b.x + b.w / 2);
  const midY = Math.round(box.y + box.h / 2);
  switch (slot) {
    case SLOT.right:
      return { leash: { x1: Math.round(b.x + b.w), y1: midY, x2: box.x, y2: midY } };
    case SLOT.left:
      return { leash: { x1: Math.round(b.x), y1: midY, x2: box.x + box.w, y2: midY } };
    case SLOT.below:
      return { leash: { x1: cx, y1: Math.round(b.y + b.h), x2: cx, y2: box.y } };
    default:
      return {
        leash: {
          x1: cx,
          y1: Math.round(b.y),
          x2: Math.round(Math.min(box.x + box.w, Math.max(box.x, cx))),
          y2: box.y + box.h,
        },
      };
  }
}
