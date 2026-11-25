/**
 * A race replay's `cars[].body` is the rectangle the simulator uses for
 * contact, measured from the center of gravity (SIM_API "Body"). The drawn
 * car must fill exactly that footprint, with its wheels on the true axles,
 * so two cars drawn touching are touching in the simulator. Without a body
 * (time trials, older replays) the drawing is unchanged.
 */
import { describe, expect, it } from 'vitest';
import type { Design } from '@paddock/shared';
import { axleOffsets, buildCarArt, extents, type CarBody } from '../src/race/car-art';
import { buildReplayIndex, wheelPositions } from '../src/race/replay-index';
import { raceReplay } from './helpers';

const cars = () => raceReplay().cars as { design: Design; body?: CarBody }[];

describe('a car drawn from its contact body', () => {
  it('the fixture race carries a body for every car, in all four body styles', () => {
    const styles = new Set(cars().map((c) => c.design.cosmetic?.body_style ?? 'open_wheel'));
    expect([...styles].sort()).toEqual(['open_wheel', 'prototype', 'roadster', 'wedge']);
    expect(cars().every((c) => c.body !== undefined)).toBe(true);
  });

  it('spans exactly front_m ahead and rear_m behind the center of gravity, and width_m across', () => {
    for (const { design, body } of cars()) {
      const art = buildCarArt(design, body);
      const ext = extents(art.shapes);
      expect(ext.maxX).toBeCloseTo(body!.front_m, 6);
      expect(ext.minX).toBeCloseTo(-body!.rear_m, 6);
      expect(ext.halfWidth).toBeCloseTo(body!.width_m / 2, 6);
      expect(art.maxX).toBe(body!.front_m);
      expect(art.minX).toBe(-body!.rear_m);
    }
  });

  it('puts the wheels on the axles the weight distribution sets', () => {
    for (const { design, body } of cars()) {
      const wb = design.chassis.wheelbase_m;
      const wd = design.chassis.weight_dist_front_pct / 100;
      const axles = axleOffsets(design, body);
      expect(axles.front).toBeCloseTo(wb * (1 - wd), 9);
      expect(axles.rear).toBeCloseTo(-wb * wd, 9);
      // Tire rectangles are centered on those axles.
      const tires = buildCarArt(design, body).shapes.filter(
        (s) => s.type === 'rect' && s.fill === '#262a33',
      );
      expect(tires).toHaveLength(4);
      const centers = tires.map((s) => (s.type === 'rect' ? s.x + s.w / 2 : NaN));
      for (const c of centers) {
        expect(Math.min(Math.abs(c - axles.front), Math.abs(c - axles.rear))).toBeLessThan(1e-9);
      }
    }
  });

  it('places marks, smoke and trails on the drawn wheels', () => {
    const index = buildReplayIndex(raceReplay());
    for (const info of index.cars) {
      const [fl, , rl] = wheelPositions(info, 0, 0, 0);
      expect(fl![0]).toBeCloseTo(info.axleFront, 9);
      expect(rl![0]).toBeCloseTo(info.axleRear, 9);
      expect(info.axleFront - info.axleRear).toBeCloseTo(info.wheelbase, 9);
    }
  });

  it('draws two cars whose bodies touch as touching', () => {
    // Car B directly ahead of car A, nose to tail: their rectangles touch
    // when the gap between the centers of gravity is A.front_m + B.rear_m.
    const [a, b] = cars();
    const gap = a!.body!.front_m + b!.body!.rear_m;
    const artA = extents(buildCarArt(a!.design, a!.body).shapes);
    const artB = extents(buildCarArt(b!.design, b!.body).shapes);
    expect(artA.maxX).toBeCloseTo(gap + artB.minX, 9);
  });

  it('without a body keeps the drawing centered between the axles, as before', () => {
    for (const { design } of cars()) {
      const wb = design.chassis.wheelbase_m;
      expect(axleOffsets(design)).toEqual({ front: wb / 2, rear: -wb / 2 });
      const plain = buildCarArt(design);
      const again = buildCarArt(design, undefined);
      expect(again).toEqual(plain);
    }
  });
});
