/**
 * Golden replays (BUILD.md "Golden replays"): fixed requests whose replay hashes, recorded
 * from the WASM simulator, live in this directory.
 *
 * - `phase1-scripted.json`: driverless scripted runs (physics only).
 * - `phase2-time-trials.json`: time trials with the standard driver on public and generated
 *   tracks, so a driver or track-generator change shows up here too.
 *
 * A physics or driver change that alters a hash must bump the simulator version, update the
 * hash on purpose, and add a DECISIONS.md entry. An accidental hash change is a bug.
 *
 * To record new hashes on purpose: PADDOCK_UPDATE_GOLDEN=1 pnpm test:gates
 * (then run prettier on the JSON files). The native build is checked against the same files
 * by tests/sim-gates/tests/golden_native.rs, which is how native and WASM agreement is shown.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Design, Ruleset, Track } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import {
  RULESET_PATH,
  readJson,
  scriptedRequest,
  type ScriptedInputRow,
} from '../gates/phase1/support.js';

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

interface TimeTrialCase {
  name: string;
  design: string;
  /** A repo path to a track file, or `generated:<seed>` for generate_track(seed). */
  track: string;
  laps: number;
  seed: number;
  replay_hash: string;
  status: string;
  laps_completed: number;
  total_time_s: number;
  theoretical_lap_s: number;
}

interface TimeTrialFile {
  description: string;
  sim_version: string;
  ruleset: string;
  cases: TimeTrialCase[];
}

const goldenPath = join(import.meta.dirname, 'phase1-scripted.json');
const golden = JSON.parse(readFileSync(goldenPath, 'utf8')) as GoldenFile;
const ttPath = join(import.meta.dirname, 'phase2-time-trials.json');
const ttGolden = JSON.parse(readFileSync(ttPath, 'utf8')) as TimeTrialFile;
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

describe('golden time trials with the standard driver (WASM)', () => {
  const sim = loadWasmSim();
  const ruleset = readJson<Ruleset>(RULESET_PATH);

  const trackFor = (spec: string): Track =>
    spec.startsWith('generated:')
      ? sim.generateTrack(Number(spec.slice('generated:'.length)))
      : readJson<Track>(spec);

  const run = (c: TimeTrialCase) =>
    sim.runTimeTrial({
      design: readJson<Design>(c.design),
      ruleset,
      track: trackFor(c.track),
      laps: c.laps,
      seed: c.seed,
      record_replay: false,
    }).telemetry;

  if (update) {
    it('records hashes (PADDOCK_UPDATE_GOLDEN=1)', () => {
      ttGolden.sim_version = sim.version();
      for (const c of ttGolden.cases) {
        const t = run(c);
        c.replay_hash = t.replay_hash;
        c.status = t.status;
        c.laps_completed = t.laps_completed;
        c.total_time_s = t.total_time_s;
        c.theoretical_lap_s = t.theoretical_lap_s ?? -1;
      }
      writeFileSync(ttPath, `${JSON.stringify(ttGolden, null, 2)}\n`);
    });
    return;
  }

  it('has distinct hashes and the current simulator version', () => {
    expect(ttGolden.cases.length).toBeGreaterThanOrEqual(5);
    expect(new Set(ttGolden.cases.map((c) => c.replay_hash)).size).toBe(ttGolden.cases.length);
    expect(sim.version()).toBe(ttGolden.sim_version);
  });

  for (const c of ttGolden.cases) {
    it(`reproduces ${c.name}`, () => {
      const t = run(c);
      expect(t.replay_hash).toBe(c.replay_hash);
      expect(t.status).toBe(c.status);
      expect(t.laps_completed).toBe(c.laps_completed);
      expect(t.total_time_s).toBe(c.total_time_s);
      expect(t.theoretical_lap_s).toBe(c.theoretical_lap_s);
    });
  }
});
