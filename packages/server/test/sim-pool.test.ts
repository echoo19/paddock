import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SimError, type Ruleset, type Track } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { InlineSimPool, WorkerSimPool, backgroundSlots, type SimPool } from '../src/sim-pool.js';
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

  it('keeps a worker free of background work and starts interactive tasks first', async () => {
    const t = tempDir('pool-priority');
    cleanups.push(t.cleanup);
    const gate = join(t.dir, 'gate');
    writeFileSync(gate, '');
    process.env.PADDOCK_TEST_GATE = gate;
    cleanups.push(() => {
      rmSync(gate, { force: true });
      delete process.env.PADDOCK_TEST_GATE;
    });
    const url = new URL('./fixtures/gated-sim.ts', import.meta.url).href;
    const pool = new WorkerSimPool({ kind: 'module', url }, 2);
    pools.push(pool);
    expect(backgroundSlots(2)).toBe(1);
    // Three held background races: one runs, two wait, and one worker stays free.
    const held = [1, 2, 3].map((s) => pool.runRace(race(s), { priority: 'background' }));
    await new Promise((r) => setTimeout(r, 200));
    expect(pool.queued).toEqual({ interactive: 0, background: 2 });
    // An interactive time trial runs on the free worker while the gauntlet-like work is held.
    const tt = await pool.runTimeTrial({
      design: referenceDesign,
      ruleset,
      track,
      laps: 1,
      seed: 9,
    });
    expect(tt.telemetry.status).toBe('finished');
    expect(pool.queued).toEqual({ interactive: 0, background: 2 });
    rmSync(gate, { force: true });
    const done = await Promise.all(held);
    expect(done.map((d) => d.result.seed)).toEqual([1, 2, 3]);
    expect(pool.busy).toBe(0);
  });

  it('a pool of one worker still runs background work, and interactive work goes first', async () => {
    const pool = new InlineSimPool(createStubSim());
    pools.push(pool);
    const order: string[] = [];
    const note = (label: string) => (v: unknown) => {
      order.push(label);
      return v;
    };
    const bg1 = pool.runRace(race(1), { priority: 'background' }).then(note('bg1'));
    const bg2 = pool.runRace(race(2), { priority: 'background' }).then(note('bg2'));
    const fg = pool.runRace(race(3)).then(note('fg'));
    await Promise.all([bg1, bg2, fg]);
    expect(order).toEqual(['fg', 'bg1', 'bg2']);
  });

  it('promotes a queued background task when someone starts waiting on it', async () => {
    const pool = new InlineSimPool(createStubSim());
    pools.push(pool);
    const order: string[] = [];
    const bg1 = pool.runRace(race(1), { priority: 'background' });
    const bg2 = pool.runRace(race(2), { priority: 'background' });
    pool.promote(bg2);
    pool.promote(Promise.resolve()); // unknown promises are ignored
    await Promise.all([bg1.then(() => order.push('bg1')), bg2.then(() => order.push('bg2'))]);
    expect(order).toEqual(['bg2', 'bg1']);
  });

  it('rejects queued work when closed', async () => {
    const pool = new InlineSimPool(createStubSim());
    const queued = pool.runRace(race(1), { priority: 'background' });
    await pool.close();
    await expect(queued).rejects.toMatchObject({ code: 'internal' });
    expect(pool.busy).toBe(0);
  });
});
