/**
 * Car labels never overlap (DESIGN.md section 4, "Car labels"): on the fixture
 * race and the 8-car, 10-lap stress race, in every camera mode and at the
 * viewports the stage is shown at, through the whole replay. The layout is a
 * pure function of replay time (a seek gives the same layout) and holds still
 * from frame to frame: a label does not flick between slots.
 */
import { describe, expect, it } from 'vitest';
import { parse, type RaceResult } from '@paddock/shared';
import { cameraAt, worldToScreen, type CameraMode, type View } from '../src/race/camera';
import { layoutLabels, stageLabelLayout, type LabelPlacement } from '../src/race/label-layout';
import { buildReplayIndex, poseAt, type ReplayIndex } from '../src/race/replay-index';
import { leaderAt } from '../src/race/tower';
import { stressRace } from '../scripts/synthetic-replay';
import { fixture, fixtureDesigns, fixtureTrack, raceReplay } from './helpers';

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
            const view = cameraAt(index, mode, t, vp);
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
          const view = cameraAt(index, mode, t, vp);
          const a = stageLabelLayout(index, t, view, vp, 2, [], mode);
          // Lay out other times in between, as a scrub would.
          stageLabelLayout(index, t / 2, cameraAt(index, mode, t / 2, vp), vp, 2, [], mode);
          expect(stageLabelLayout(index, t, view, vp, 2, [], mode)).toEqual(a);
        }
      }
    });

    it(`${name}: the leader and the followed car keep their labels`, () => {
      const vp = VIEWPORTS[0]!;
      const margin = 80;
      for (const mode of MODES) {
        for (let t = 0; t <= index.duration; t += 1) {
          const view = cameraAt(index, mode, t, vp);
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
          const layout = stageLabelLayout(
            index,
            t,
            cameraAt(index, mode, t, vp),
            vp,
            null,
            [],
            mode,
          );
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
    // Cars all round A, so each of its slots lies on one of them.
    const around = [
      [400, 262],
      [400, 230],
      [400, 196],
      [452, 252],
      [348, 252],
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
