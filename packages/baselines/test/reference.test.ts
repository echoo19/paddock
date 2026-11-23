import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Ruleset, Track } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { loadReferenceDesign } from '../src/index.js';

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const readJson = (...p: string[]): unknown =>
  JSON.parse(readFileSync(join(repoRoot, ...p), 'utf8'));
const ruleset = readJson('rules', 'formula-a-v1.json') as Ruleset;
const track = readJson('schemas', 'examples', 'track.example.json') as Track;

describe('reference car', () => {
  const sim = createStubSim();
  const reference = loadReferenceDesign();

  it('is legal under formula-a-v1 with budget to spare', () => {
    const result = sim.validateDesign(reference, ruleset);
    expect(result.errors).toEqual([]);
    expect(result.cost.total).toBeLessThan(ruleset.budget_cap);
    expect(result.mass_kg).toBeGreaterThanOrEqual(ruleset.min_mass_kg);
  });

  it('finishes a time trial on the example track', () => {
    const { telemetry } = sim.runTimeTrial({
      design: reference,
      ruleset,
      track,
      laps: 2,
      seed: 3,
      record_replay: false,
    });
    expect(telemetry.status).toBe('finished');
    expect(telemetry.laps_completed).toBe(2);
  });
});
