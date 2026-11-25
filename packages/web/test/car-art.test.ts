/**
 * The GT3 car drawn from a design (DESIGN.md, "Cars"): the front reads as the
 * front, the cabin sits back with a long hood ahead of it, the arches stand
 * out from a waist, the swan-neck rear wing follows the rear wing setting and
 * the splitter the front wing, the livery layout comes from the name and
 * number only, the car is about 40 pixels long at the stage's chase zoom,
 * and a livery too dark for the asphalt is outlined in a lifted tint.
 */
import { describe, expect, it } from 'vitest';
import type { Design } from '@paddock/shared';
import {
  gtModel,
  halfWidthAt,
  LIVERY_LAYOUTS,
  liveryLayout,
  MAT,
  sampleCar,
  type CarSample,
} from '../src/race/car-art';
import { buildMaster, carColors } from '../src/pixel/car-sprite';
import { buildStagePalette } from '../src/pixel/palette';
import { liveryRim } from '../src/lib/palette';
import { fixtureDesigns } from './helpers';

const designs = fixtureDesigns();
const ref = designs[0]!;
const s: CarSample = { mat: 0, height: 0, nx: 0, ny: 0 };
const matAt = (d: Design, u: number, y: number, minM = 0.01) =>
  sampleCar(gtModel(d), u, y, minM, s).mat;
const withAero = (d: Design, front: number, rear: number): Design => ({
  ...d,
  aero: { front_wing_pct: front, rear_wing_pct: rear },
});

/** Material coverage along the car's length at y, sampled every cm. */
function along(d: Design, y: number, mat: number): number[] {
  const m = gtModel(d);
  const us: number[] = [];
  for (let u = -m.rear; u <= m.front; u += 0.01)
    if (sampleCar(m, u, y, 0.01, s).mat === mat) us.push(u);
  return us;
}

describe('the GT3 silhouette', () => {
  it('has a nose narrower than the arches and a tail squarer than the nose', () => {
    for (const d of designs) {
      const m = gtModel(d);
      const nose = halfWidthAt(m, m.frontBody - 0.05);
      const tail = halfWidthAt(m, -m.rearBody + 0.05);
      expect(nose).toBeLessThan(m.half * 0.85);
      expect(tail).toBeGreaterThan(nose);
      // The arches stand out from a waist between them.
      const waist = halfWidthAt(m, (m.xF + m.xR) / 2);
      expect(halfWidthAt(m, m.xF)).toBeCloseTo(m.half, 6);
      expect(halfWidthAt(m, m.xR)).toBeCloseTo(m.half, 6);
      expect(waist).toBeLessThan(m.half - 0.15);
    }
  });

  it('sets the cabin back: the hood ahead of the windscreen is longer than the deck behind the back light', () => {
    for (const d of designs) {
      const m = gtModel(d);
      const glass = along(d, 0.02, MAT.glass);
      expect(glass.length).toBeGreaterThan(0);
      const hood = m.frontBody - m.ws;
      const deck = m.bl + m.rearBody;
      expect(hood).toBeGreaterThan(deck);
      expect((m.ws + m.bl) / 2).toBeLessThan((m.front - m.rear) / 2);
    }
  });

  it('grows the swan-neck wing with the rear wing setting, and drops it at 0%', () => {
    const chord = (rw: number) => along(withAero(ref, 50, rw), 0, gtModel(ref).wingMat).length;
    const span = (rw: number) => gtModel(withAero(ref, 50, rw)).wing?.half ?? 0;
    expect(chord(90)).toBeGreaterThan(chord(40));
    expect(chord(40)).toBeGreaterThan(chord(10));
    expect(span(90)).toBeGreaterThan(span(10));
    expect(gtModel(withAero(ref, 50, 0)).wing).toBeNull();
    // Endplates and the two mounts are carbon.
    const m = gtModel(withAero(ref, 50, 70));
    const w = m.wing!;
    expect(matAt(withAero(ref, 50, 70), (w.lead + w.trail) / 2, w.half - 0.01)).toBe(MAT.carbon);
    expect(matAt(withAero(ref, 50, 70), w.lead + 0.1, m.stalkY)).toBe(MAT.carbon);
  });

  it('deepens the splitter and adds dive planes with the front wing', () => {
    const lip = (fw: number) => {
      const m = gtModel(withAero(ref, fw, 50));
      return m.front - m.frontBody;
    };
    expect(lip(90)).toBeGreaterThan(lip(10));
    expect(gtModel(withAero(ref, 0, 50)).canards).toBe(0);
    expect(gtModel(withAero(ref, 90, 50)).canards).toBe(2);
    expect(matAt(withAero(ref, 90, 50), gtModel(withAero(ref, 90, 50)).front - 0.01, 0)).toBe(
      MAT.carbon,
    );
  });

  it('sizes the car from the wheelbase and the track width', () => {
    const longer = {
      ...ref,
      chassis: { ...ref.chassis, wheelbase_m: ref.chassis.wheelbase_m + 0.4 },
    };
    const wider = {
      ...ref,
      chassis: { ...ref.chassis, track_width_m: ref.chassis.track_width_m + 0.2 },
    };
    const len = (d: Design) => gtModel(d).front + gtModel(d).rear;
    expect(len(longer) - len(ref)).toBeCloseTo(0.4, 6);
    expect(gtModel(wider).half - gtModel(ref).half).toBeCloseTo(0.1, 6);
  });

  it('carries a class banner on the windscreen and the number on the roof when there is room', () => {
    const m = gtModel(ref);
    expect(matAt(ref, m.rf + 0.05, 0)).toBe(MAT.banner);
    // At garage size the digits are drawn; at broadcast zoom the roof stays paint.
    const roof = (minM: number) => {
      const seen = new Set<number>();
      for (let u = m.rr; u <= m.rf; u += 0.005)
        for (let y = -0.3; y <= 0.3; y += 0.005) seen.add(sampleCar(m, u, y, minM, s).mat);
      return seen;
    };
    expect(roof(1 / 28).has(MAT.panelInk)).toBe(true);
    expect(roof(1 / 8).has(MAT.panel)).toBe(false);
  });
});

describe('liveries', () => {
  it('pick a layout from the name and number only, never the performance', () => {
    for (const d of designs) {
      expect(liveryLayout(withAero(d, 0, 100))).toBe(liveryLayout(d));
      expect(LIVERY_LAYOUTS).toContain(liveryLayout(d));
    }
    // The fixture field shows several distinct layouts.
    expect(new Set(designs.map(liveryLayout)).size).toBeGreaterThanOrEqual(3);
  });

  it('let the primary carry the silhouette in every layout, at race size too', () => {
    // At race size a car is about 2.5 art pixels per meter: one pixel is 0.4 m.
    for (const minM of [0.02, 0.4]) {
      for (const layout of LIVERY_LAYOUTS) {
        const m = { ...gtModel(ref), layout };
        let paint = 0;
        let primary = 0;
        for (let u = -m.rear; u <= m.front; u += 0.02)
          for (let y = -m.half; y <= m.half; y += 0.02) {
            const mat = sampleCar(m, u, y, minM, s).mat;
            if (mat === MAT.paintPrimary) primary++;
            if (mat === MAT.paintPrimary || mat === MAT.paintSecondary || mat === MAT.paintAccent)
              paint++;
          }
        expect(primary / paint, `${layout} at ${minM} m per pixel`).toBeGreaterThan(0.6);
      }
    }
  });

  it('paint the body only in the entry three colors', () => {
    const paint = new Set<number>([MAT.paintPrimary, MAT.paintSecondary, MAT.paintAccent]);
    for (const d of designs) {
      const m = gtModel(d);
      const seen = new Set<number>();
      for (let u = -m.rear; u <= m.front; u += 0.02)
        for (let y = -m.half; y <= m.half; y += 0.02) {
          const mat = sampleCar(m, u, y, 0.02, s).mat;
          if (paint.has(mat)) seen.add(mat);
        }
      expect(seen.has(MAT.paintPrimary)).toBe(true);
      expect(seen.size).toBeGreaterThanOrEqual(2);
    }
  });

  it('outline a livery too dark for the asphalt in a lifted tint, and others in ink', () => {
    const { palette, at } = buildStagePalette();
    const pal = palette.clone();
    const dark = { ...ref, cosmetic: { ...ref.cosmetic, primary_color: '#1f2a44' } } as Design;
    const rim = liveryRim('#1f2a44');
    expect(rim).not.toBeNull();
    expect(carColors(pal, at, dark, rim).outline).not.toBe(at.ink);
    expect(pal.hex[carColors(pal, at, dark, rim).outline]).toBe(rim);
    expect(carColors(pal, at, ref, liveryRim(ref.cosmetic!.primary_color!)).outline).toBe(at.ink);
  });
});

describe('at the stage chase zoom', () => {
  it('is about 40 pixels long and 18 wide', () => {
    for (const d of designs) {
      const m = buildMaster(gtModel(d), 8, 1);
      let minI = Infinity;
      let maxI = -Infinity;
      for (let j = 0; j < m.nv; j++)
        for (let i = 0; i < m.nu; i++)
          if (m.mat[j * m.nu + i]) {
            minI = Math.min(minI, i);
            maxI = Math.max(maxI, i);
          }
      const len = maxI - minI + 1;
      expect(len).toBeGreaterThanOrEqual(33);
      expect(len).toBeLessThanOrEqual(42);
      expect(Math.round(gtModel(d).half * 2 * 8)).toBeGreaterThanOrEqual(14);
    }
  });
});
