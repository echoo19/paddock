/**
 * Golden replays (BUILD.md "Golden replays"): fixed scripted requests whose replay hashes,
 * recorded from the WASM simulator, live in `phase1-scripted.json`. A physics change that
 * alters a hash must bump the simulator version, update the hash on purpose, and add a
 * DECISIONS.md entry. An accidental hash change is a bug.
 *
 * To record new hashes on purpose: PADDOCK_UPDATE_GOLDEN=1 pnpm test:gates
 * (then run prettier on the JSON file). The native build is checked against the same file by
 * tests/sim-gates/tests/golden_native.rs.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { readJson, scriptedRequest, type ScriptedInputRow } from '../gates/phase1/support.js';

interface GoldenCase {
  name: string;
  design: string;
  track: string;
  seed: number;
  duration_s: number;
  initial_speed_ms: number;
  inputs: ScriptedInputRow[];
  replay_hash: string;
  final_speed_ms: number;
}

interface GoldenFile {
  description: string;
  sim_version: string;
  ruleset: string;
  cases: GoldenCase[];
}

const goldenPath = join(import.meta.dirname, 'phase1-scripted.json');
const golden = JSON.parse(readFileSync(goldenPath, 'utf8')) as GoldenFile;
const update = process.env.PADDOCK_UPDATE_GOLDEN === '1';

function requestFor(c: GoldenCase) {
  return scriptedRequest({
    design: readJson(c.design),
    track: readJson(c.track),
    seed: c.seed,
    duration_s: c.duration_s,
    initial_speed_ms: c.initial_speed_ms,
    inputs: c.inputs,
    record_replay: false,
  });
}

describe('golden scripted replays (WASM)', () => {
  const sim = loadWasmSim();

  if (update) {
    it('records hashes (PADDOCK_UPDATE_GOLDEN=1)', () => {
      golden.sim_version = sim.version();
      for (const c of golden.cases) {
        const response = sim.runScripted(requestFor(c));
        c.replay_hash = response.replay_hash;
        c.final_speed_ms = response.final_state.speed_ms;
      }
      writeFileSync(goldenPath, `${JSON.stringify(golden, null, 2)}\n`);
    });
    return;
  }

  it('has at least three cases with distinct hashes', () => {
    expect(golden.cases.length).toBeGreaterThanOrEqual(3);
    expect(new Set(golden.cases.map((c) => c.replay_hash)).size).toBe(golden.cases.length);
  });

  it('runs on the simulator version the hashes were recorded with', () => {
    // A version bump without re-recording (or a re-record without a bump) is caught here.
    expect(sim.version()).toBe(golden.sim_version);
  });

  for (const c of golden.cases) {
    it(`reproduces ${c.name}`, () => {
      const response = sim.runScripted(requestFor(c));
      expect(response.replay_hash).toBe(c.replay_hash);
      expect(response.final_state.speed_ms).toBe(c.final_speed_ms);
    });
  }
});
