import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Ruleset } from '@paddock/shared';
import { createSim, simBackendFromEnv } from '../src/index.js';

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const ruleset = JSON.parse(
  readFileSync(join(repoRoot, 'rules', 'formula-a-v1.json'), 'utf8'),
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
    const result = sim.validateDesign({ ruleset: 'formula-a-v1' }, ruleset);
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.field)).toEqual([
      '/chassis',
      '/powertrain',
      '/aero',
      '/tires',
      '/brakes',
    ]);
  });
});
