import { describe, expect, it } from 'vitest';
import type { RaceResult } from '@paddock/shared';
import {
  cameraAt,
  leaderTimeline,
  PAN_SPEED_M_S,
  TRANSITION_MAX_S,
  worldToScreen,
  type CameraMode,
} from '../src/race/camera';
import { buildReplayIndex, poseAt, type ReplayIndex } from '../src/race/replay-index';
import { leaderAt, leadSubjectAt, orderAt } from '../src/race/tower';
import { stressRace } from '../scripts/synthetic-replay';
import { fixture, fixtureDesigns, fixtureTrack, makeRace, raceReplay } from './helpers';

const vp = { width: 1600, height: 900 };

/** Largest on-screen move of the view center between consecutive 60 Hz frames at 1x. */
function maxStepPx(index: ReplayIndex, mode: CameraMode, from = 0, to = index.duration) {
  let max = 0;
  let at = from;
  for (let t = from; t < to; t += 1 / 60) {
    const a = cameraAt(index, mode, t, vp);
    const b = cameraAt(index, mode, t + 1 / 60, vp);
    const px = Math.hypot(b.cx - a.cx, b.cy - a.cy) * Math.max(a.zoom, b.zoom);
    if (px > max) {
      max = px;
      at = t;
    }
  }
  return { max, at };
}

describe('leader order at the line', () => {
  it('never puts a car crossing the line ahead of a car that already finished', () => {
    // On the fixture race the second car's finish event is rounded to 110.100 s
    // while it reaches the line about 0.2 ms earlier.
    for (const result of [undefined, fixture('race-8.result.json') as RaceResult]) {
      const index = buildReplayIndex(raceReplay(), result);
      const winnerFinish = Math.min(...index.finish.map((f) => f?.t ?? Infinity));
      const winner = index.finish.findIndex((f) => f?.t === winnerFinish);
      for (let t = winnerFinish; t <= index.duration; t += 1 / 240) {
        expect(leaderAt(index, t)).toBe(winner);
      }
      const second = index.finish
        .map((f, car) => ({ f, car }))
        .filter((x) => x.f && x.car !== winner)
        .sort((a, b) => a.f!.t - b.f!.t)[0]!;
      for (const dt of [-1e-3, -1e-4, -1e-6, 0])
        expect(leaderAt(index, second.f!.t + dt)).toBe(winner);
    }
  });
});

describe('the leader camera after the flag', () => {
  it('follows the highest-placed car still racing, and stays on the last car to stop', () => {
    const index = buildReplayIndex(raceReplay(), fixture('race-8.result.json') as RaceResult);
    const finishes = index.finish.map((f, car) => ({ t: f!.t, car })).sort((a, b) => a.t - b.t);
    // Before the flag it is the leader.
    expect(leadSubjectAt(index, finishes[0]!.t - 1)).toBe(leaderAt(index, finishes[0]!.t - 1));
    // Between crossings it is the best-placed car that has not crossed yet.
    for (let i = 0; i + 1 < finishes.length; i++) {
      const t = (finishes[i]!.t + finishes[i + 1]!.t) / 2;
      const crossed = new Set(finishes.slice(0, i + 1).map((f) => f.car));
      const expected = orderAt(index, t).find((car) => !crossed.has(car));
      expect(leadSubjectAt(index, t)).toBe(expected);
    }
    expect(leadSubjectAt(index, index.duration)).toBe(finishes.at(-1)!.car);
  });
});

describe('camera pan speed', () => {
  it('keeps every frame-to-frame move under 60 px on the fixture race, in leader and pack modes', () => {
    const index = buildReplayIndex(raceReplay());
    expect(maxStepPx(index, { kind: 'leader' }).max).toBeLessThan(60);
    expect(maxStepPx(index, { kind: 'pack' }).max).toBeLessThan(60);
  });

  /**
   * The leader retires far ahead of everyone; the new leader is over 300 m
   * away in a straight line. The camera has to cross that gap without ever
   * moving faster than the bound, and still arrive.
   */
  function farRetirement() {
    const L = fixtureTrack().length_m;
    const { replay, result } = makeRace(
      [
        { speed: 45, retireAtProgress: L * 1.45 },
        { speed: 30, gridBehind: 10 },
        { speed: 29, gridBehind: 20 },
      ],
      3,
    );
    return { index: buildReplayIndex(replay, result), L };
  }

  it('crosses a far leader change smoothly and arrives', () => {
    const { index } = farRetirement();
    const tl = leaderTimeline(index);
    const handover = tl.cars.findIndex((car, i) => i > 0 && tl.cars[i - 1] === 0 && car !== 0);
    expect(handover).toBeGreaterThan(0);
    const at = tl.starts[handover]!;
    const newLeader = tl.cars[handover]!;
    const a = poseAt(index, 0, at);
    const b = poseAt(index, newLeader, at);
    const gap = Math.hypot(a.x - b.x, a.y - b.y);
    expect(gap).toBeGreaterThan(300);
    const step = maxStepPx(index, { kind: 'leader' }, at - 2, at + TRANSITION_MAX_S + 2);
    expect(step.max).toBeLessThan(60);
    // It arrives: once the transition has run, the camera is on the new leader.
    const after = at + Math.min(TRANSITION_MAX_S, gap / PAN_SPEED_M_S) + 0.1;
    const v = cameraAt(index, { kind: 'leader' }, after, vp);
    const p = poseAt(index, newLeader, after);
    expect(Math.hypot(v.cx - p.x, v.cy - p.y)).toBeLessThan(15);
  });

  it('keeps the pack view smooth when a car far from the others retires', () => {
    const { index } = farRetirement();
    const retired = index.retiredAt[0]!;
    const step = maxStepPx(index, { kind: 'pack' }, retired - 2, retired + TRANSITION_MAX_S + 2);
    expect(step.max).toBeLessThan(60);
    // Zoom changes gradually too: never more than 5% between frames.
    for (let t = retired - 1; t < retired + TRANSITION_MAX_S; t += 1 / 60) {
      const z0 = cameraAt(index, { kind: 'pack' }, t, vp).zoom;
      const z1 = cameraAt(index, { kind: 'pack' }, t + 1 / 60, vp).zoom;
      expect(Math.abs(Math.log(z1 / z0))).toBeLessThan(Math.log(1.05));
    }
  });

  it('ignores a momentary lead that reverts', () => {
    const index = buildReplayIndex(raceReplay());
    const tl = leaderTimeline(index);
    for (let i = 1; i + 1 < tl.starts.length; i++) {
      const short = tl.starts[i + 1]! - tl.starts[i]! < 0.25;
      expect(short && tl.cars[i + 1] === tl.cars[i - 1]).toBe(false);
    }
  });
});

describe('the pack camera and the broadcast panels', () => {
  it('keeps every car clear of the tower and minimap columns on the full stage', () => {
    const stage = { width: 1440, height: 848 };
    for (const [replay, result] of [
      [raceReplay(), fixture('race-8.result.json') as RaceResult],
      [
        stressRace(fixtureTrack(), fixtureDesigns()).replay,
        stressRace(fixtureTrack(), fixtureDesigns()).result,
      ],
    ] as const) {
      const index = buildReplayIndex(replay, result);
      for (let t = 0; t <= index.duration; t += 1) {
        const view = cameraAt(index, { kind: 'pack' }, t, stage);
        for (let car = 0; car < index.cars.length; car++) {
          const p = poseAt(index, car, t);
          const [x] = worldToScreen(view, stage, p.x, p.y);
          // The tower ends 308 px in, the minimap starts 252 px from the right.
          expect(x, `t=${t} car ${car}`).toBeGreaterThan(308);
          expect(x, `t=${t} car ${car}`).toBeLessThan(stage.width - 252);
        }
      }
    }
  });
});
