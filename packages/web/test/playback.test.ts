import { describe, expect, it } from 'vitest';
import { CH, FLAG } from '@paddock/shared';
import { blendViews, cameraAt, trackFitView, worldToScreen } from '../src/race/camera';
import { PlaybackClock } from '../src/race/clock';
import { ParticleBuffer, ParticleKind, particlesAt } from '../src/race/effects';
import {
  buildReplayIndex,
  frameAt,
  frameChannel,
  poseAt,
  wheelPositions,
} from '../src/race/replay-index';
import {
  buildMarkSegments,
  chunkMarks,
  markCountAt,
  MARK_CHUNK_FRAMES,
} from '../src/race/tire-marks';
import { leaderAt } from '../src/race/tower';
import { raceReplay } from './helpers';

const index = buildReplayIndex(raceReplay());
const vp = { width: 1600, height: 900 };

describe('tire marks', () => {
  const segments = buildMarkSegments(index);

  it('come from frames with the tire-mark bits, at the wheels', () => {
    expect(segments.length).toBeGreaterThan(50);
    for (const s of segments.slice(0, 40)) {
      const flags = frameChannel(index, s.car, s.frame, CH.flags);
      const bit = [FLAG.markFL, FLAG.markFR, FLAG.markRL, FLAG.markRR][s.wheel]!;
      expect(flags & bit).toBe(bit);
      const car = index.cars[s.car]!;
      const wheels = wheelPositions(
        car,
        frameChannel(index, s.car, s.frame, CH.x_cm) / 100,
        frameChannel(index, s.car, s.frame, CH.y_cm) / 100,
        frameChannel(index, s.car, s.frame, CH.heading_mrad) / 1000,
      );
      expect(s.bx).toBeCloseTo(wheels[s.wheel]![0], 6);
      expect(s.by).toBeCloseTo(wheels[s.wheel]![1], 6);
      expect(s.width).toBe(car.tireWidth);
    }
  });

  it('are sorted by frame, so what is on screen at t is a prefix', () => {
    for (let i = 1; i < segments.length; i++)
      expect(segments[i]!.frame).toBeGreaterThanOrEqual(segments[i - 1]!.frame);
  });

  it('rebuild identically after seeking back and forth', () => {
    const at = (t: number) => segments.slice(0, markCountAt(segments, frameAt(index, t)));
    const forward = at(60);
    at(5);
    at(100);
    const again = at(60);
    expect(again).toEqual(forward);
    expect(buildMarkSegments(index)).toEqual(segments);
    // Everything laid by t stays there for the rest of the race.
    expect(at(100).slice(0, forward.length)).toEqual(forward);
  });

  it('split into fixed chunks that cover every segment once', () => {
    const chunks = chunkMarks(segments, index.replay.frame_count);
    expect(chunks[0]!.start).toBe(0);
    expect(chunks.at(-1)!.end).toBe(segments.length);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i]!.start).toBe(chunks[i - 1]!.end);
      expect(chunks[i]!.firstFrame).toBe(chunks[i - 1]!.firstFrame + MARK_CHUNK_FRAMES);
    }
  });

  it('put the wheels where the design says', () => {
    const w = wheelPositions({ wheelbase: 3, trackWidth: 2 }, 10, 20, 0);
    expect(w).toEqual([
      [11.5, 19],
      [11.5, 21],
      [8.5, 19],
      [8.5, 21],
    ]);
    // Heading +90 degrees points down the screen; the left wheels move to +x.
    const d = wheelPositions({ wheelbase: 3, trackWidth: 2 }, 0, 0, Math.PI / 2);
    expect(d[0]![0]).toBeCloseTo(1);
    expect(d[0]![1]).toBeCloseTo(1.5);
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
});
