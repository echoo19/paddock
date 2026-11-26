import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { interpolateCar, parse, type Replay } from '@paddock/shared';
import { claimOf, type Inspection, type InspectionClaim } from '../src/data/inspection-types';
import {
  claimSection,
  DESIGN_CAR,
  ghostGap,
  ghostPair,
  LEAD_IN_S,
  REVERTED_CAR,
  timeAtProgress,
} from '../src/race/ghost';
import { dataDir } from './helpers';

const inspection: Inspection = parse(
  'inspection',
  JSON.parse(readFileSync(join(dataDir, 'inspections', 'ent_grip_monster.json'), 'utf8')),
);
const replayOf = (id: string): Replay =>
  parse(
    'replay',
    JSON.parse(readFileSync(join(dataDir, 'inspection-runs', `${id}.replay.json`), 'utf8')),
  );
const claimWhere = (f: (c: InspectionClaim) => boolean) => {
  const c = inspection.claims.find(f);
  if (!c) throw new Error('fixture has no such claim');
  return c;
};
/** The section-scoped claim with a measured effect furthest from zero. */
const scoped = (): InspectionClaim => {
  const all = inspection.claims.filter(
    (x) =>
      (claimOf(x).scope.sector !== undefined || claimOf(x).scope.corner_id !== undefined) &&
      x.effect !== undefined &&
      !!x.design_run_id,
  );
  const c = all.sort((a, b) => Math.abs(b.effect!) - Math.abs(a.effect!))[0];
  if (!c) throw new Error('fixture has no section-scoped claim');
  return c;
};
const pairOf = (c: InspectionClaim) =>
  ghostPair(replayOf(c.design_run_id!), replayOf(c.counterfactual_run_id!), claimOf(c));
const len = (r: Replay) => r.track.length_m * 100;

describe('ghost overlay', () => {
  it('merges the two runs into one two-car replay, the later run keeping its frames', () => {
    const c = scoped();
    const d = replayOf(c.design_run_id!);
    const r = replayOf(c.counterfactual_run_id!);
    const g = ghostPair(d, r, claimOf(c));
    expect(g.replay.cars.map((x) => x.name)).toEqual(['Design', 'Reverted']);
    expect(g.replay.frames).toHaveLength(2);
    for (const f of g.replay.frames) expect(f).toHaveLength(g.replay.frame_count * 12);
    // One run is not shifted at all; its recorded frames pass through.
    const still = g.shift[0] === 0 ? 0 : 1;
    expect(g.shift[still]).toBe(0);
    const src = still === 0 ? d : r;
    expect(g.replay.frames[still]!.slice(0, src.frames[0]!.length)).toEqual(src.frames[0]);
  });

  it('brings both cars level at the scoped section entry on the measured lap, and starts before it', () => {
    const c = scoped();
    const g = pairOf(c);
    const section = claimSection(claimOf(c), g.replay.track)!;
    expect(section.label).toBe(`Sector ${claimOf(c).scope.sector}`);
    // Distance along the lap from the section's entry, either way round: a
    // sector 1 entry is the start line, where 0.2 m short of it reads as a
    // whole lap round.
    const L = g.replay.track.length_m;
    const off = (car: number) => {
      const d =
        (((interpolateCar(g.replay, car, g.syncAt).s_cm / 100 - section.fromM) % L) + L) % L;
      return Math.min(d, L - d);
    };
    expect(off(DESIGN_CAR)).toBeLessThan(0.5);
    expect(off(REVERTED_CAR)).toBeLessThan(0.5);
    expect(ghostGap(g.replay, g.syncAt).meters).toBeLessThan(0.2);
    expect(g.startAt).toBeCloseTo(Math.max(0, g.syncAt - LEAD_IN_S), 6);
  });

  it('opens a gap through the section equal to the measured section-time effect', () => {
    const c = scoped();
    const g = pairOf(c);
    const section = claimSection(claimOf(c), g.replay.track)!;
    // The later car's arrival at the section exit, on the shared timeline.
    // The lap the cars are level on: progress at the sync point is that lap's
    // section entry, give or take a few centimetres either side of the line.
    const lap = Math.round(
      (interpolateCar(g.replay, DESIGN_CAR, g.syncAt).progress_cm - section.fromM * 100) /
        len(g.replay),
    );
    const exitCm = lap * len(g.replay) + section.toM * 100;
    const one = (car: number) => {
      const solo = { ...g.replay, cars: [g.replay.cars[car]!], frames: [g.replay.frames[car]!] };
      return timeAtProgress(solo, exitCm)!;
    };
    const later = Math.max(one(DESIGN_CAR), one(REVERTED_CAR));
    const gap = ghostGap(g.replay, later);
    // Whichever car was quicker through the section is ahead by the effect.
    expect(gap.ahead).toBe(c.effect! < 0 ? DESIGN_CAR : REVERTED_CAR);
    expect(gap.seconds!).toBeCloseTo(Math.abs(c.effect!), 1);
    expect(Math.abs(gap.seconds! - Math.abs(c.effect!))).toBeLessThan(0.02);
  });

  it('syncs a lap-time claim at the start of each best lap, and a whole-run metric at the start', () => {
    const lap = claimWhere((x) => claimOf(x).metric === 'lap_time' && !!x.design_run_id);
    const g = pairOf(lap);
    expect(g.section).toBeNull();
    expect(g.syncLabel).toMatch(/^lap \d start$/);
    const top = claimWhere((x) => claimOf(x).metric === 'top_speed' && !!x.design_run_id);
    const t = pairOf(top);
    expect(t.shift).toEqual([0, 0]);
    expect(t.startAt).toBe(0);
  });

  it('once both cars have taken the flag, gives the gap at the line, not where they rolled to', () => {
    const g = pairOf(scoped());
    const fin = (car: number) =>
      g.replay.events.find((e) => e.type === 'finish' && e.car === car)?.t_s;
    const f0 = fin(DESIGN_CAR);
    const f1 = fin(REVERTED_CAR);
    expect(f0).toBeDefined();
    expect(f1).toBeDefined();
    const end = (g.replay.frame_count - 1) * g.replay.dt_s;
    for (const t of [Math.max(f0!, f1!), end]) {
      const gap = ghostGap(g.replay, t);
      expect(gap.ahead).toBe(f0! < f1! ? DESIGN_CAR : REVERTED_CAR);
      expect(gap.seconds).toBeCloseTo(Math.abs(f1! - f0!), 6);
    }
  });

  it('is deterministic: the same inputs give the same merged replay', () => {
    const c = scoped();
    expect(JSON.stringify(pairOf(c).replay)).toBe(JSON.stringify(pairOf(c).replay));
  });

  it('labels a corner section by its turn, and a braking claim by the approach', () => {
    const track = replayOf(scoped().design_run_id!).track;
    const corner = track.corners[0]!;
    const base = {
      ...claimOf(scoped()),
      scope: { track_id: claimOf(scoped()).scope.track_id, corner_id: corner.id },
    };
    const turn = claimSection({ ...base, metric: 'corner_time' }, track)!;
    expect(turn).toEqual({ fromM: corner.start_m, toM: corner.end_m, label: `T${corner.id}` });
    const braking = claimSection({ ...base, metric: 'braking_distance' }, track)!;
    expect(braking.label).toBe(`T${corner.id} approach`);
    expect(braking.toM).toBe(corner.apex_m);
    expect(
      claimSection(
        { ...base, scope: { track_id: claimOf(scoped()).scope.track_id, corner_id: 999 } },
        track,
      ),
    ).toBeNull();
  });
});
