/**
 * The driver lab in tests: a Gt3 on the stub simulator with the repository's public tracks (the trainer
 * reads its tracks from the repository), the fixture baselines, and the stand-in trainer (stand-ins/).
 */
import { join } from 'node:path';
import type { LabTrainConfig, RaceRequest, TimeTrialRequest } from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import { trainerCommand, type TrainerCommand } from '../src/lab.js';
import type { SimPool } from '../src/sim-pool.js';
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

/**
 * STAND-IN for the WASM network field until it is merged: a pool that drops `driver.network` from every
 * request, so the committed instinct drives whatever network is sent (docs/briefs/phase11-server.md). Used
 * only by the WASM tests; the stub simulator takes the field itself.
 */
export function committedNetworkPool(inner: SimPool): SimPool {
  const strip = <T extends { driver?: unknown }>(x: T): T => {
    if (!x.driver || typeof x.driver !== 'object') return x;
    const { network: _n, ...d } = x.driver as Record<string, unknown>;
    return { ...x, driver: d };
  };
  return {
    runTimeTrial: (req: TimeTrialRequest, opts) => inner.runTimeTrial(strip(req), opts),
    runRace: (req: RaceRequest, opts) => inner.runRace({ ...req, cars: req.cars.map(strip) }, opts),
    raceStatus: (req, opts) => inner.raceStatus({ ...req, cars: req.cars.map(strip) }, opts),
    promote: (t) => inner.promote(t),
    get busy() {
      return inner.busy;
    },
    close: () => inner.close(),
  };
}
