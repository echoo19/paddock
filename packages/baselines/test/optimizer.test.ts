import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { Evaluator } from '../src/harness.js';
import { mutate, crossover, repair, satisfies } from '../src/operators.js';
import { adapt } from '../src/balance.js';
import { limitedPlan, neighbours, optimizeLimited, optimizeUnlimited } from '../src/optimizer.js';
import { loadPublicTracks, loadRuleset } from '../src/protocol.js';
import { Rng } from '../src/rng.js';
import { randomDesigns } from '../src/sampler.js';
import { isLegal } from '../src/space.js';

const rs = loadRuleset();
const tracks = loadPublicTracks();
const sim = loadWasmSim();
let ev: Evaluator;

beforeAll(async () => {
  ev = await Evaluator.create({ ruleset: rs, tracks, workers: 3 });
});
afterAll(async () => {
  await ev.close();
});

const valid = (d: unknown): boolean => sim.validateDesign(d, rs).valid;

describe('variation operators', () => {
  it('never return an invalid design', () => {
    const rng = new Rng(3);
    const pool = randomDesigns(3, 40, rs);
    for (let i = 0; i < 1500; i++) {
      const a = rng.pick(pool);
      const b = rng.pick(pool);
      const child = repair(
        mutate(crossover(a, b, rng, rs), rng, rng.uniform(0.01, 0.5), rs),
        rng,
        rs,
      );
      if (child === null) continue;
      expect(isLegal(child, rs)).toBe(true);
      if (i % 10 === 0) expect(valid(child)).toBe(true);
    }
    for (const d of pool.slice(0, 5)) {
      for (const n of neighbours(d, 0.05, rs)) expect(valid(n)).toBe(true);
    }
  });
});

describe('pinned parameters', () => {
  it('stay pinned through adapt, repair, and every polish move', () => {
    const fixed = { params: { wheelbase: 2.2, front_wing: 100 } };
    for (const d of randomDesigns(11, 30, rs)) {
      const a = adapt(d, fixed, rs);
      if (!a) continue;
      expect(isLegal(a, rs)).toBe(true);
      expect(satisfies(a, fixed)).toBe(true);
      const moves = neighbours(a, 0.04, rs).filter((n) => satisfies(n, fixed));
      expect(moves.length).toBeGreaterThan(0);
      for (const n of moves) {
        expect(n.chassis.wheelbase_m).toBe(2.2);
        expect(n.aero.front_wing_pct).toBe(100);
      }
    }
  });
});

describe('limited optimizer', () => {
  it('uses exactly 20 test runs, is deterministic, and only tests valid designs', async () => {
    const opts = { evaluator: ev, ruleset: rs, tracks, seed: 42, budget: 20, laps: 1 };
    const a = await optimizeLimited(opts);
    const b = await optimizeLimited(opts);
    expect(a.runs).toHaveLength(20);
    expect(b).toEqual(a);
    for (const r of a.runs) expect(valid(r.design)).toBe(true);
    expect(valid(a.best)).toBe(true);
    // The incumbent was tested on every public track, and its total is those runs.
    const own = a.runs.filter((r) => JSON.stringify(r.design) === JSON.stringify(a.best));
    expect(new Set(own.map((r) => r.track.id))).toEqual(new Set(tracks.map((t) => t.id)));
    const c = await optimizeLimited({ ...opts, seed: 43 });
    expect(c.runs.map((r) => r.design)).not.toEqual(a.runs.map((r) => r.design));
  });

  it('decides only on complete public results', async () => {
    const a = await optimizeLimited({
      evaluator: ev,
      ruleset: rs,
      tracks,
      seed: 7,
      budget: 20,
      laps: 1,
    });
    const per = new Map<string, Set<string>>();
    for (const r of a.runs) {
      const k = JSON.stringify(r.design);
      per.set(k, (per.get(k) ?? new Set()).add(r.track.id));
    }
    const counts = [...per.values()].map((s) => s.size).sort();
    // Two screening-only designs, six designs run on all three public tracks.
    expect(counts).toEqual([1, 1, 3, 3, 3, 3, 3, 3]);
    expect(limitedPlan(20, 3)).toEqual({ screen: 4, complete: 2, children: 4 });
    for (const b of [3, 4, 5, 13, 20, 21]) {
      const p = limitedPlan(b, 3);
      expect(p.screen + p.complete * 2 + p.children * 3).toBe(b);
    }
  });

  it('respects other budgets exactly', async () => {
    for (const budget of [5, 13]) {
      const r = await optimizeLimited({
        evaluator: ev,
        ruleset: rs,
        tracks,
        seed: 9,
        budget,
        laps: 1,
      });
      expect(r.runs).toHaveLength(budget);
    }
  });
});

describe('unlimited optimizer', () => {
  it('is deterministic for a seed and returns a valid design no worse than its start', async () => {
    const config = {
      restarts: 2,
      initial: 8,
      mu: 4,
      lambda: 6,
      minGenerations: 2,
      maxGenerations: 3,
      stallGenerations: 2,
      polishSteps: [0.08],
    };
    const one = tracks.slice(0, 1);
    const a = await optimizeUnlimited({
      evaluator: ev,
      ruleset: rs,
      tracks: one,
      seed: 5,
      laps: 1,
      config,
    });
    const b = await optimizeUnlimited({
      evaluator: ev,
      ruleset: rs,
      tracks: one,
      seed: 5,
      laps: 1,
      config,
    });
    expect(b.best).toEqual(a.best);
    expect(b.total_s).toBe(a.total_s);
    expect(valid(a.best)).toBe(true);
    // The trace never gets worse.
    for (let i = 1; i < a.trace.length; i++) {
      expect(a.trace[i]).toBeLessThanOrEqual(a.trace[i - 1] as number);
    }
    expect(a.total_s).toBeLessThanOrEqual(a.trace[0] as number);
    // Each restart and the merge report how they ended.
    expect(a.phases.map((p) => p.label)).toEqual(['restart 1', 'restart 2', 'merged']);
    for (const p of a.phases) expect(['stalled', 'cap']).toContain(p.stop);
  });
});
