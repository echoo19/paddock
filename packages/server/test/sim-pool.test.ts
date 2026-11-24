import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SimError, type Ruleset, type Track } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { InlineSimPool, WorkerSimPool, type SimPool } from '../src/sim-pool.js';
import { readJsonGz } from '../src/util.js';
import {
  readJson,
  referenceDesign,
  minimalDesign,
  rulesetPath,
  tempDir,
  tracksDir,
} from './helpers.js';

const ruleset = readJson<Ruleset>(rulesetPath);
const track = readJson<Track>(join(tracksDir, 'alpha-ring.json'));
const pools: SimPool[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.close()));
  while (cleanups.length) cleanups.pop()?.();
});

function race(seed: number) {
  return {
    cars: [
      { car_id: 'a', name: 'A', design: referenceDesign },
      { car_id: 'b', name: 'B', design: minimalDesign },
      { car_id: 'c', name: 'C', design: referenceDesign },
    ],
    ruleset,
    track,
    laps: 1,
    seed,
    contact: true,
  };
}

describe('simulator worker pool', () => {
  it('gives the same results as the inline pool for any pool size', async () => {
    const inline = new InlineSimPool(createStubSim());
    const one = new WorkerSimPool({ kind: 'stub' }, 1);
    const three = new WorkerSimPool({ kind: 'stub' }, 3);
    pools.push(inline, one, three);
    const seeds = [1, 2, 3, 4, 5, 6];
    const hashes = async (pool: SimPool) =>
      (await Promise.all(seeds.map((s) => pool.runRace(race(s))))).map((r) => r.result.result_hash);
    const expected = await hashes(inline);
    expect(await hashes(one)).toEqual(expected);
    expect(await hashes(three)).toEqual(expected);
    const tt = await three.runTimeTrial({
      design: referenceDesign,
      ruleset,
      track,
      laps: 1,
      seed: 9,
    });
    const ttInline = await inline.runTimeTrial({
      design: referenceDesign,
      ruleset,
      track,
      laps: 1,
      seed: 9,
    });
    expect(tt.telemetry).toEqual(ttInline.telemetry);
  });

  it('writes the compressed replay in the worker when asked', async () => {
    const t = tempDir('pool-replay');
    cleanups.push(t.cleanup);
    const pool = new WorkerSimPool({ kind: 'stub' }, 1);
    pools.push(pool);
    const path = join(t.dir, 'r.json.gz');
    const out = await pool.runRace(race(4), { replayPath: path });
    expect(out.replay_written).toBe(true);
    expect(existsSync(path)).toBe(true);
    expect(readJsonGz<{ kind: string }>(path)?.kind).toBe('race');
    const none = await pool.runRace(race(4));
    expect(none.replay_written).toBe(false);
    expect(none.result.result_hash).toBe(out.result.result_hash);
  });

  it('passes simulator errors through with their code', async () => {
    const pool = new WorkerSimPool({ kind: 'stub' }, 1);
    pools.push(pool);
    const err = await pool.runRace({ ...race(1), laps: 0 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SimError);
    expect((err as SimError).code).toBe('invalid_request');
  });

  it('fails the call with an internal error when a worker crashes, and recovers', async () => {
    const url = new URL('./fixtures/crash-sim.ts', import.meta.url).href;
    const pool = new WorkerSimPool({ kind: 'module', url }, 1);
    pools.push(pool);
    const before = await pool.runRace(race(1));
    const crash = await pool.runRace(race(666)).catch((e: unknown) => e);
    expect(crash).toMatchObject({
      code: 'internal',
      message: expect.stringContaining('stopped unexpectedly'),
    });
    const after = await pool.runRace(race(1));
    expect(after.result.result_hash).toBe(before.result.result_hash);
    expect(pool.busy).toBe(0);
  });
});
