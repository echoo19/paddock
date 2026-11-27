import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Ruleset } from '@paddock/shared';
import { existsSync } from 'node:fs';
import { resolveSimPkgDir } from '@paddock/shared/wasm-sim';
import { createSim, resolveSim, simBackendFromEnv } from '../src/index.js';

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const ruleset = JSON.parse(
  readFileSync(join(repoRoot, 'rules', 'paddock-gt-v1.json'), 'utf8'),
) as Ruleset;

describe('simulator backend selection', () => {
  it('defaults to the WASM simulator and accepts stub', () => {
    expect(simBackendFromEnv({})).toBe('wasm');
    expect(simBackendFromEnv({ PADDOCK_SIM: 'stub' })).toBe('stub');
    expect(() => simBackendFromEnv({ PADDOCK_SIM: 'native' })).toThrow(/must be "wasm" or "stub"/);
  });

  it('the stub backend validates designs against the ruleset', () => {
    const sim = createSim('stub');
    expect(sim.version()).toBe('0.0.0-stub');
    const result = sim.validateDesign({ ruleset: 'paddock-gt-v1' }, ruleset);
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.field)).toEqual([
      '/chassis',
      '/powertrain',
      '/aero',
      '/tires',
      '/brakes',
    ]);
  });

  it('resolveSim obeys an explicit choice and otherwise falls back to the stub only when WASM is not built', () => {
    expect(resolveSim('stub').backend).toBe('stub');
    expect(resolveSim(undefined, { PADDOCK_SIM: 'stub' }).backend).toBe('stub');
    expect(() => resolveSim(undefined, { PADDOCK_SIM: 'native' })).toThrow(/wasm/);
    const auto = resolveSim(undefined, {});
    if (existsSync(resolveSimPkgDir())) {
      expect(auto.backend).toBe('wasm');
      expect(auto.warning).toBeUndefined();
    } else {
      expect(auto.backend).toBe('stub');
      expect(auto.warning).toMatch(/not built/);
    }
  });
});
