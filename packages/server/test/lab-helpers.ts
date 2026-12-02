import { join } from 'node:path';
import type { LabTrainConfig } from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import { trainerCommand, type TrainerCommand } from '../src/lab.js';
import { openGt3, repoRoot, tempDir } from './helpers.js';
import type { Gt3Options } from '../src/gt3.js';

export const STAND_IN_TRAINER = join(import.meta.dirname, 'stand-ins', 'gt3-train.ts');
// The trainer reads its tracks from the repository.
export const repoTracksDir = join(repoRoot, 'tracks');
/** A small scoring set, so a test scores in seconds. */
export const SMALL_SET = { designs: 2, tracks: 1 };

export function standInTrainer(env: Record<string, string> = {}): TrainerCommand {
  const t = trainerCommand(STAND_IN_TRAINER);
  return { ...t, env: { GT3_STAND_IN_STEP_MS: '20', ...env } };
}

export async function openLabGt3(
  label: string,
  overrides: Partial<Gt3Options> = {},
): Promise<{ p: Gt3; dir: string; cleanup: () => Promise<void> }> {
  const t = tempDir(label);
  const p = await openGt3(t.dir, {
    tracksDir: repoTracksDir,
    lab: { trainer: standInTrainer(), threads: 2, pollMs: 25, scoringSize: SMALL_SET },
    ...overrides,
  });
  return {
    p,
    dir: t.dir,
    cleanup: async () => {
      await p.close();
      t.cleanup();
    },
  };
}

export function smallConfig(over: Partial<LabTrainConfig> = {}): LabTrainConfig {
  return {
    seed: 11,
    hidden: [16, 8],
    inputs: ['car_dynamics', 'line', 'profile', 'tires'],
    iterations: 2,
    runs: 4,
    laps: 1,
    training_cars: { reference: true, baselines: false, random_designs: 0 },
    tracks: { public: ['copper-quay'], generated: 0 },
    race_share: 0,
    manners: { push: 0, balanced: 1, save_tires: 0, defend: 0 },
    fit: { epochs: 1, final_epochs: 1, lr_start: 0.001, lr_end: 0.001, batch: 64 },
    ...over,
  };
}
