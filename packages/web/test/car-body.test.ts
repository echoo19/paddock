/**
 * A race replay's `cars[].body` is the rectangle the simulator uses for
 * contact, measured from the center of gravity (SIM_API "Body"). The drawn
 * car must fill exactly that footprint, with its wheels on the true axles,
 * so two cars drawn touching are touching in the simulator. Without a body
 * (time trials, older replays) the car is centered between its axles.
 */
import { describe, expect, it } from 'vitest';
import type { Design } from '@paddock/shared';
import {
  axleOffsets,
  carExtents,
  gtModel,
  MAT,
  sampleCar,
  TIRE_LENGTH_M,
  type CarBody,
  type CarSample,
} from '../src/race/car-art';
import { buildReplayIndex, wheelPositions } from '../src/race/replay-index';
import { raceReplay } from './helpers';

const cars = () => raceReplay().cars as { design: Design; body?: CarBody }[];
const s: CarSample = { mat: 0, height: 0, nx: 0, ny: 0 };

/** The drawn footprint, sampled every 5 mm. */
function footprint(design: Design, body?: CarBody) {
  const m = gtModel(design, body);
  let minX = Infinity;
  let maxX = -Infinity;
  let half = 0;
  const step = 0.005;
  for (let u = -m.rear - 0.05; u <= m.front + 0.05; u += step)
    for (let y = -m.half - 0.05; y <= m.half + 0.05; y += step)
      if (sampleCar(m, u, y, 0.01, s).mat !== MAT.none) {
        minX = Math.min(minX, u);
        maxX = Math.max(maxX, u);
        half = Math.max(half, Math.abs(y));
      }
  return { minX, maxX, half };
}

describe('a car drawn from its contact body', () => {
  it('the fixture race carries a body for every car, in all four body styles', () => {
    const styles = new Set(cars().map((c) => c.design.cosmetic?.body_style ?? 'open_wheel'));
    expect([...styles].sort()).toEqual(['open_wheel', 'prototype', 'roadster', 'wedge']);
    expect(cars().every((c) => c.body !== undefined)).toBe(true);
  });

  it('spans exactly front_m ahead and rear_m behind the center of gravity, and width_m across', () => {
    for (const { design, body } of cars()) {
      const ext = carExtents(design, body);
      expect(ext.maxX).toBe(body!.front_m);
      expect(ext.minX).toBe(-body!.rear_m);
      expect(ext.halfWidth).toBe(body!.width_m / 2);
      // What is drawn reaches every side of the rectangle and never leaves it.
      const f = footprint(design, body);
      expect(f.maxX).toBeLessThanOrEqual(body!.front_m + 1e-9);
      expect(f.maxX).toBeGreaterThan(body!.front_m - 0.01);
      expect(f.minX).toBeGreaterThanOrEqual(-body!.rear_m - 1e-9);
      expect(f.minX).toBeLessThan(-body!.rear_m + 0.01);
      expect(f.half).toBeLessThanOrEqual(body!.width_m / 2 + 1e-9);
      expect(f.half).toBeGreaterThan(body!.width_m / 2 - 0.01);
    }
  });

  it('puts the wheels on the axles the weight distribution sets', () => {
    for (const { design, body } of cars()) {
      const wb = design.chassis.wheelbase_m;
      const wd = design.chassis.weight_dist_front_pct / 100;
      const axles = axleOffsets(design, body);
      expect(axles.front).toBeCloseTo(wb * (1 - wd), 9);
      expect(axles.rear).toBeCloseTo(-wb * wd, 9);
      // The tire shoulders under the arches are centered on those axles.
      const m = gtModel(design, body);
      for (const axle of [axles.front, axles.rear]) {
        const us: number[] = [];
        for (let u = axle - 0.6; u <= axle + 0.6; u += 0.005)
          if (sampleCar(m, u, m.half - 0.01, 0.01, s).mat === MAT.tire) us.push(u);
        expect(us.length).toBeGreaterThan(0);
        expect((Math.min(...us) + Math.max(...us)) / 2).toBeCloseTo(axle, 1);
        expect(Math.max(...us) - Math.min(...us)).toBeCloseTo(TIRE_LENGTH_M, 1);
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
      // The wheels sit inside the arches.
      expect(info.trackWidth / 2).toBeLessThan(info.body!.width_m / 2);
    }
  });

  it('draws two cars whose bodies touch as touching', () => {
    // Car B directly ahead of car A, nose to tail: their rectangles touch
    // when the gap between the centers of gravity is A.front_m + B.rear_m.
    const [a, b] = cars();
    const gap = a!.body!.front_m + b!.body!.rear_m;
    expect(carExtents(a!.design, a!.body).maxX).toBeCloseTo(
      gap + carExtents(b!.design, b!.body).minX,
      9,
    );
  });

  it('without a body centers the car between the axles', () => {
    for (const { design } of cars()) {
      const wb = design.chassis.wheelbase_m;
      expect(axleOffsets(design)).toEqual({ front: wb / 2, rear: -wb / 2 });
      expect(gtModel(design)).toEqual(gtModel(design, undefined));
    }
  });
});
