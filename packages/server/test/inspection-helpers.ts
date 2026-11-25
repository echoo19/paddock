import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PADDOCK_STANDARD_V1, type NoiseFloors } from '@paddock/shared';
import { NOISE_FLOOR_FORMAT, REPORTING_STEP, type NoiseFloorFile } from '../src/noise-floor.js';
import { canonicalJson, sha256Hex } from '../src/util.js';
import { rulesetPath } from './helpers.js';

/**
 * Floors used as test inputs: the example values from schemas/examples/inspection.example.json.
 * Tests that judge physics pick changes far larger than these.
 */
export const TEST_FLOORS: NoiseFloors = {
  lap_time: 0.02,
  sector_time: 0.02,
  corner_time: 0.01,
  corner_min_speed: 0.2,
  corner_exit_speed: 0.2,
  top_speed: 0.2,
  braking_distance: 1.0,
  tire_wear: 0.001,
};

export function rulesetHashOf(path = rulesetPath): string {
  return sha256Hex(canonicalJson(JSON.parse(readFileSync(path, 'utf8'))));
}

/** Writes a non-placeholder floors file pinned to `simVersion` and the ruleset, and returns its path. */
export function writeFloors(
  dir: string,
  simVersion: string,
  floors: NoiseFloors = TEST_FLOORS,
  overrides: Partial<NoiseFloorFile> = {},
): string {
  const tt = PADDOCK_STANDARD_V1.time_trial;
  const file: NoiseFloorFile = {
    format: NOISE_FLOOR_FORMAT,
    placeholder: false,
    note: 'test floors',
    sim_version: simVersion,
    ruleset: 'formula-a-v1',
    ruleset_hash: rulesetHashOf(),
    laps: tt.laps,
    seed: tt.seed,
    reference: null,
    perturbations: [],
    brake_threshold_pct: 5,
    metric_perturbations: {
      lap_time: [],
      sector_time: [],
      corner_time: [],
      corner_min_speed: [],
      corner_exit_speed: [],
      top_speed: [],
      braking_distance: [],
      tire_wear: [],
    },
    spread: floors,
    // Test floors are inputs, not measurements: their steps are kept at or under them so they load.
    reporting_step: Object.fromEntries(
      Object.entries(floors).map(([m, v]) => [
        m,
        Math.min(v, (REPORTING_STEP as Record<string, number>)[m] ?? 0),
      ]),
    ) as NoiseFloors,
    floors,
    tracks: [],
    ...overrides,
  };
  const path = join(dir, 'noise-floor.json');
  writeFileSync(path, JSON.stringify(file));
  return path;
}
