/**
 * The driver lab in tests: a Gt3 on the stub simulator with the repository's public tracks (the trainer
 * reads its tracks from the repository), the fixture baselines, and the stand-in trainer (stand-ins/): a
 * script of the real trainer's interface that answers in milliseconds and can be told to fail, so the
 * server's handling of jobs is tested fast. The real trainer runs in lab-wasm.test.ts.
 */
import { join } from 'node:path';
import type { LabTrainConfig } from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import { trainerCommand, type TrainerCommand } from '../src/lab.js';
import { openGt3, repoRoot, tempDir } from './helpers.js';
import type { Gt3Options } from '../src/gt3.js';

export const STAND_IN_TRAINER = join(import.meta.dirname, 'stand-ins', 'gt3-train.ts');
export const repoTracksDir = join(repoRoot, 'tracks');
/** A smaller scoring set than SPEC's, so a test scores in seconds: two designs and one generated track. */
export const SMALL_SET = { designs: 2, tracks: 1 };

/** The stand-in trainer, with its test controls. */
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

/** A small legal configuration. */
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

