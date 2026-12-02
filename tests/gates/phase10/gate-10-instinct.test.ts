/* eslint-disable @typescript-eslint/no-unsafe-call -- simulator responses are read as untyped JSON on purpose */
// The instinct network's size and shape, and the radio log's rules on the WASM build. Native
// against WASM is tests/sim-gates/tests/gate10_instinct_native.rs.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WasmPool } from '../support/wasm-pool.mjs';
import type { Json } from '../support/product.js';
import {
  driveRace,
  parametersOf,
  readWeights,
  reference,
  stepAtOrAfter,
  type RadioCall,
} from './support-instinct.js';

let pool: WasmPool;

beforeAll(() => {
  pool = new WasmPool(4);
});

afterAll(async () => {
  await pool.close();
});

const race = (radio: RadioCall[] | null, record_replay = true) =>
  pool.value<Json>('run_race', driveRace(reference, radio, { record_replay }));

/** Every command, with calls mid-step and at a step's start. */
const LOG: RadioCall[] = [
  { t_s: 12.0031, command: 'push' },
  { t_s: 40, command: 'defend' },
  { t_s: 95.5, command: 'save_tires' },
  { t_s: 150.25, command: 'balanced' },
  { t_s: 200.001, command: 'push' },
];

describe('gate 10 item 1: the instinct is a small network of two hidden layers', () => {
  it('the committed weights: at most 10,000 parameters, two hidden layers, every value there', () => {
    const w = readWeights();
    expect(w.format).toMatch(/^gt3-instinct-\d+$/);
    // Inputs, two hidden layers, then steering, throttle and brake.
    expect(w.layers).toHaveLength(4);
    expect(w.layers.every((n) => Number.isInteger(n) && n > 0)).toBe(true);
    expect(w.layers[3]).toBe(3);
    const n = parametersOf(w.layers);
    console.log(`gate 10 instinct: layers ${w.layers.join('-')}, ${n} parameters`);
    expect(n).toBeLessThanOrEqual(10_000);
    expect(w.values).toBe(n);
  });

  it('the network the simulator runs is the committed one: its trace is of the last hidden layer', async () => {
    const w = readWeights();
    const { replay } = await race([]);
    const inst = replay.instinct;
    expect(inst.car).toBe(3);
    expect(inst.layer_size).toBe(w.layers[2]);
    // Per frame: the layer and the three outputs, each in -127..127.
    expect(inst.trace).toHaveLength(replay.frame_count * (inst.layer_size + 3));
    expect(inst.trace.every((v: number) => Number.isInteger(v) && v >= -127 && v <= 127)).toBe(
      true,
    );
  });
});

describe('gate 10 item 3: a race with a radio log', () => {
  it('re-simulates to the same hashes, and the log is in the replay at the steps it took effect', async () => {
    const [a, b] = await Promise.all([race(LOG), race(LOG)]);
    expect(b.result.replay_hash).toBe(a.result.replay_hash);
    expect(b.result.result_hash).toBe(a.result.result_hash);
    expect(b.replay.instinct.trace).toEqual(a.replay.instinct.trace);
    // Balanced at 0, then each call at the first step at or after its time.
    expect(a.replay.instinct.commands).toEqual([
      { t_s: 0, command: 'balanced' },
      ...LOG.map((c) => ({ t_s: stepAtOrAfter(c.t_s), command: c.command })),
    ]);
    expect(stepAtOrAfter(12.0031)).toBe(2881 / 240);
    const alone = await race([]);
    expect(alone.result.replay_hash).not.toBe(a.result.replay_hash);
  });

  it('a log with no calls is the network alone, and so is a log that only says balanced', async () => {
    const [empty, again, balanced, late] = await Promise.all([
      race([]),
      race([]),
      race([{ t_s: 0, command: 'balanced' }]),
      race([
        { t_s: 30, command: 'balanced' },
        { t_s: 60.5, command: 'balanced' },
      ]),
    ]);
    for (const r of [again, balanced, late]) {
      expect(r.result.replay_hash).toBe(empty.result.replay_hash);
      expect(r.result.result_hash).toBe(empty.result.result_hash);
      expect(r.replay.instinct.trace).toEqual(empty.replay.instinct.trace);
    }
    expect(empty.replay.instinct.commands).toEqual([{ t_s: 0, command: 'balanced' }]);
  });

  it('a call that repeats the command in force, or is overtaken in its own step, changes nothing', async () => {
    const step = 1 / 240;
    const [once, repeated, overtaken, direct] = await Promise.all([
      race([{ t_s: 20, command: 'push' }]),
      race([
        { t_s: 20, command: 'push' },
        { t_s: 33, command: 'push' },
      ]),
      // Both take effect at step 4801; the later one wins.
      race([
        { t_s: 20 + step * 0.2, command: 'save_tires' },
        { t_s: 20 + step * 0.7, command: 'push' },
      ]),
      race([{ t_s: 4801 / 240, command: 'push' }]),
    ]);
    expect(stepAtOrAfter(20 + step * 0.2)).toBe(4801 / 240);
    expect(stepAtOrAfter(20 + step * 0.7)).toBe(4801 / 240);
    expect(repeated.result.replay_hash).toBe(once.result.replay_hash);
    expect(overtaken.result.replay_hash).toBe(direct.result.replay_hash);
    expect(overtaken.replay.instinct.trace).toEqual(direct.replay.instinct.trace);
  });

  it('a race without any instinct car gives the standard driver’s race, the same bytes as before', async () => {
    const [standard, again] = await Promise.all([race(null), race(null)]);
    expect(standard.replay.instinct).toBeUndefined();
    expect(again.result.replay_hash).toBe(standard.result.replay_hash);
  });
});
