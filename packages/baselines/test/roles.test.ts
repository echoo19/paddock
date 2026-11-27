import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadWasmSim } from '@gt3/shared/wasm-sim';
import { readData, ROLES_PATH } from '../src/files.js';
import { contentHash, loadRuleset } from '../src/protocol.js';
import { rolesMismatch, type RoleStudy } from '../src/roles.js';

const rs = loadRuleset();
const sim = loadWasmSim();
const data = readData();
const study = JSON.parse(readFileSync(ROLES_PATH(), 'utf8')) as RoleStudy;
const current = { simVersion: sim.version(), rulesetHash: contentHash(rs) };

describe('the committed seat study (data/roles.json)', () => {
  it('is for the public winner, ruleset and simulator of the committed balance data', () => {
    expect(study.sim_version).toBe(data.sim_version);
    expect(study.sim_version).toBe(current.simVersion);
    expect(study.ruleset_id).toBe(data.ruleset_id);
    expect(study.ruleset_hash).toBe(data.ruleset_hash);
    expect(study.ruleset_hash).toBe(current.rulesetHash);
    expect(study.base).toEqual(data.winners.public.design);
    expect(rolesMismatch(study, data, rs, current)).toEqual([]);
  });

  it("starts from the base car's stored times in the balance data", () => {
    for (const t of data.winners.public.protocol.filter((x) => !x.held_out)) {
      const rows = study.ranges.filter((r) => r.scope === t.track_id);
      expect(rows.length, t.track_id).toBe(4);
      for (const r of rows) expect(r.base_s, `${r.role} ${t.track_id}`).toBe(t.scored_s);
    }
  });
});

describe('rolesMismatch', () => {
  const copy = (): RoleStudy => structuredClone(study);

  it('reports a study from a different base car', () => {
    const s = copy();
    s.base.powertrain.engine_tier = s.base.powertrain.engine_tier === 5 ? 4 : 5;
    expect(rolesMismatch(s, data, rs, current).join('\n')).toMatch(/base car/);
  });

  it('reports a study whose base times do not match the stored ones', () => {
    const s = copy();
    const r = s.ranges.find((x) => x.scope === data.protocol.tracks[0]?.id);
    if (!r) throw new Error('no range on the first track');
    r.base_s += 1.312;
    expect(rolesMismatch(s, data, rs, current).join('\n')).toMatch(/base time on/);
  });

  it('reports a study on a different ruleset hash', () => {
    const s = copy();
    s.ruleset_hash = '0'.repeat(64);
    const out = rolesMismatch(s, data, rs, current).join('\n');
    expect(out).toMatch(/not the shipped ruleset's/);
    expect(out).toMatch(/not balance.json's/);
  });

  it('reports a study on a different simulator version', () => {
    const s = copy();
    s.sim_version = '0.5.0';
    const out = rolesMismatch(s, data, rs, current).join('\n');
    expect(out).toMatch(/simulator 0.5.0 is not the current/);
    expect(out).toMatch(/simulator 0.5.0 is not balance.json's/);
  });

  it('reports a study made from other balance data', () => {
    const s = copy();
    s.base_source.name = 'some other winner';
    expect(rolesMismatch(s, data, rs, current).join('\n')).toMatch(/base_source/);
  });

  it('reports a budget table for other winners', () => {
    const s = copy();
    const row = s.spend[0];
    if (!row) throw new Error('no budget rows');
    row.spend.powertrain += 20;
    expect(rolesMismatch(s, data, rs, current).join('\n')).toMatch(/budget table/);
  });

  it('reports a study in the old format, without its provenance', () => {
    const { base, ranges, spend } = copy();
    const old = { base, ranges, spend } as unknown as RoleStudy;
    expect(rolesMismatch(old, data, rs, current).length).toBeGreaterThan(0);
  });
});
