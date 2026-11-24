/**
 * The prototype drawing must say which end is the front at any size: a nose
 * narrower than the body, fenders in the outline, a canopy pointed forward
 * and square at the back. A livery too dark for the asphalt gets a rim.
 */
import { describe, expect, it } from 'vitest';
import type { Design } from '@paddock/shared';
import entries from '../fixtures/entries.json';
import { buildCarArt } from '../src/race/car-art';

const grip = (entries as unknown as { id: string; design: Design }[]).find(
  (e) => e.id === 'ent_grip_monster',
)!.design;

function bodyOf(design: Design) {
  const art = buildCarArt(design);
  const primary = design.cosmetic?.primary_color;
  const body = art.shapes.find((s) => s.type === 'poly' && s.fill === primary);
  if (!body || body.type !== 'poly') throw new Error('no body');
  const pts: [number, number][] = [];
  for (let i = 0; i < body.points.length; i += 2) pts.push([body.points[i]!, body.points[i + 1]!]);
  return { art, body, pts };
}

describe('prototype artwork', () => {
  it('has a nose at most half as wide as the body', () => {
    const { pts } = bodyOf(grip);
    const maxX = Math.max(...pts.map((p) => p[0]));
    const minX = Math.min(...pts.map((p) => p[0]));
    const widthAt = (x: number) =>
      Math.max(...pts.filter((p) => p[0] === x).map((p) => Math.abs(p[1])));
    const half = Math.max(...pts.map((p) => Math.abs(p[1])));
    expect(widthAt(maxX)).toBeLessThanOrEqual(half * 0.5);
    // The tail is square, not pointed: the front and back differ.
    expect(widthAt(minX)).toBeGreaterThan(widthAt(maxX) * 2);
  });

  it('pinches in between the fenders', () => {
    const { pts } = bodyOf(grip);
    const half = Math.max(...pts.map((p) => Math.abs(p[1])));
    const mid = pts.filter((p) => Math.abs(p[0]) < 0.8).map((p) => Math.abs(p[1]));
    expect(mid.length).toBeGreaterThan(0);
    expect(Math.max(...mid)).toBeLessThan(half * 0.85);
  });

  it('keeps the canopy pointed at the front and square at the back', () => {
    const glass = buildCarArt(grip).shapes.find((s) => s.type === 'poly' && s.fill === '#0a0d14');
    if (!glass || glass.type !== 'poly') throw new Error('no canopy');
    const pts: [number, number][] = [];
    for (let i = 0; i < glass.points.length; i += 2)
      pts.push([glass.points[i]!, glass.points[i + 1]!]);
    const xs = pts.map((p) => p[0]);
    const front = pts.filter((p) => p[0] === Math.max(...xs)).map((p) => Math.abs(p[1]));
    const back = pts.filter((p) => p[0] === Math.min(...xs)).map((p) => Math.abs(p[1]));
    expect(Math.max(...front)).toBeLessThan(Math.max(...back) / 3);
  });

  it('rims a dark livery and leaves a light one alone', () => {
    expect(bodyOf(grip).body.stroke).toBeUndefined();
    const dark = { ...grip, cosmetic: { ...grip.cosmetic, primary_color: '#1f2a44' } } as Design;
    expect(bodyOf(dark).body.stroke?.width).toBeGreaterThan(0);
  });
});
