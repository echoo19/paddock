import { describe, expect, it } from 'vitest';
import { CH, FLAG } from '@paddock/shared';
import { blendViews, cameraAt, trackFitView, worldToScreen } from '../src/race/camera';
import { PlaybackClock } from '../src/race/clock';
import { ParticleBuffer, ParticleKind, particlesAt } from '../src/race/effects';
import { puffCover, PUFF_MIN_COVER } from '../src/pixel/scene';
import { buildReplayIndex, frameChannel, poseAt, wheelPositions } from '../src/race/replay-index';
import { buildMarkData, markCountAt, QuadBuffer, writeMarkQuads } from '../src/race/tire-marks';
import { stressRace } from '../scripts/synthetic-replay';
import { leaderAt } from '../src/race/tower';
import { fixtureDesigns, fixtureTrack, raceReplay } from './helpers';

const index = buildReplayIndex(raceReplay());
const vp = { width: 1600, height: 900 };

describe('tire marks', () => {
  const data = buildMarkData(index);

  it('come from frames with the tire-mark bits, one byte per car per frame', () => {
    expect(data.total).toBeGreaterThan(50);
    expect(data.masks).toHaveLength(8);
    for (const m of data.masks) expect(m).toHaveLength(index.replay.frame_count);
    let checked = 0;
    for (let car = 0; car < 8 && checked < 40; car++) {
      for (let f = 1; f < index.replay.frame_count && checked < 40; f++) {
        const flags = frameChannel(index, car, f, CH.flags);
        const bits = (data.masks[car]![f] ?? 0) & 0xf;
        const want =
          (flags & FLAG.markFL ? 1 : 0) |
          (flags & FLAG.markFR ? 2 : 0) |
          (flags & FLAG.markRL ? 4 : 0) |
          (flags & FLAG.markRR ? 8 : 0);
        expect(bits).toBe(want);
        if (want) checked++;
      }
    }
  });

  it('are strips between the wheel positions of consecutive frames', () => {
    const f = data.masks[0]!.findIndex((b, i) => i > 0 && (b & 1) !== 0);
    expect(f).toBeGreaterThan(0);
    const buf = new QuadBuffer(8);
    writeMarkQuads(
      index,
      {
        ...data,
        masks: data.masks.map((m, car) =>
          car === 0
            ? Uint8Array.from(m, (b, i) => (i === f ? b & 1 : 0))
            : new Uint8Array(m.length),
        ),
      },
      f - 1,
      f,
      buf,
    );
    expect(buf.count).toBe(1);
    const q = buf.data;
    const car = index.cars[0]!;
    const at = (frame: number) =>
      wheelPositions(
        car,
        frameChannel(index, 0, frame, CH.x_cm) / 100,
        frameChannel(index, 0, frame, CH.y_cm) / 100,
        frameChannel(index, 0, frame, CH.heading_mrad) / 1000,
      )[0]!;
    // The quad's long edges run from the previous frame's wheel to this one's, tire width apart.
    const a = at(f - 1);
    const b = at(f);
    expect((q[0]! + q[6]!) / 2).toBeCloseTo(a[0], 3);
    expect((q[1]! + q[7]!) / 2).toBeCloseTo(a[1], 3);
    expect((q[2]! + q[4]!) / 2).toBeCloseTo(b[0], 3);
    expect(Math.hypot(q[0]! - q[6]!, q[1]! - q[7]!)).toBeCloseTo(
      car.tireWidth * (data.masks[0]![f]! & 16 ? 1.4 : 1.15),
      3,
    );
  });

  it('rebuild identically after seeking back and forth, in any batching', () => {
    const oneShot = new QuadBuffer();
    writeMarkQuads(index, data, 0, 1200, oneShot);
    const pieces = new QuadBuffer();
    for (const [a, b] of [
      [0, 3],
      [3, 400],
      [400, 401],
      [401, 1200],
    ] as const)
      writeMarkQuads(index, data, a, b, pieces);
    expect(pieces.count).toBe(oneShot.count);
    expect(Array.from(pieces.data.slice(0, pieces.count * 8))).toEqual(
      Array.from(oneShot.data.slice(0, oneShot.count * 8)),
    );
    // What is on screen at a frame only grows with time.
    expect(markCountAt(index, data, 600)).toBeLessThanOrEqual(markCountAt(index, data, 1200));
    expect(markCountAt(index, data, index.replay.frame_count)).toBe(data.total);
  });

  it('put the wheels where the design says', () => {
    const w = wheelPositions({ axleFront: 1.5, axleRear: -1.5, trackWidth: 2 }, 10, 20, 0);
    expect(w).toEqual([
      [11.5, 19],
      [11.5, 21],
      [8.5, 19],
      [8.5, 21],
    ]);
    const d = wheelPositions({ axleFront: 1.5, axleRear: -1.5, trackWidth: 2 }, 0, 0, Math.PI / 2);
    expect(d[0]![0]).toBeCloseTo(1);
    expect(d[0]![1]).toBeCloseTo(1.5);
    // Axles off center, as around a center of gravity: front 1.2 ahead, rear 1.8 behind.
    const g = wheelPositions({ axleFront: 1.2, axleRear: -1.8, trackWidth: 2 }, 10, 20, 0);
    expect(g.map((p) => p[0])).toEqual([11.2, 11.2, 8.2, 8.2]);
  });

  it('stay compact on a mark-heavy 8-car, 10-lap race, and a seek to the end builds quickly', () => {
    const { replay } = stressRace(fixtureTrack(), fixtureDesigns());
    const stress = buildReplayIndex(replay);
    const t0 = performance.now();
    const marks = buildMarkData(stress);
    const tData = performance.now() - t0;
    const bytes = marks.masks.reduce((n, m) => n + m.byteLength, 0);
    expect(bytes).toBe(replay.frame_count * 8);
    const buf = new QuadBuffer(4096);
    const t1 = performance.now();
    const strips = writeMarkQuads(stress, marks, 0, replay.frame_count, buf);
    const tQuads = performance.now() - t1;
    expect(strips).toBe(marks.total);
    expect(strips).toBeGreaterThan(100_000);
    console.log(
      `tire-mark stress: ${replay.frame_count} frames x 8 cars, ${strips} strips; mark data ${bytes} bytes built in ${tData.toFixed(1)} ms; all quads for a seek to the end in ${tQuads.toFixed(1)} ms`,
    );
  });
});

describe('camera', () => {
  it('is a pure function of time, mode, and viewport', () => {
    for (const t of [0, 12.3, 61.7, 110]) {
      expect(cameraAt(index, { kind: 'leader' }, t, vp)).toEqual(
        cameraAt(index, { kind: 'leader' }, t, vp),
      );
      expect(cameraAt(index, { kind: 'pack' }, t, vp)).toEqual(
        cameraAt(index, { kind: 'pack' }, t, vp),
      );
    }
  });

  it('follows the leader closely', () => {
    for (const t of [20, 50, 80]) {
      const v = cameraAt(index, { kind: 'leader' }, t, vp);
      const lead = poseAt(index, leaderAt(index, t), t);
      expect(Math.hypot(v.cx - lead.x, v.cy - lead.y)).toBeLessThan(40);
    }
  });

  it('follows a chosen car', () => {
    const v = cameraAt(index, { kind: 'car', car: 5 }, 30, vp);
    const p = poseAt(index, 5, 30);
    const [sx, sy] = worldToScreen(v, vp, p.x, p.y);
    expect(Math.abs(sx - vp.width / 2)).toBeLessThan(200);
    expect(Math.abs(sy - vp.height / 2)).toBeLessThan(200);
  });

  it('moves smoothly from frame to frame, including through leader changes', () => {
    let maxJumpPx = 0;
    let leaderChanges = 0;
    let prevLeader = leaderAt(index, 0);
    for (let t = 1; t < index.duration; t += 1 / 60) {
      const a = cameraAt(index, { kind: 'leader' }, t, vp);
      const b = cameraAt(index, { kind: 'leader' }, t + 1 / 60, vp);
      const lead = leaderAt(index, t);
      if (lead !== prevLeader) leaderChanges++;
      prevLeader = lead;
      maxJumpPx = Math.max(maxJumpPx, Math.hypot(b.cx - a.cx, b.cy - a.cy) * a.zoom);
    }
    expect(leaderChanges).toBeGreaterThan(0);
    // At 1x speed and 60 fps the view never moves more than a few cars' widths per frame.
    expect(maxJumpPx).toBeLessThan(60);
  });

  it('fits the whole pack, and the whole track in track mode', () => {
    const t = 70;
    const v = cameraAt(index, { kind: 'pack' }, t, vp);
    for (let car = 0; car < index.cars.length; car++) {
      const p = poseAt(index, car, t);
      const [sx, sy] = worldToScreen(v, vp, p.x, p.y);
      expect(sx).toBeGreaterThanOrEqual(0);
      expect(sx).toBeLessThanOrEqual(vp.width);
      expect(sy).toBeGreaterThanOrEqual(0);
      expect(sy).toBeLessThanOrEqual(vp.height);
    }
    const track = trackFitView(index, vp);
    const b = index.replay.track.bounds;
    const [x0, y0] = worldToScreen(track, vp, b.min_x, b.min_y);
    const [x1, y1] = worldToScreen(track, vp, b.max_x, b.max_y);
    expect(x0).toBeGreaterThan(0);
    expect(y0).toBeGreaterThan(0);
    expect(x1).toBeLessThan(vp.width);
    expect(y1).toBeLessThan(vp.height);
  });

  it('blends views with zoom in log space', () => {
    const v = blendViews({ cx: 0, cy: 0, zoom: 1 }, { cx: 10, cy: 20, zoom: 4 }, 0.5);
    expect(v).toEqual({ cx: 5, cy: 10, zoom: 2 });
  });
});

describe('playback clock', () => {
  it('only moves when ticked, scaled by speed, and stops at the end', () => {
    const c = new PlaybackClock(10);
    c.tick(1);
    expect(c.time).toBe(0);
    c.play();
    c.tick(1);
    expect(c.time).toBe(1);
    c.setSpeed(4);
    c.tick(0.5);
    expect(c.time).toBe(3);
    c.setSpeed(16);
    c.tick(1);
    expect(c.time).toBe(10);
    expect(c.isPlaying).toBe(false);
    expect(c.state().ended).toBe(true);
  });

  it('seeks to exact times and clamps', () => {
    const c = new PlaybackClock(10);
    c.seek(3.25);
    expect(c.time).toBe(3.25);
    c.seek(-1);
    expect(c.time).toBe(0);
    c.seek(99);
    expect(c.time).toBe(10);
    c.play();
    expect(c.time).toBe(0);
    c.restart();
    expect(c.isPlaying).toBe(true);
  });

  it('notifies subscribers', () => {
    const c = new PlaybackClock(10);
    const seen: number[] = [];
    const off = c.subscribe((s) => seen.push(s.time));
    c.seek(2);
    off();
    c.seek(3);
    expect(seen).toEqual([2]);
  });
});

describe('effects', () => {
  it('are identical every time the same moment is drawn', () => {
    const a = new ParticleBuffer();
    const b = new ParticleBuffer();
    particlesAt(index, 3.3, a);
    particlesAt(index, 50, b);
    particlesAt(index, 3.3, b);
    expect(b.count).toBe(a.count);
    expect(Array.from(b.x.slice(0, b.count))).toEqual(Array.from(a.x.slice(0, a.count)));
  });

  it('throw sparks right after a contact event and none long after', () => {
    const contact = index.replay.events.find((e) => e.type === 'contact')!;
    const buf = new ParticleBuffer();
    particlesAt(index, contact.t_s + 0.1, buf);
    const sparks = Array.from(buf.kind.slice(0, buf.count)).filter(
      (k) => k === ParticleKind.Spark,
    ).length;
    expect(sparks).toBeGreaterThan(10);
    particlesAt(index, contact.t_s + 30, buf);
    expect(
      Array.from(buf.kind.slice(0, buf.count)).filter((k) => k === ParticleKind.Spark),
    ).toHaveLength(0);
  });

  it('smoke the driven wheels during the wheelspin at the start', () => {
    const buf = new ParticleBuffer();
    particlesAt(index, 0.6, buf);
    expect(
      Array.from(buf.kind.slice(0, buf.count)).filter((k) => k === ParticleKind.Smoke).length,
    ).toBeGreaterThan(8);
  });

  it('keep the launch smoke short and tight to the driven wheels, so the grid reads as cars', () => {
    const buf = new ParticleBuffer();
    for (const t of [0.3, 0.6, 1, 1.5]) {
      particlesAt(index, t, buf);
      let biggest = 0;
      for (let i = 0; i < buf.count; i++)
        // What the stage draws: a puff under the coverage floor is left out.
        if (buf.kind[i] === ParticleKind.Smoke && puffCover(buf.alpha[i]!) >= PUFF_MIN_COVER)
          biggest = Math.max(biggest, buf.a[i]!);
      // A puff never grows past 0.8 m across the radius: about a tire's length.
      expect(biggest, `t=${t}`).toBeLessThan(0.8);
    }
  });
});
