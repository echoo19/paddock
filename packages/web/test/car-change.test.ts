/**
 * The car that changes (DESIGN.md section 9): ownership is SPEC's table, the
 * frame at a scrub position is a pure function of it, the role colors stay
 * apart for color-blind readers and from the reserved colors, a changed
 * outside part is outlined in its owner's color, and a part inside the car is
 * pinned without changing the car's outline.
 */
import { describe, expect, it } from 'vitest';
import type { Design } from '@paddock/shared';
import {
  changeAt,
  oklabDistance,
  OUTSIDE,
  PART_OWNER,
  partMark,
  partPlace,
  PARTS,
  PIN_SHAPE,
  partsChanged,
  ROLE_HEX,
  ROLE_OKLCH,
  ROLES,
  SETTLE,
  simulate,
  VISIONS,
} from '../src/lib/car-change';
import { composeChange } from '../src/components/CarChange';
import { renderCarPixels } from '../src/pixel/car-render';
import { oklchToRgb, rgbToHex } from '../src/pixel/color';
import { packOklch } from '../src/pixel/palette';
import { LAB_STEPS } from '../src/lab/car-change-build';

const hex = (l: number, c: number, h: number) => rgbToHex(oklchToRgb({ l, c, h }));
/** tokens.css: accent, caution, danger, fastest, personal best. */
const RESERVED = [
  hex(0.77, 0.16, 58),
  hex(0.87, 0.16, 95),
  hex(0.68, 0.2, 22),
  hex(0.68, 0.2, 305),
  hex(0.79, 0.17, 152),
];
const apart = (a: string, b: string) =>
  Math.min(...VISIONS.map((v) => oklabDistance(simulate(a, v), simulate(b, v))));

describe('ownership', () => {
  it('follows the SPEC table', () => {
    const by = (r: string) => PARTS.filter((p) => PART_OWNER[p] === r);
    expect(by('aero')).toEqual(['front_wing', 'rear_wing', 'body_style']);
    expect(by('powertrain')).toEqual(['engine_tier', 'drivetrain', 'gears']);
    expect(by('chassis')).toEqual([
      'wheelbase',
      'track_width',
      'weight_distribution',
      'roll_stiffness',
      'brakes',
    ]);
    expect(by('race_engineer')).toEqual(['tires']);
  });

  it('finds each turn of the lab build as its own role and parts', () => {
    for (let i = 1; i < LAB_STEPS.length; i++) {
      const parts = partsChanged(LAB_STEPS[i - 1]!.design, LAB_STEPS[i]!.design);
      expect(parts.length).toBeGreaterThan(0);
      for (const p of parts) expect(PART_OWNER[p]).toBe(LAB_STEPS[i]!.role);
    }
  });
});

describe('the frame at a scrub position', () => {
  it('starts settled on the starting car and settles each change after SETTLE', () => {
    expect(changeAt(LAB_STEPS, 0)).toMatchObject({ index: 0, mix: 1, highlight: 0, parts: [] });
    const start = changeAt(LAB_STEPS, 3);
    expect(start.mix).toBe(0);
    expect(start.highlight).toBe(0);
    const mid = changeAt(LAB_STEPS, 3 + SETTLE / 2);
    expect(mid.mix).toBeGreaterThan(0.5);
    expect(mid.mix).toBeLessThan(1);
    expect(changeAt(LAB_STEPS, 3 + SETTLE).mix).toBe(1);
    expect(changeAt(LAB_STEPS, 3.9).highlight).toBe(1);
    expect(changeAt(LAB_STEPS, 99).index).toBe(LAB_STEPS.length - 1);
  });

  it('is the same whichever way the scrubber got there', () => {
    const at = 5 + SETTLE / 3;
    const direct = changeAt(LAB_STEPS, at);
    for (const p of [0, 9, 2.2, 7.7]) changeAt(LAB_STEPS, p);
    expect(changeAt(LAB_STEPS, at)).toEqual(direct);
  });
});

describe('role colors', () => {
  it('stay apart from each other with normal and simulated color-blind vision', () => {
    for (let i = 0; i < ROLES.length; i++)
      for (let j = i + 1; j < ROLES.length; j++)
        expect(apart(ROLE_HEX[ROLES[i]!], ROLE_HEX[ROLES[j]!])).toBeGreaterThan(0.12);
  });

  it('stay apart from the accent, status and timing colors', () => {
    for (const r of ROLES)
      for (const c of RESERVED)
        expect(apart(ROLE_HEX[r], c), `${r} vs ${c}`).toBeGreaterThan(0.095);
  });
});

describe('drawing a change', () => {
  const W = 120;
  const H = 60;
  const ppm = W / 6.2;
  const count = (px: Uint32Array, color: number) => px.filter((v) => v === color).length;
  const colorOf = (r: (typeof ROLES)[number]) => packOklch(ROLE_OKLCH[r]);

  it('outlines a changed rear wing in aero, at the back of the car only', () => {
    const before = LAB_STEPS[8]!.design;
    const after = LAB_STEPS[9]!.design; // rear wing trimmed
    const a = renderCarPixels(before, W, H, ppm);
    const b = renderCarPixels(after, W, H, ppm);
    const out = composeChange(a, b, 1, 1, ['rear_wing']);
    const aero = colorOf('aero');
    expect(count(out, aero)).toBeGreaterThan(6);
    for (let i = 0; i < out.length; i++) if (out[i] === aero) expect(i % W).toBeLessThan(b.ox);
  });

  it('pins a part inside the car without changing the outline', () => {
    const a = renderCarPixels(LAB_STEPS[1]!.design, W, H, ppm);
    const b = renderCarPixels(LAB_STEPS[2]!.design, W, H, ppm); // engine tier
    expect(OUTSIDE.has('engine_tier')).toBe(false);
    expect(Array.from(b.body)).toEqual(Array.from(a.body));
    const out = composeChange(a, b, 1, 1, ['engine_tier']);
    expect(count(out, colorOf('powertrain'))).toBeGreaterThan(0);
    // The pin is ahead of the cabin, in the engine bay.
    for (let i = 0; i < out.length; i++)
      if (out[i] === colorOf('powertrain')) expect(i % W).toBeGreaterThan(b.ox);
  });

  it('shows no highlight before a change starts and all of it once settled', () => {
    const a = renderCarPixels(LAB_STEPS[0]!.design, W, H, ppm);
    const b = renderCarPixels(LAB_STEPS[1]!.design, W, H, ppm);
    const parts = partsChanged(LAB_STEPS[0]!.design, LAB_STEPS[1]!.design);
    expect(count(composeChange(a, b, 0, 0, parts), colorOf('aero'))).toBe(0);
    const half = count(composeChange(a, b, 0.5, 0.5, parts), colorOf('aero'));
    const full = count(composeChange(a, b, 1, 1, parts), colorOf('aero'));
    expect(half).toBeGreaterThan(0);
    expect(full).toBeGreaterThan(half);
    // Before a change starts the old car is on screen, pixel for pixel.
    expect(Array.from(composeChange(a, b, 0, 0, parts))).toEqual(Array.from(a.rgba));
  });
});

describe('a turn that changes several parts', () => {
  const W = 120;
  const H = 60;
  const ppm = W / 6.2;
  // The lab's chassis turn: track width, roll split and brakes at once.
  const from = LAB_STEPS[6]!.design;
  const to = LAB_STEPS[7]!.design;
  const parts = partsChanged(from, to);
  const a = renderCarPixels(from, W, H, ppm);
  const b = renderCarPixels(to, W, H, ppm);
  const chassis = packOklch(ROLE_OKLCH.chassis);

  it('pins each part inside the car once, each at its own place and shape', () => {
    // Every body style and drivetrain: no two pins closer than a pin's size.
    const inside = PARTS.filter((q) => partMark(q) === 'pin');
    const shapes = new Set(inside.map((p) => PIN_SHAPE[p]));
    expect(shapes.size).toBe(inside.length);
    for (const body_style of ['open_wheel', 'prototype', 'wedge', 'roadster'])
      for (const drivetrain of ['RWD', 'FWD', 'AWD'] as const) {
        const d = {
          ...to,
          cosmetic: { ...to.cosmetic, body_style },
          powertrain: { ...to.powertrain, drivetrain },
        } as Design;
        const c = renderCarPixels(d, W, H, ppm);
        const at = inside.map((p) => {
          const place = partPlace(c.model, p);
          if (place.kind !== 'pin') throw new Error(`${p} is not a pin`);
          return [c.ox + place.at[0] * ppm, c.oy + place.at[1] * ppm] as const;
        });
        for (let i = 0; i < at.length; i++)
          for (let j = i + 1; j < at.length; j++) {
            const gap = Math.hypot(at[i]![0] - at[j]![0], at[i]![1] - at[j]![1]);
            expect(
              gap,
              `${body_style} ${drivetrain}: ${inside[i]} and ${inside[j]}`,
            ).toBeGreaterThan(5);
          }
      }
    // The lab's chassis turn shows two different pin shapes for its two inside parts.
    const turn = parts.filter((p) => partMark(p) === 'pin');
    expect(turn.length).toBeGreaterThanOrEqual(2);
    expect(new Set(turn.map((p) => PIN_SHAPE[p])).size).toBe(turn.length);
  });

  it('picks out one part: its mark at full strength, the others receding', () => {
    const all = composeChange(a, b, 1, 1, parts);
    for (const p of parts) {
      const picked = composeChange(a, b, 1, 1, parts, p);
      const alone = composeChange(a, b, 1, 1, [p], p);
      // The picked part's own mark is all there, drawn as it is on its own.
      for (let i = 0; i < alone.length; i++)
        if (alone[i] === chassis) expect(picked[i], `${p} at ${i}`).toBe(chassis);
      // And the rest show less than they did with nothing picked.
      const count = (px: Uint32Array) => px.filter((v) => v === chassis).length;
      expect(count(picked)).toBeLessThan(count(all));
    }
  });
});

describe('dimensions', () => {
  it('draw wheelbase along the car and track width across it, outside the body', () => {
    const W = 120;
    const H = 60;
    const ppm = W / 6.2;
    const a = renderCarPixels(LAB_STEPS[2]!.design, W, H, ppm);
    const b = renderCarPixels(LAB_STEPS[3]!.design, W, H, ppm); // wheelbase
    const chassis = packOklch(ROLE_OKLCH.chassis);
    const xs: number[] = [];
    const ys: number[] = [];
    const out = composeChange(a, b, 1, 1, ['wheelbase']);
    for (let i = 0; i < out.length; i++)
      if (out[i] === chassis) {
        expect(b.body[i]).toBe(0);
        xs.push(i % W);
        ys.push(Math.floor(i / W));
      }
    // Spans the axles, wider than tall.
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(2.7 * ppm);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(8);
    const c = renderCarPixels(LAB_STEPS[6]!.design, W, H, ppm);
    const d = renderCarPixels(LAB_STEPS[7]!.design, W, H, ppm); // track width and more
    const across = composeChange(c, d, 1, 1, ['track_width']);
    const tx: number[] = [];
    const ty: number[] = [];
    for (let i = 0; i < across.length; i++)
      if (across[i] === chassis) {
        tx.push(i % W);
        ty.push(Math.floor(i / W));
      }
    expect(Math.max(...ty) - Math.min(...ty)).toBeGreaterThan(1.8 * ppm);
    expect(Math.max(...tx)).toBeLessThan(d.ox);
  });
});
