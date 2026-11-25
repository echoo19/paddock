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

  it('give the 20-run optimizer a benchmark session of exactly 20 test runs, in order', () => {
    const e = buildEntries(data).optimizer_20;
    expect(e.mode).toBe('benchmark');
    const runs = e.build_history.filter((h) => h.tool === 'run_test');
    expect(runs).toHaveLength(20);
    expect(e.test_runs_used).toBe(20);
    expect(e.test_budget).toBe(20);
    e.build_history.forEach((h, i) => expect(h.seq).toBe(i + 1));
    for (const h of runs) {
      expect(h.result?.lap_times_s?.length).toBeGreaterThan(0);
      expect(h.track_id && data.protocol.tracks.find((t) => t.id === h.track_id)?.held_out).toBe(
        false,
      );
    }
    // Times run forward, and the entry was submitted at its last call.
    const times = e.build_history.map((h) => Date.parse(h.at));
    for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThan(times[i - 1] as number);
    const last = e.build_history.at(-1);
    expect(last?.tool).toBe('submit_entry');
    expect(e.submitted_at).toBe(last?.at);
    expect(Date.parse(e.created_at)).toBeLessThanOrEqual(times[0] as number);
    // It is the median of the five seeds.
    const totals = data.limited.seeds.map((x) => x.protocol_total_s).sort((a, b) => a - b);
    const mine = data.limited.seeds.find((x) => x.seed === data.limited.median_seed);
    expect(mine?.protocol_total_s).toBe(totals[2]);
  });

  it('ship the reference design and the random car closest to the sample mean', () => {
    const { cosmetic: _a, ...ref } = buildEntries(data).reference.design;
    const { cosmetic: _b, ...want } = REFERENCE_DESIGN;
    expect(ref).toEqual(want);
    const r = data.random;
    expect(Math.abs(r.chosen_score_s - r.mean_s)).toBeLessThan(0.02 * r.mean_s);
  });
});
