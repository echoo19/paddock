import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SimError, type Ruleset, type Track } from '../src/index.js';
import {
  loadWasmSim,
  wrapSimExports,
  type SimWasmExports,
  resolveSimPkgDir,
  SIM_PKG_ENV,
  unwrapEnvelope,
  WasmSimNotBuiltError,
} from '../src/wasm-sim.js';
import { readJson, repoRoot } from './helpers.js';

const fakePkg = join(import.meta.dirname, 'fixtures', 'fake-sim-pkg');
const missingPkg = join(repoRoot, '.tmp', 'definitely-not-a-sim-pkg');
const ruleset = readJson('rules', 'paddock-gt-v1.json') as Ruleset;
const track = readJson('schemas', 'examples', 'track.example.json') as Track;

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof SimError) return err.code;
    throw err;
  }
  throw new Error('expected a SimError');
}

describe('loadWasmSim', () => {
  const saved = process.env[SIM_PKG_ENV];
  afterEach(() => {
    if (saved === undefined) delete process.env[SIM_PKG_ENV];
    else process.env[SIM_PKG_ENV] = saved;
  });

  it('looks in crates/sim-wasm/pkg under the repo root by default', () => {
    delete process.env[SIM_PKG_ENV];
    expect(resolveSimPkgDir()).toBe(join(repoRoot, 'crates', 'sim-wasm', 'pkg'));
  });

  it('honours PADDOCK_SIM_PKG, and an explicit pkgDir over that', () => {
    process.env[SIM_PKG_ENV] = fakePkg;
    expect(resolveSimPkgDir()).toBe(fakePkg);
    expect(resolveSimPkgDir({ pkgDir: missingPkg })).toBe(missingPkg);
    expect(loadWasmSim().version()).toBe('9.9.9-fake');
  });

  it('tells the user to run scripts/build-wasm.sh when the pkg is missing', () => {
    let error: unknown;
    try {
      loadWasmSim({ pkgDir: missingPkg });
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(WasmSimNotBuiltError);
    expect(String((error as Error).message)).toContain('scripts/build-wasm.sh');
    expect(String((error as Error).message)).toContain(missingPkg);
  });

  it('unwraps ok envelopes into parsed objects', () => {
    const sim = loadWasmSim({ pkgDir: fakePkg });
    expect(sim.validateDesign({}, ruleset)).toMatchObject({ valid: true, cost: { cap: 100 } });
    expect(sim.validateDesign(undefined, ruleset)).toMatchObject({ valid: false });
    expect(sim.generateTrack(5)).toMatchObject({ id: 'gen-1-5', kind: 'generated' });
  });

  it('throws SimError with the envelope code', () => {
    const sim = loadWasmSim({ pkgDir: fakePkg });
    expect(codeOf(() => sim.trackGeometry(track))).toBe('invalid_track');
    expect(
      codeOf(() =>
        sim.runTimeTrial({
          design: readJson('schemas', 'examples', 'design.reference.json') as never,
          ruleset,
          track,
          laps: 1,
          seed: 1,
        }),
      ),
    ).toBe('invalid_design');
  });

  it('reports garbage from the module as internal', () => {
    const sim = loadWasmSim({ pkgDir: fakePkg });
    expect(codeOf(() => sim.runRace({ cars: [], ruleset, track, laps: 1, seed: 1 }))).toBe(
      'internal',
    );
  });

  it('checks the seed range before crossing into WASM', () => {
    const sim = loadWasmSim({ pkgDir: fakePkg });
    expect(codeOf(() => sim.generateTrack(-3))).toBe('invalid_request');
  });
});

describe('runScripted', () => {
  const request = {
    design: readJson('schemas', 'examples', 'design.reference.json') as never,
    ruleset,
    track,
    seed: 1,
    duration_s: 12.5,
    inputs: [{ t_s: 0, throttle: 1, brake: 0, steer: 0 }],
  };

  it('calls the run_scripted export and unwraps its envelope', () => {
    const sim = loadWasmSim({ pkgDir: fakePkg });
    const out = sim.runScripted(request);
    expect(out.final_state.t_s).toBe(12.5);
    expect(out.replay_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(out.distance_m).toBe(4);
  });

  it('reports not_implemented when the simulator build lacks run_scripted', () => {
    const unused = (): string => {
      throw new Error('not called');
    };
    const older: SimWasmExports = {
      sim_version: () => '0.0.1',
      validate_design: unused,
      track_geometry: unused,
      generate_track: unused,
      theoretical_lap: unused,
      run_time_trial: unused,
      run_race: unused,
    };
    expect(codeOf(() => wrapSimExports(older).runScripted(request))).toBe('not_implemented');
  });
});

describe('unwrapEnvelope', () => {
  it('maps unknown error codes to internal and keeps the message', () => {
    try {
      unwrapEnvelope('{"ok":false,"error":{"code":"exploded","message":"boom"}}', 'x');
      throw new Error('expected SimError');
    } catch (err) {
      expect(err).toBeInstanceOf(SimError);
      expect((err as SimError).code).toBe('internal');
      expect((err as SimError).message).toContain('boom');
    }
  });

  it('rejects an envelope without ok', () => {
    expect(() => unwrapEnvelope('{"value":1}', 'x')).toThrow(/malformed envelope/);
  });
});
