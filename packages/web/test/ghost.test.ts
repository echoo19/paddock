import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { interpolateCar, parse, type Replay } from '@paddock/shared';
import type { Audit, AuditClaim } from '../src/data/audit-types';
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

const audit: Audit = parse(
  'audit',
  JSON.parse(readFileSync(join(dataDir, 'audits', 'ent_grip_monster.json'), 'utf8')),
);
const replayOf = (id: string): Replay =>
  parse(
    'replay',
    JSON.parse(readFileSync(join(dataDir, 'audit-runs', `${id}.replay.json`), 'utf8')),
  );
const claimWhere = (f: (c: AuditClaim) => boolean) => {
  const c = audit.claims.find(f);
  if (!c) throw new Error('fixture has no such claim');
  return c;
};
/** The section-scoped claim with a measured effect furthest from zero. */
const scoped = (): AuditClaim => {
  const all = audit.claims.filter(
    (x) =>
      (x.claim.scope.sector !== undefined || x.claim.scope.corner_id !== undefined) &&
      x.effect !== undefined &&
      !!x.design_run_id,
  );
  const c = all.sort((a, b) => Math.abs(b.effect!) - Math.abs(a.effect!))[0];
  if (!c) throw new Error('fixture has no section-scoped claim');
  return c;
};
const pairOf = (c: AuditClaim) =>
  ghostPair(replayOf(c.design_run_id!), replayOf(c.counterfactual_run_id!), c.claim);
const len = (r: Replay) => r.track.length_m * 100;

describe('ghost overlay', () => {
  it('merges the two runs into one two-car replay, the later run keeping its frames', () => {
    const c = scoped();
    const d = replayOf(c.design_run_id!);
    const r = replayOf(c.counterfactual_run_id!);
    const g = ghostPair(d, r, c.claim);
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
    const section = claimSection(c.claim, g.replay.track)!;
    expect(section.label).toBe(`Sector ${c.claim.scope.sector}`);
    const at = (car: number) => interpolateCar(g.replay, car, g.syncAt).s_cm / 100;
    expect(at(DESIGN_CAR)).toBeCloseTo(section.fromM, 0);
    expect(at(REVERTED_CAR)).toBeCloseTo(section.fromM, 0);
    expect(ghostGap(g.replay, g.syncAt).meters).toBeLessThan(0.2);
    expect(g.startAt).toBeCloseTo(Math.max(0, g.syncAt - LEAD_IN_S), 6);
  });

  it('opens a gap through the section equal to the measured section-time effect', () => {
    const c = scoped();
    const g = pairOf(c);
    const section = claimSection(c.claim, g.replay.track)!;
    // The later car's arrival at the section exit, on the shared timeline.
    const lap = Math.floor(
      interpolateCar(g.replay, DESIGN_CAR, g.syncAt).progress_cm / len(g.replay),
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
    const lap = claimWhere((x) => x.claim.metric === 'lap_time' && !!x.design_run_id);
    const g = pairOf(lap);
    expect(g.section).toBeNull();
    expect(g.syncLabel).toMatch(/^lap \d start$/);
    const top = claimWhere((x) => x.claim.metric === 'top_speed' && !!x.design_run_id);
    const t = pairOf(top);
    expect(t.shift).toEqual([0, 0]);
    expect(t.startAt).toBe(0);
  });

  it('is deterministic: the same inputs give the same merged replay', () => {
    const c = scoped();
    expect(JSON.stringify(pairOf(c).replay)).toBe(JSON.stringify(pairOf(c).replay));
  });

  it('labels a corner section by its turn, and a braking claim by the approach', () => {
    const track = replayOf(scoped().design_run_id!).track;
    const corner = track.corners[0]!;
    const base = {
      ...scoped().claim,
      scope: { track_id: scoped().claim.scope.track_id, corner_id: corner.id },
    };
    const turn = claimSection({ ...base, metric: 'corner_time' }, track)!;
    expect(turn).toEqual({ fromM: corner.start_m, toM: corner.end_m, label: `T${corner.id}` });
    const braking = claimSection({ ...base, metric: 'braking_distance' }, track)!;
    expect(braking.label).toBe(`T${corner.id} approach`);
    expect(braking.toM).toBe(corner.apex_m);
    expect(
      claimSection(
        { ...base, scope: { track_id: scoped().claim.scope.track_id, corner_id: 999 } },
        track,
      ),
    ).toBeNull();
  });
});
