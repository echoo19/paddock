/**
 * Car labels never overlap (DESIGN.md section 4, "Car labels"): on the fixture
 * race and the 8-car, 10-lap stress race, in every camera mode and at the
 * viewports the stage is shown at, through the whole replay. The layout is a
 * pure function of replay time (a seek gives the same layout) and holds still
 * from frame to frame: a label does not flick between slots.
 */
import { describe, expect, it } from 'vitest';
import { parse, type RaceResult } from '@paddock/shared';
import { worldToScreen, type CameraMode, type View } from '../src/race/camera';
import { renderedView } from '../src/pixel/pixel-camera';
import { layoutLabels, stageLabelLayout, type LabelPlacement } from '../src/race/label-layout';
import { buildReplayIndex, poseAt, type ReplayIndex } from '../src/race/replay-index';
import { leaderAt } from '../src/race/tower';
import { stressRace } from '../scripts/synthetic-replay';
import { fixture, fixtureDesigns, fixtureTrack, makeRace, raceReplay } from './helpers';

const LABEL_H = 18;
const VIEWPORTS = [
  { width: 1440, height: 848 },
  { width: 1280, height: 668 },
  { width: 800, height: 450 },
];
const MODES: CameraMode[] = [{ kind: 'leader' }, { kind: 'pack' }, { kind: 'track' }];

function races(): [string, ReplayIndex][] {
  const result: RaceResult = parse('raceResult', fixture('race-8.result.json'));
  const stress = stressRace(fixtureTrack(), fixtureDesigns());
  return [
    ['fixture race', buildReplayIndex(raceReplay(), result)],
    ['stress race', buildReplayIndex(stress.replay, stress.result)],
  ];
}

/** The camera the stage draws at t: what labels are laid out against and drawn over. */
const drawn = (
  index: ReplayIndex,
  mode: CameraMode,
  t: number,
  vp: { width: number; height: number },
) => renderedView(index, mode, t, vp).view;

function widthOf(index: ReplayIndex): number {
  return (index.cars.length > 1 ? 16 : 0) + 32;
}

function overlapping(a: LabelPlacement, b: LabelPlacement, w: number): boolean {
  return a.x < b.x + w && b.x < a.x + w && a.y < b.y + LABEL_H && b.y < a.y + LABEL_H;
}

describe('car label layout', () => {
  for (const [name, index] of races()) {
    it(`${name}: no two labels overlap, and none leaves the viewport`, () => {
      const w = widthOf(index);
      let checked = 0;
      let shown = 0;
      for (const vp of VIEWPORTS) {
        for (const mode of MODES) {
          for (let t = 0; t <= index.duration; t += 0.5) {
            const view = drawn(index, mode, t, vp);
            const layout = stageLabelLayout(index, t, view, vp, null, [], mode);
            const visible = layout.filter((p) => p.visible);
            shown += visible.length;
            for (let i = 0; i < visible.length; i++) {
              const a = visible[i]!;
              expect(a.x).toBeGreaterThanOrEqual(0);
              expect(a.y).toBeGreaterThanOrEqual(0);
              expect(a.x + w).toBeLessThanOrEqual(vp.width);
              expect(a.y + LABEL_H).toBeLessThanOrEqual(vp.height);
              for (let j = i + 1; j < visible.length; j++) {
                if (overlapping(a, visible[j]!, w))
                  throw new Error(
                    `${name} ${mode.kind} ${vp.width}x${vp.height} t=${t}: cars ${a.car} and ${visible[j]!.car} overlap`,
                  );
              }
            }
            checked++;
          }
        }
      }
      expect(checked).toBeGreaterThan(500);
      // Labels are shown, not just hidden to pass: most cars on screen keep one.
      expect(shown / checked).toBeGreaterThan(2);
    });

    it(`${name}: the same replay time always gives the same layout`, () => {
      const vp = VIEWPORTS[0]!;
      for (const mode of MODES) {
        for (const t of [0, 3.25, index.duration * 0.37, index.duration * 0.8, index.duration]) {
          const view = drawn(index, mode, t, vp);
          const a = stageLabelLayout(index, t, view, vp, 2, [], mode);
          // Lay out other times in between, as a scrub would.
          stageLabelLayout(index, t / 2, drawn(index, mode, t / 2, vp), vp, 2, [], mode);
          expect(stageLabelLayout(index, t, view, vp, 2, [], mode)).toEqual(a);
        }
      }
    });

    it(`${name}: the leader and the followed car keep their labels`, () => {
      const vp = VIEWPORTS[0]!;
      const margin = 80;
      for (const mode of MODES) {
        for (let t = 0; t <= index.duration; t += 1) {
          const view = drawn(index, mode, t, vp);
          const focus = 3;
          const layout = stageLabelLayout(index, t, view, vp, focus, [], mode);
          const leader = leaderAt(index, t);
          for (const car of [focus, leader]) {
            const p = layout[car]!;
            // Only judge cars comfortably inside the frame.
            const anchorInside = p.visible || isNearEdge(index, car, t, view, vp, margin);
            expect(anchorInside, `${mode.kind} t=${t} car ${car}`).toBe(true);
          }
        }
      }
    });

    it(`${name}: labels hold still from frame to frame (no flicking between slots)`, () => {
      const vp = VIEWPORTS[0]!;
      const fps = 60;
      for (const mode of [{ kind: 'pack' }, { kind: 'leader' }] as CameraMode[]) {
        const history = index.cars.map(() => [] as number[]);
        for (let f = 0; f <= index.duration * fps; f++) {
          const t = f / fps;
          const layout = stageLabelLayout(index, t, drawn(index, mode, t, vp), vp, null, [], mode);
          layout.forEach((p, car) => history[car]!.push(p.slot));
        }
        // A flick: a label leaves a slot and comes back to it within a fifth of a second.
        let flicks = 0;
        let changes = 0;
        for (const slots of history) {
          for (let i = 1; i < slots.length; i++) {
            if (slots[i] === slots[i - 1]) continue;
            changes++;
            const back = slots.slice(i + 1, i + 1 + fps / 5).indexOf(slots[i - 1]!);
            if (back !== -1) flicks++;
          }
        }
        const seconds = index.duration;
        expect(flicks, `${mode.kind}: ${flicks} flicks of ${changes} slot changes`).toBe(0);
        // Changes happen when cars meet, not every frame.
        expect(changes / seconds).toBeLessThan(index.cars.length);
      }
    });
  }
});

/** The car's contact rectangle on screen, as a box. */
function bodyOnScreen(
  index: ReplayIndex,
  car: number,
  t: number,
  view: View,
  vp: { width: number; height: number },
) {
  const p = poseAt(index, car, t);
  const info = index.cars[car]!;
  const front = info.body?.front_m ?? info.wheelbase / 2 + 1;
  const rear = info.body?.rear_m ?? info.wheelbase / 2 + 0.8;
  const half = (info.body?.width_m ?? info.trackWidth + info.tireWidth) / 2;
  const c = Math.cos(p.heading);
  const sn = Math.sin(p.heading);
  const pts = [
    [front, half],
    [front, -half],
    [-rear, half],
    [-rear, -half],
  ].map(([u, w]) => worldToScreen(view, vp, p.x + c * u! - sn * w!, p.y + sn * u! + c * w!));
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

describe('labels stay with their cars', () => {
  // Every frame at 30 Hz through the fixture race, on the camera the stage
  // draws: a label sits within a few pixels of its own car's body (home,
  // beside, below), or two label heights above it on a leader line.
  const index = races()[0]![1];
  for (const vp of VIEWPORTS.slice(0, 2)) {
    for (const mode of [{ kind: 'leader' }, { kind: 'pack' }] as CameraMode[]) {
      it(`${vp.width}, ${mode.kind}: every label within reach of its car`, () => {
        const w = widthOf(index);
        let shown = 0;
        for (let f = 0; f <= index.duration * 30; f++) {
          const t = f / 30;
          const view = drawn(index, mode, t, vp);
          const layout = stageLabelLayout(index, t, view, vp, null, [], mode);
          for (const p of layout) {
            if (!p.visible) continue;
            shown++;
            const b = bodyOnScreen(index, p.car, t, view, vp);
            const dx = Math.max(0, b.x - (p.x + w), p.x - (b.x + b.w));
            const dy = Math.max(0, b.y - (p.y + LABEL_H), p.y - (b.y + b.h));
            const gap = Math.hypot(dx, dy);
            const raised = p.slot >= 4;
            expect(gap, `t=${t.toFixed(2)} car ${p.car} slot ${p.slot}`).toBeLessThanOrEqual(
              raised ? 6 + 2 * (LABEL_H + 4) + 1 : 7,
            );
            // Off its home slot, a label is tied to its own car by a leader line.
            if (p.slot !== 0) expect(p.leash, `t=${t.toFixed(2)} car ${p.car}`).toBeDefined();
            if (p.slot === 0) {
              // Home: centered over the car.
              expect(Math.abs(p.x + w / 2 - (b.x + b.w / 2))).toBeLessThanOrEqual(1.5);
            }
          }
        }
        // The test saw labels: on average more than one per frame.
        expect(shown).toBeGreaterThan(index.duration * 30);
      });
    }
  }
});

describe('the ghost overlay label', () => {
  // A design lap and its counterfactual on one stage: level at first, then
  // the reverted car slowly drops back.
  const { replay, result } = makeRace(
    [
      { speed: 40, name: 'Design' },
      { speed: 39.6, name: 'Reverted' },
    ],
    1,
  );
  const index = buildReplayIndex(replay, result);
  const vp = { width: 1000, height: 500 };
  const mode: CameraMode = { kind: 'car', car: 0 };
  const meet = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  it('names both cars only while their bodies meet on screen', () => {
    let shared = 0;
    let apart = 0;
    for (let t = 0; t <= index.duration; t += 0.05) {
      const view = drawn(index, mode, t, vp);
      const layout = stageLabelLayout(index, t, view, vp, 0, [], mode, 1);
      const together = meet(
        bodyOnScreen(index, 0, t, view, vp),
        bodyOnScreen(index, 1, t, view, vp),
      );
      if (layout[0]!.shared !== undefined) {
        shared++;
        expect(together, `t=${t.toFixed(2)}: one label for two cars apart`).toBe(true);
        expect(layout[1]!.visible).toBe(false);
      } else if (!together) apart++;
    }
    // The race covers both: level, then apart.
    expect(shared).toBeGreaterThan(10);
    expect(apart).toBeGreaterThan(10);
  });
});

describe('labels and other cars', () => {
  // Car B sits just above car A, as in a train climbing the screen: A's home
  // slot would lie on B's body and read as B's label.
  const vp = { width: 800, height: 600 };
  const a = { car: 0, x: 400, y: 300, reach: 12, w: 48, body: { x: 388, y: 290, w: 24, h: 20 } };
  const b = { car: 1, x: 400, y: 262, reach: 12, w: 48, body: { x: 388, y: 252, w: 24, h: 20 } };
  const hits = (p: LabelPlacement, body: { x: number; y: number; w: number; h: number }) =>
    p.x < body.x + body.w && body.x < p.x + 48 && p.y < body.y + body.h && body.y < p.y + 18;

  it('a label never sits on another car', () => {
    const [pa, pb] = layoutLabels(
      [
        { ...a, priority: 5 },
        { ...b, priority: 4 },
      ],
      vp,
    );
    expect(pa!.visible && pb!.visible).toBe(true);
    expect(hits(pa!, b.body)).toBe(false);
    expect(hits(pb!, a.body)).toBe(false);
    expect(pa!.slot).not.toBe(0);
  });

  it('the followed car keeps its label even where every slot is on another car', () => {
    // Cars all round A, so each of its slots (above, beside, below, raised)
    // lies on one of them.
    const around = [
      [400, 262],
      [400, 230],
      [400, 196],
      [452, 300],
      [348, 300],
      [400, 336],
      [440, 230],
      [360, 230],
    ].map(([x, y], i) => ({
      car: i + 1,
      x: x!,
      y: y!,
      reach: 12,
      w: 48,
      priority: 10 + i,
      body: { x: x! - 30, y: y! - 20, w: 60, h: 40 },
    }));
    const out = layoutLabels(
      [
        { ...a, priority: 0 },
        ...around.map((c) => ({ ...c, offscreen: false, priority: 10 + c.car })),
      ],
      vp,
    );
    expect(out[0]!.visible).toBe(true);
    const plain = layoutLabels([{ ...a, priority: 6 }, ...around], vp);
    expect(plain[0]!.visible).toBe(false);
  });
});

function isNearEdge(
  index: ReplayIndex,
  car: number,
  t: number,
  view: View,
  vp: { width: number; height: number },
  margin: number,
): boolean {
  const p = poseAt(index, car, t);
  const [x, y] = worldToScreen(view, vp, p.x, p.y);
  return x < margin || y < margin * 1.5 || x > vp.width - margin || y > vp.height - margin;
}
