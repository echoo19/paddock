import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalJson, contentHash, loadRuleset } from '../src/protocol.js';
import { fitWings } from '../src/optimizer.js';
import { REFERENCE_DESIGN } from '../src/reference.js';
import { designCost, isLegal, tidy } from '../src/space.js';
import {
  RIGHT_PCT,
  RIGHT_REF_PCT,
  sampleValues,
  TIP_PARAMETERS,
  tipValue,
  withValue,
  WRONG_PCT,
  type TipBasis,
} from '../src/tips.js';
import { pkgDir } from '../src/files.js';

const rs = loadRuleset();
const reference = tidy(REFERENCE_DESIGN, rs);
const fullSpend = fitWings(reference, rs);

describe('tip sweeps', () => {
  it('set exactly the requested value and keep the car legal, or give up', () => {
    for (const base of [reference, fullSpend]) {
      if (!base) throw new Error('no full-spend car');
      for (const p of TIP_PARAMETERS) {
        const values = sampleValues(p, base, base, rs);
        expect(values.length).toBeGreaterThan(1);
        let legal = 0;
        for (const v of values) {
          const d = withValue(base, p, v, rs);
          if (!d) continue;
          legal++;
          expect(isLegal(d, rs)).toBe(true);
          expect(canonicalJson(tipValue(d, p))).toBe(canonicalJson(v));
        }
        expect(legal).toBeGreaterThan(1);
      }
    }
  });

  it('keep a full-spend car at full spend when a choice changes its price', () => {
    if (!fullSpend) throw new Error('no full-spend car');
    for (const p of ['powertrain.engine_tier', 'tires.compound', 'brakes.size_tier'] as const) {
      for (const v of sampleValues(p, fullSpend, fullSpend, rs)) {
        const d = withValue(fullSpend, p, v, rs);
        if (!d) continue;
        // The freed points go to the wings, unless both wings are already full size.
        const full = d.aero.front_wing_pct === 100 && d.aero.rear_wing_pct === 100;
        if (!full) expect(designCost(d, rs).total).toBeGreaterThan(rs.budget_cap - 0.5);
      }
    }
  });
});

const path = join(pkgDir(), 'data', 'tip-basis.json');
describe('committed tip basis', () => {
  const basis = (): TipBasis => JSON.parse(readFileSync(path, 'utf8')) as TipBasis;

  it('is for the shipped ruleset and names parameters as the rationale schema does', () => {
    expect(basis().ruleset_id).toBe(rs.id);
    expect(basis().ruleset_hash).toBe(contentHash(rs));
    for (const r of basis().rows) expect(TIP_PARAMETERS).toContain(r.parameter);
  });

  it('labels values by its own thresholds', () => {
    for (const r of basis().rows) {
      for (const v of r.values) {
        if (v.verdict === 'right') {
          expect(
            Math.max(v.total_cost_pct ?? Infinity, v.lap_cost_pct ?? Infinity),
          ).toBeLessThanOrEqual(RIGHT_PCT);
          expect(v.reference_total_cost_pct ?? Infinity).toBeLessThanOrEqual(RIGHT_REF_PCT);
        }
        if (v.verdict === 'wrong') {
          expect(Math.min(v.total_cost_pct ?? -1, v.lap_cost_pct ?? -1)).toBeGreaterThanOrEqual(
            WRONG_PCT,
          );
          expect(v.reference_total_cost_pct ?? -1).toBeGreaterThanOrEqual(WRONG_PCT);
          if (v.reoptimized_total_cost_pct !== undefined) {
            expect(v.reoptimized_total_cost_pct).toBeGreaterThanOrEqual(WRONG_PCT);
          }
        }
      }
      // A wrong value inherits only from a re-optimized wrong value on the same parameter.
      const wrong = r.values.filter((v) => v.verdict === 'wrong');
      if (wrong.length)
        expect(wrong.some((v) => v.reoptimized_total_cost_pct !== undefined)).toBe(true);
    }
  });
});
