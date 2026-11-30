/**
 * The GT3 car drawn from a design (DESIGN.md, "Cars"): the front reads as the
 * front, the cabin sits back with a long hood ahead of it, the arches stand
 * out from a waist, the swan-neck rear wing follows the rear wing setting and
 * the splitter the front splitter, the livery layout comes from the name and
 * number only, the car is about 40 pixels long at the stage's chase zoom,
 * and a livery too dark for the asphalt is outlined in a lifted tint.
 */
import { describe, expect, it } from 'vitest';
import type { Design } from '@gt3/shared';
import {
  gtModel,
  halfWidthAt,
  LIVERY_LAYOUTS,
  liveryLayout,
  MAT,
  sampleCar,
  type CarSample,
  type GtModel,
} from '../src/race/car-art';
import { buildMaster, carColors, CarScratch, MASTER_K, placeCar } from '../src/pixel/car-sprite';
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
  aero: { splitter_pct: front, rear_wing_pct: rear },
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
  it('has a nose narrower than the arches and arches that cover the tires', () => {
    for (const d of designs) {
      const m = gtModel(d);
      const nose = halfWidthAt(m, m.frontBody - 0.05);
      expect(nose).toBeLessThan(m.half);
      expect(halfWidthAt(m, m.xF)).toBeCloseTo(m.half, 6);
      expect(halfWidthAt(m, m.xR)).toBeCloseTo(m.half, 6);
    }
  });

  it('gives each body style its own plan: waist, nose and tail', () => {
    const style = (body_style: string) =>
      gtModel({ ...ref, cosmetic: { ...ref.cosmetic, body_style } } as Design);
    const classic = style('coupe');
    const endurance = style('endurance');
    const wedge = style('wedge');
    const fastback = style('fastback');
    const waist = (m: GtModel) => halfWidthAt(m, (m.xF + m.xR) / 2);
    const nose = (m: GtModel) => halfWidthAt(m, m.frontBody - 0.05);
    const tail = (m: GtModel) => halfWidthAt(m, -m.rearBody + 0.05);
    // The classic stands its arches out of a deep waist; the endurance car is flush.
    expect(waist(classic)).toBeLessThan(classic.half - 0.2);
    expect(waist(endurance)).toBeGreaterThan(endurance.half - 0.1);
    // Noses: the wedge's point is the narrowest, the endurance car's blunt nose the widest.
    expect(nose(wedge)).toBeLessThan(nose(classic));
    expect(nose(classic)).toBeLessThan(nose(endurance));
    // Tails: the fastback's rounds off; the wedge and endurance car end square.
    expect(tail(fastback)).toBeLessThan(tail(wedge) - 0.1);
    expect(tail(fastback)).toBeLessThan(tail(endurance) - 0.1);
    expect(tail(wedge)).toBeGreaterThan(wedge.half * 0.9);
    expect(tail(endurance)).toBeGreaterThan(endurance.half * 0.9);
    // Windscreen rake: the endurance car and the wedge lie their screens down, the classic stands its up.
    expect(endurance.ws - endurance.rf).toBeGreaterThan((classic.ws - classic.rf) * 2);
    expect(wedge.ws - wedge.rf).toBeGreaterThan((classic.ws - classic.rf) * 2);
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

  it('deepens the splitter and adds dive planes with the front splitter', () => {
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

  it('carries a class banner on the windscreen and no number anywhere, at any size', () => {
    const m = gtModel(ref);
    expect(matAt(ref, m.rf + 0.05, 0)).toBe(MAT.banner);
    // No team number anywhere (Jake, 2026-11-30): not at garage size, not at broadcast zoom.
    const whole = (minM: number) => {
      const seen = new Set<number>();
      for (let u = -m.rear; u <= m.front; u += 0.005)
        for (let y = -m.half; y <= m.half; y += 0.005) seen.add(sampleCar(m, u, y, minM, s).mat);
      return seen;
    };
    for (const minM of [1 / 40, 1 / 28, 1 / 8]) {
      expect(whole(minM).has(MAT.panelInk)).toBe(false);
      expect(whole(minM).has(MAT.panel)).toBe(false);
    }
  });
});

describe('at race size, in one color', () => {
  // Drawn as the stage draws them at the 1440 chase zoom, with every livery
  // set to one color: the body styles still differ in their outline and in
  // what is on them, and a wide car is wider than a narrow one.
  const PPM = 8;
  const mono = (d: Design): Design => ({
    ...d,
    cosmetic: {
      ...d.cosmetic,
      primary_color: '#d9dde3',
      secondary_color: '#d9dde3',
      accent_color: '#d9dde3',
    },
  });
  const raster = (d: Design) => {
    const m = buildMaster(gtModel(mono(d)), PPM);
    const sc = new CarScratch();
    placeCar(m, 0, 0, 0, sc);
    return Array.from(sc.mat);
  };
  const styled = (body_style: string) =>
    raster({ ...ref, cosmetic: { ...ref.cosmetic, body_style } } as Design);

  it('tells the four body styles apart by silhouette and by what is drawn on them', () => {
    const styles = ['coupe', 'endurance', 'wedge', 'fastback'].map(styled);
    for (let i = 0; i < styles.length; i++)
      for (let j = i + 1; j < styles.length; j++) {
        const a = styles[i]!;
        const b = styles[j]!;
        let outline = 0;
        let marks = 0;
        a.forEach((v, k) => {
          if (!v !== !b[k]) outline++;
          if (v !== b[k]) marks++;
        });
        // Before this round the styles differed by 2 to 10 outline pixels and
        // 38 to 73 pixels in all.
        expect(outline, `styles ${i} and ${j}: outline`).toBeGreaterThanOrEqual(9);
        expect(marks, `styles ${i} and ${j}: all pixels`).toBeGreaterThanOrEqual(100);
      }
  });

  it('draws a wide car wider than a narrow one', () => {
    const across = (d: Design) => {
      const m = buildMaster(gtModel(mono(d)), PPM);
      let rows = 0;
      for (let j = 0; j < m.nv; j += MASTER_K) {
        let any = false;
        for (let i = 0; i < m.nu && !any; i++) any = m.mat[j * m.nu + i] !== 0;
        if (any) rows++;
      }
      return rows;
    };
    const byWidth = [...designs].sort((a, b) => a.chassis.track_width_m - b.chassis.track_width_m);
    const narrow = byWidth[0]!;
    const wide = byWidth[byWidth.length - 1]!;
    expect(wide.chassis.track_width_m - narrow.chassis.track_width_m).toBeGreaterThan(0.3);
    expect(across(wide) - across(narrow)).toBeGreaterThanOrEqual(3);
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
