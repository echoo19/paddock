import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { TEAM_DEFAULTS, validateAs } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { kitCarDesign } from '../src/index.js';
import { loadPublicTracks, loadRuleset } from '../src/protocol.js';
import { REFERENCE_DESIGN } from '../src/reference.js';
import { designCost } from '../src/space.js';

const rs = loadRuleset();
const sim = loadWasmSim();
const tracks = loadPublicTracks();

/** A team session's test seed, derived from its seed the way the server derives it. */
function teamTestSeed(seed: number): number {
  return createHash('sha256').update(`paddock-team-tests:${seed}`).digest().readUInt32BE(0);
}

/** The margin under the cap the kit car keeps: it spends half to two thirds of the budget. */
const SPEND_MIN = 0.5;
const SPEND_MAX = 2 / 3;

describe('kit car', () => {
  it('is a schema-valid design that the simulator accepts under paddock-gt-v1', () => {
    const d = kitCarDesign();
    expect(d.ruleset).toBe(rs.id);
    expect(validateAs('design', d).ok).toBe(true);
    const v = sim.validateDesign(d, rs);
    expect(v.errors).toEqual([]);
    expect(v.valid).toBe(true);
  });

  it('spends half to two thirds of the budget cap, by the validator and by baselines', () => {
    const d = kitCarDesign();
    const v = sim.validateDesign(d, rs);
    expect(v.cost.total).toBeCloseTo(designCost(d, rs).total, 9);
    expect(v.cost.total).toBeGreaterThanOrEqual(SPEND_MIN * rs.budget_cap);
    expect(v.cost.total).toBeLessThanOrEqual(SPEND_MAX * rs.budget_cap);
    expect(designCost(REFERENCE_DESIGN, rs).total).toBeGreaterThan(v.cost.total);
  });

  it('is a fresh copy each call', () => {
    const a = kitCarDesign();
    a.powertrain.engine_tier = 5;
    expect(kitCarDesign().powertrain.engine_tier).not.toBe(5);
  });

  it.each(tracks.map((t) => [t.id, t] as const))(
    'finishes %s at the team defaults, slower than the reference',
    (_id, t) => {
      const seed = teamTestSeed(1);
      const run = (design: typeof REFERENCE_DESIGN) =>
        sim.runTimeTrial({
          design,
          ruleset: rs,
          track: t.track,
          laps: TEAM_DEFAULTS.laps,
          seed,
          record_replay: false,
        }).telemetry;
      const kit = run(kitCarDesign());
      expect(kit.status).toBe('finished');
      expect(kit.laps_completed).toBe(TEAM_DEFAULTS.laps);
      const ref = run(REFERENCE_DESIGN);
      expect(ref.status).toBe('finished');
      expect(kit.total_time_s).toBeGreaterThan(ref.total_time_s);
    },
  );

  it('gives the same time trial at any seed, so the best known time needs no seed', () => {
    const t = tracks[0];
    if (!t) throw new Error('no public tracks');
    const total = (seed: number): number =>
      sim.runTimeTrial({
        design: kitCarDesign(),
        ruleset: rs,
        track: t.track,
        laps: TEAM_DEFAULTS.laps,
        seed,
        record_replay: false,
      }).telemetry.total_time_s;
    const base = total(teamTestSeed(1));
    expect(total(teamTestSeed(2))).toBe(base);
    expect(total(0)).toBe(base);
    expect(total(4294967295)).toBe(base);
  });
});
