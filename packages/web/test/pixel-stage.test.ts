/**
 * The pixel stage's rules (DESIGN.md, "The stage palette" and "Pixel grid"):
 * every pixel is a palette color (a stage ramp or a ramp from an entry's own
 * livery); the stage palette stays small; one art pixel is a whole number of
 * device pixels and the buffer moves by whole device pixels; zoom comes from
 * a ladder, held steady by the chase cameras; the car on camera lands on the
 * pixel grid; and every frame is a pure function of replay time, tire marks
 * included, whatever was drawn before it.
 */
import { describe, expect, it } from 'vitest';
import { liveryRim } from '../src/lib/palette';
import { cameraAt, type CameraMode } from '../src/race/camera';
import { buildReplayIndex, poseAt } from '../src/race/replay-index';
import { carColors, type Frame } from '../src/pixel/car-sprite';
import { buildStagePalette, liveryEdge, liveryRamp, STAGE_RAMPS } from '../src/pixel/palette';
import { oklchToRgb, rgbToHex } from '../src/pixel/color';
import {
  chasePpm,
  devicePerArt,
  heldCar,
  ladderFloor,
  modePpm,
  placeView,
  type PixelView,
} from '../src/pixel/pixel-camera';
import { PixelScene } from '../src/pixel/scene';
import { raceReplay } from './helpers';

const index = buildReplayIndex(raceReplay());
const vp = { width: 1440, height: 760 };
const DPR = 1;
const P = devicePerArt(DPR);
const ART = P / DPR;

function frameFor(scene: PixelScene, mode: CameraMode, t: number): { f: Frame; pv: PixelView } {
  const ppm = modePpm(index, mode, t, vp, ART);
  const pv = placeView(
    index,
    cameraAt(index, mode, t, vp),
    ppm,
    vp,
    ART,
    P,
    heldCar(index, mode, t),
    t,
  );
  const w = Math.ceil((vp.width * DPR) / P) + 1;
  const h = Math.ceil((vp.height * DPR) / P) + 1;
  const f: Frame = { w, h, px: new Uint8Array(w * h) };
  scene.render(t, pv, f, null, new Set());
  return { f, pv };
}

describe('the stage palette', () => {
  it('is small: ramps per material, under 80 colors for the whole venue', () => {
    const { palette } = buildStagePalette();
    const sizes = Object.values(STAGE_RAMPS).map((r) => r.length);
    expect(palette.count).toBe(sizes.reduce((a, b) => a + b, 0));
    expect(palette.count).toBeLessThan(80);
    // Every ramp runs dark to light.
    for (const [name, ramp] of Object.entries(STAGE_RAMPS))
      for (let i = 1; i < ramp.length; i++)
        if (name !== 'crowd' && name !== 'lamp')
          expect(ramp[i]!.l, name).toBeGreaterThan(ramp[i - 1]!.l);
  });

  it('keeps each livery color as the base of its ramp, so stage, tower and garage agree', () => {
    for (const car of index.replay.cars) {
      const hex = car.design.cosmetic!.primary_color!;
      expect(rgbToHex(liveryRamp(hex)[2]!)).toBe(hex.toLowerCase());
    }
  });

  it('every pixel the stage draws is a stage color or one of the entries’ own livery colors', () => {
    const allowed = new Set<string>();
    const { palette: stage } = buildStagePalette();
    for (let i = 0; i < stage.count; i++) allowed.add(stage.hex[i]!);
    for (const car of index.replay.cars) {
      const c = car.design.cosmetic!;
      for (const hex of [c.primary_color!, c.secondary_color!, c.accent_color!])
        for (const rgb of [...liveryRamp(hex), ...liveryEdge(hex)]) allowed.add(rgbToHex(rgb));
      const rim = liveryRim(c.primary_color!);
      if (rim) allowed.add(rim);
    }
    const scene = new PixelScene(index);
    for (const [mode, t] of [
      [{ kind: 'leader' }, 0.5],
      [{ kind: 'leader' }, 5.9],
      [{ kind: 'pack' }, 17],
      [{ kind: 'track' }, 40],
      [{ kind: 'car', car: 3 }, 90],
    ] as [CameraMode, number][]) {
      const { f } = frameFor(scene, mode, t);
      const used = new Set<number>(f.px);
      for (const v of used) {
        expect(v).toBeLessThan(scene.palette.count);
        expect(allowed.has(scene.palette.hex[v]!), `${scene.palette.hex[v]} at t=${t}`).toBe(true);
      }
      // A real frame, not a blank one: venue, paint and cars.
      expect(used.size).toBeGreaterThan(12);
    }
  });
});

describe('a full field', () => {
  it('fits twelve cars in thirty-six distinct bright colors, each with its rim and edges, in the palette', () => {
    // The server races up to twelve entries; every livery color and every
    // outline must still have a palette entry (one byte per pixel, 255 is the
    // car render's clear index).
    const { palette, at } = buildStagePalette();
    const pal = palette.clone();
    const base = index.replay.cars[0]!.design;
    const hues = Array.from({ length: 36 }, (_, i) => (i * 137.5) % 360);
    for (let car = 0; car < 12; car++) {
      const [p, s, a] = [0, 1, 2].map((k) =>
        rgbToHex(oklchToRgb({ l: 0.72, c: 0.15, h: hues[car * 3 + k]! })),
      ) as [string, string, string];
      const design = {
        ...base,
        cosmetic: { ...base.cosmetic, primary_color: p, secondary_color: s, accent_color: a },
      };
      // Bright colors need no rim, so each car takes its edges: the worst case.
      expect(liveryRim(p)).toBeNull();
      expect(() => carColors(pal, at, design, liveryRim(p))).not.toThrow();
    }
    expect(pal.count).toBeLessThan(255);
  });
});

describe('the pixel grid', () => {
  it('makes an art pixel a whole number of device pixels, 2 CSS pixels where it can', () => {
    for (const dpr of [1, 1.25, 1.5, 2, 2.625, 3]) {
      const p = devicePerArt(dpr);
      expect(Number.isInteger(p)).toBe(true);
      expect(Math.abs(p / dpr - 2)).toBeLessThanOrEqual(0.5 / dpr + 1e-9);
    }
  });

  it('shifts the buffer by whole device pixels and maps the world exactly as the overlays do', () => {
    for (const t of [3, 17.3, 41.7]) {
      for (const mode of [
        { kind: 'leader' },
        { kind: 'pack' },
        { kind: 'track' },
      ] as CameraMode[]) {
        const ppm = modePpm(index, mode, t, vp, ART);
        const pv = placeView(index, cameraAt(index, mode, t, vp), ppm, vp, ART, P, null, t);
        expect(Number.isInteger(pv.shiftX)).toBe(true);
        expect(pv.shiftX).toBeGreaterThanOrEqual(0);
        expect(pv.shiftX).toBeLessThan(P);
        expect(pv.view.zoom).toBeCloseTo(ppm * ART, 9);
        // A world pixel's left edge on screen, from the buffer and from the overlay view.
        for (const wx of [pv.ox + 10, pv.ox + 200]) {
          const fromBuffer = ((wx - pv.ox) * P - pv.shiftX) / DPR;
          const fromView = (wx / ppm - pv.view.cx) * pv.view.zoom + vp.width / 2;
          expect(fromBuffer).toBeCloseTo(fromView, 6);
        }
      }
    }
  });

  it('takes zoom from the ladder, steady for the chase cameras', () => {
    const chase = chasePpm(Math.min(vp.width, vp.height) / ART);
    expect(chase).toBe(ladderFloor(chase));
    for (let t = 0; t < 60; t += 3.7) {
      expect(modePpm(index, { kind: 'leader' }, t, vp, ART)).toBe(chase);
      const pack = modePpm(index, { kind: 'pack' }, t, vp, ART);
      expect(pack).toBe(ladderFloor(pack));
      expect(pack).toBeLessThanOrEqual(chase);
    }
  });

  it('steps the pack zoom at most every second, never in and straight back out', () => {
    let prev = modePpm(index, { kind: 'pack' }, 0, vp, ART);
    let since = 0;
    for (let t = 1 / 60; t < index.duration; t += 1 / 60) {
      const z = modePpm(index, { kind: 'pack' }, t, vp, ART);
      if (z !== prev) {
        expect(t - since, `step at ${t.toFixed(2)} s`).toBeGreaterThan(1);
        since = t;
        prev = z;
      }
    }
  });

  it('puts the car on camera on the pixel grid where it truly is', () => {
    for (const t of [12.34, 55.55, 80.01]) {
      const mode: CameraMode = { kind: 'car', car: 2 };
      const ppm = modePpm(index, mode, t, vp, ART);
      const pv = placeView(index, cameraAt(index, mode, t, vp), ppm, vp, ART, P, 2, t);
      const p = poseAt(index, 2, t);
      const ox = Math.round(p.x * ppm - pv.ox - 0.5);
      const drawn = ((ox + 0.5) * P - pv.shiftX) / DPR;
      const truth = (p.x - pv.view.cx) * pv.view.zoom + vp.width / 2;
      expect(Math.abs(drawn - truth)).toBeLessThanOrEqual(0.5 / DPR + 1e-9);
    }
  });
});

describe('a frame is a pure function of time', () => {
  it('draws the same pixels for a time whatever was drawn before, marks included', () => {
    const mode: CameraMode = { kind: 'leader' };
    const direct = frameFor(new PixelScene(index), mode, 75).f.px;
    const scene = new PixelScene(index);
    for (const t of [100, 20, 110, 5]) frameFor(scene, mode, t);
    expect(Buffer.from(frameFor(scene, mode, 75).f.px).equals(Buffer.from(direct))).toBe(true);
    // And played up to it in small steps.
    const played = new PixelScene(index);
    for (let t = 70; t < 75; t += 0.5) frameFor(played, mode, t);
    expect(Buffer.from(frameFor(played, mode, 75).f.px).equals(Buffer.from(direct))).toBe(true);
  });

  it('lays tire marks that stay on the venue once laid', () => {
    const scene = new PixelScene(index);
    const at = (t: number) => frameFor(scene, { kind: 'track' }, t).f.px;
    const early = at(4);
    const late = at(index.duration);
    let darker = 0;
    for (let i = 0; i < early.length; i++) if (late[i] !== early[i]) darker++;
    expect(darker).toBeGreaterThan(0);
  });
});
