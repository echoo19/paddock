import { describe, expect, it } from 'vitest';
import type { RaceResult } from '@gt3/shared';
import {
  cameraAt,
  clearRect,
  launchTime,
  leaderCameraCarAt,
  leaderTimeline,
  viewCenter,
  PAN_SPEED_M_S,
  TRANSITION_MAX_S,
  worldToScreen,
  type CameraMode,
} from '../src/race/camera';
import { buildReplayIndex, poseAt, type ReplayIndex } from '../src/race/replay-index';
import { offFrame } from '../src/race/GhostReadout';
import { renderedView } from '../src/pixel/pixel-camera';
import { stageLabelLayout } from '../src/race/label-layout';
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
  /** The full stage's panels as the race screen lays them out (tower, minimap, lower third, playback). */
  const stagePanels = (width: number, height: number) => [
    { x: 20, y: 20, w: 288, h: 297 },
    { x: width - 252, y: 20, w: 232, h: 180 },
    { x: 20, y: height - 136, w: width - 40, h: 40 },
    { x: 20, y: height - 76, w: width - 40, h: 56 },
  ];
  const inside = (r: { x: number; y: number; w: number; h: number }, x: number, y: number) =>
    x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

  it('keeps every running car out from under every panel, on the camera the stage draws', () => {
    for (const [width, height] of [
      [1440, 848],
      [1280, 668],
    ] as const) {
      const stage = { width, height, panels: stagePanels(width, height) };
      for (const [replay, result] of [
        [raceReplay(), fixture('race-8.result.json') as RaceResult],
        [
          stressRace(fixtureTrack(), fixtureDesigns()).replay,
          stressRace(fixtureTrack(), fixtureDesigns()).result,
        ],
      ] as const) {
        const index = buildReplayIndex(replay, result);
        for (let t = 0; t <= index.duration; t += 0.5) {
          const view = renderedView(index, { kind: 'pack' }, t, stage).view;
          for (let car = 0; car < index.cars.length; car++) {
            if (index.retiredAt[car] !== undefined && index.retiredAt[car]! <= t) continue;
            const p = poseAt(index, car, t);
            const [x, y] = worldToScreen(view, stage, p.x, p.y);
            for (const panel of stage.panels)
              expect(inside(panel, x, y), `${width} t=${t} car ${car}`).toBe(false);
            expect(x).toBeGreaterThan(0);
            expect(x).toBeLessThan(width);
            expect(y).toBeGreaterThan(0);
            expect(y).toBeLessThan(height);
          }
        }
      }
    }
  });

  it('frames the pack in the clear area at the closest ladder zoom that fits, not from afar', () => {
    // The acceptance moments: the 5.9 s straight and the 17 s corner of the fixture race.
    const index = buildReplayIndex(raceReplay(), fixture('race-8.result.json') as RaceResult);
    for (const [width, height] of [
      [1440, 848],
      [1280, 668],
    ] as const) {
      const stage = { width, height, panels: stagePanels(width, height) };
      const rect = clearRect(stage);
      for (const t of [5.9, 17]) {
        const pv = renderedView(index, { kind: 'pack' }, t, stage);
        const xs: number[] = [];
        const ys: number[] = [];
        for (let car = 0; car < index.cars.length; car++) {
          const p = poseAt(index, car, t);
          const [x, y] = worldToScreen(pv.view, stage, p.x, p.y);
          xs.push(x);
          ys.push(y);
          expect(x).toBeGreaterThan(rect.x);
          expect(x).toBeLessThan(rect.x + rect.w);
          expect(y).toBeGreaterThan(rect.y);
          expect(y).toBeLessThan(rect.y + rect.h);
        }
        // The pack spans a good share of the clear area: one ladder step further
        // in would not fit, so it is never left a strip in the middle.
        const spanX = (Math.max(...xs) - Math.min(...xs)) / rect.w;
        const spanY = (Math.max(...ys) - Math.min(...ys)) / rect.h;
        expect(Math.max(spanX, spanY), `${width} t=${t}`).toBeGreaterThan(0.3);
        // And a GT car (about 4.5 m) is drawn at least 15 art pixels long; the
        // old fit, 46 m of margin round the pack, drew it 9 to 11.
        expect(pv.ppm * 4.5, `${width} t=${t}`).toBeGreaterThanOrEqual(15);
      }
    }
  });
});

describe('the opening grid', () => {
  const index = () => buildReplayIndex(raceReplay(), fixture('race-8.result.json') as RaceResult);
  it('frames every starter, body and label, clear of the tower at 1280x720 until launch', () => {
    const ix = index();
    const width = 1280;
    const height = 668;
    const stage = {
      width,
      height,
      panels: [
        { x: 20, y: 20, w: 288, h: 297 },
        { x: width - 252, y: 20, w: 232, h: 180 },
        { x: 20, y: height - 136, w: width - 40, h: 40 },
        { x: 20, y: height - 76, w: width - 40, h: 56 },
      ],
    };
    const launch = launchTime(ix);
    expect(launch).toBeGreaterThan(0.3);
    for (let t = 0; t <= launch; t += 0.05) {
      const view = renderedView(ix, { kind: 'leader' }, t, stage).view;
      const labels = stageLabelLayout(ix, t, view, stage, null, stage.panels, { kind: 'leader' });
      for (let car = 0; car < ix.cars.length; car++) {
        const p = poseAt(ix, car, t);
        const [x, y] = worldToScreen(view, stage, p.x, p.y);
        const reach = 2.4 * view.zoom;
        for (const panel of stage.panels) {
          const hit =
            x + reach > panel.x &&
            x - reach < panel.x + panel.w &&
            y + reach > panel.y &&
            y - reach < panel.y + panel.h;
          expect(hit, `t=${t.toFixed(2)} car ${car} body under a panel`).toBe(false);
        }
        const l = labels[car]!;
        expect(l.visible, `t=${t.toFixed(2)} car ${car} label`).toBe(true);
        for (const panel of stage.panels) {
          const hit =
            l.x + 48 > panel.x &&
            l.x < panel.x + panel.w &&
            l.y + 18 > panel.y &&
            l.y < panel.y + panel.h;
          expect(hit, `t=${t.toFixed(2)} car ${car} label under a panel`).toBe(false);
        }
      }
    }
  });

  it('then eases into the chase without a jump', () => {
    const ix = index();
    const stage = { width: 1280, height: 668 };
    const launch = launchTime(ix);
    let prev = cameraAt(ix, { kind: 'leader' }, launch - 0.1, stage);
    for (let t = launch - 0.1; t < launch + 3; t += 1 / 60) {
      const v = cameraAt(ix, { kind: 'leader' }, t, stage);
      const [a, b] = [viewCenter(prev, stage), viewCenter(v, stage)];
      expect(Math.hypot(a[0] - b[0], a[1] - b[1]) * v.zoom).toBeLessThan(12);
      prev = v;
    }
    // By then it is the chase: the leader camera's car at the center.
    const t = launch + 3;
    const v = cameraAt(ix, { kind: 'leader' }, t, stage);
    const car = poseAt(ix, leaderCameraCarAt(ix, t), t);
    const [cx, cy] = viewCenter(v, stage);
    expect(Math.hypot(cx - car.x, cy - car.y)).toBeLessThan(10);
  });

  it('cuts instead of easing under reduced motion', () => {
    const ix = index();
    const stage = { width: 1280, height: 668, reducedMotion: true };
    const launch = launchTime(ix);
    const v = cameraAt(ix, { kind: 'leader' }, launch + 0.01, stage);
    const car = poseAt(ix, leaderCameraCarAt(ix, launch + 0.01), launch + 0.01);
    const [cx, cy] = viewCenter(v, stage);
    expect(Math.hypot(cx - car.x, cy - car.y)).toBeLessThan(10);
  });
});

describe('the ghost pair camera', () => {
  // Two cars that part steadily: level at the start, far apart by the end.
  const { replay } = makeRace([{ speed: 50 }, { speed: 46 }], 2);
  const index = buildReplayIndex(replay);
  const small = { width: 640, height: 360 };
  const mode: CameraMode = { kind: 'pair', car: 0 };

  it('keeps both cars in the clear area while they fit, and says which one left', () => {
    let both = 0;
    let parted = 0;
    for (let t = 0; t < index.duration; t += 0.5) {
      const view = cameraAt(index, mode, t, small);
      const gone = offFrame(index, t, view, small);
      // The followed car never leaves the frame.
      expect(gone, `t=${t}`).not.toBe(0);
      if (gone === null) {
        both += 1;
        for (const car of [0, 1]) {
          const p = poseAt(index, car, t);
          const [x, y] = worldToScreen(view, small, p.x, p.y);
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(small.width);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y).toBeLessThanOrEqual(small.height);
        }
      } else parted += 1;
    }
    expect(both).toBeGreaterThan(0);
    expect(parted).toBeGreaterThan(0);
  });

  it('moves continuously with the gap: no cut when the other car is let go', () => {
    let max = 0;
    for (let t = 0; t < index.duration; t += 1 / 60) {
      const a = cameraAt(index, mode, t, small);
      const b = cameraAt(index, mode, t + 1 / 60, small);
      const [ax, ay] = viewCenter(a, small);
      const [bx, by] = viewCenter(b, small);
      max = Math.max(max, Math.hypot(bx - ax, by - ay) * Math.max(a.zoom, b.zoom));
      expect(Math.abs(b.zoom - a.zoom) / a.zoom).toBeLessThan(0.05);
    }
    // At 50 m/s a frame moves the world under a second of a screen at most.
    expect(max).toBeLessThan(small.width / 4);
  });
});

describe('the leader camera from the first finish to the last', () => {
  /** A car is on the stage at t: its position inside the viewport the camera draws. */
  function carsInView(index: ReplayIndex, t: number, at: { width: number; height: number }) {
    const view = cameraAt(index, { kind: 'leader' }, t, at);
    return index.cars.filter((_, car) => {
      const p = poseAt(index, car, t);
      const [x, y] = worldToScreen(view, at, p.x, p.y);
      return x >= 0 && x <= at.width && y >= 0 && y <= at.height;
    }).length;
  }

  it('keeps a car on the stage every quarter second while cars are still racing', () => {
    const stress = stressRace(fixtureTrack(), fixtureDesigns());
    for (const [name, index, at] of [
      ['fixture race', buildReplayIndex(raceReplay()), vp],
      ['stress race', buildReplayIndex(stress.replay, stress.result), { width: 1280, height: 720 }],
    ] as const) {
      const finishes = index.replay.events.filter((e) => e.type === 'finish').map((e) => e.t_s);
      const first = Math.min(...finishes);
      const last = Math.max(...finishes);
      for (let t = first; t <= last; t += 0.25)
        expect(carsInView(index, t, at), `${name} at ${t.toFixed(2)} s`).toBeGreaterThan(0);
    }
  });
});
