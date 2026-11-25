import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateAs } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { buildEntries, entryText, ROLES } from '../src/entries.js';
import { ENTRIES_DIR, entryFileName, readData } from '../src/files.js';
import { contentHash, loadRuleset } from '../src/protocol.js';
import { REFERENCE_DESIGN } from '../src/reference.js';

const rs = loadRuleset();
const sim = loadWasmSim();
const data = readData();

describe('baseline entry files', () => {
  it('come from the current ruleset and simulator', () => {
    expect(data.ruleset_hash).toBe(contentHash(rs));
    expect(data.sim_version).toBe(sim.version());
  });

  it('are regenerated exactly from the committed balance data', () => {
    const built = buildEntries(data);
    for (const role of ROLES) {
      const file = readFileSync(join(ENTRIES_DIR(), entryFileName(role)), 'utf8');
      // The files are Prettier-formatted; their content must be exactly what the builder gives.
      expect(JSON.parse(file), role).toEqual(JSON.parse(entryText(built[role])));
    }
  });

  it('are schema-valid baselines with valid designs', () => {
    for (const role of ROLES) {
      const raw: unknown = JSON.parse(
        readFileSync(join(ENTRIES_DIR(), entryFileName(role)), 'utf8'),
      );
      const parsed = validateAs('entry', raw);
      expect(parsed.ok, role).toBe(true);
      if (!parsed.ok) continue;
      const e = parsed.value;
      expect(e.kind).toBe('baseline');
      expect(e.baseline).toBe(role);
      expect(e.ruleset).toBe(rs.id);
      const v = sim.validateDesign(e.design, rs);
      expect(v.errors, role).toEqual([]);
      for (const h of e.build_history) {
        if (h.design) expect(sim.validateDesign(h.design, rs).valid).toBe(true);
      }
    }
  });

  it('give the 20-run optimizer exactly 20 test runs, in order, with lap times', () => {
    const e = buildEntries(data).optimizer_20;
    const runs = e.build_history.filter((h) => h.tool === 'run_test');
    expect(runs).toHaveLength(20);
    expect(e.test_runs_used).toBe(20);
    runs.forEach((h, i) => {
      expect(h.seq).toBe(i + 1);
      expect(h.result?.lap_times_s?.length).toBeGreaterThan(0);
    });
  });

  it('ship the reference design and the random car closest to the sample mean', () => {
    const { cosmetic: _a, ...ref } = buildEntries(data).reference.design;
    const { cosmetic: _b, ...want } = REFERENCE_DESIGN;
    expect(ref).toEqual(want);
    const r = data.random;
    expect(Math.abs(r.chosen_score_s - r.mean_s)).toBeLessThan(0.02 * r.mean_s);
  });
});
