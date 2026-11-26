import { describe, expect, it } from 'vitest';
import { canonicalJson, loadRuleset } from '../src/protocol.js';
import { fitAero } from '../src/optimizer.js';
import { REFERENCE_DESIGN } from '../src/reference.js';
import { designCost, isLegal, tidy } from '../src/space.js';
import { sampleValues, TIP_PARAMETERS, tipValue, withValue } from '../src/tips.js';

const rs = loadRuleset();
const reference = tidy(REFERENCE_DESIGN, rs);
const fullSpend = fitAero(reference, rs);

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
        // The freed points go to the aero, unless the splitter and wing are already full size.
        const full = d.aero.splitter_pct === 100 && d.aero.rear_wing_pct === 100;
        if (!full) expect(designCost(d, rs).total).toBeGreaterThan(rs.budget_cap - 0.5);
      }
    }
  });
});
