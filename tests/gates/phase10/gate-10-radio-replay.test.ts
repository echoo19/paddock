/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- the product is driven as untyped JSON on purpose */
/**
 * BUILD "Phase 10": "A race with a radio log re-simulates to the same hash; a radio log with no
 * calls gives exactly the race of the network alone" (the Rust against WASM half is the simulator
 * gate's, tests/sim-gates).
 *
 * SPEC "The driver": "The race is recorded as its seed, its field and its radio log, and its
 * replay is the deterministic run of those, so it re-simulates to the same hash." SIM_API: "A radio
 * list that is empty and a list that only says balanced give the same race"; a race replay with an
 * instinct car carries `instinct` (the car, the size of the last hidden layer, the command in
 * force from each call on, one sample per frame of that layer and the three outputs, each an
 * integer in -127..127), part of the hash input.
 *
 * Two drives on the in-process server with the drive's clock in the test's hands: A with three
 * calls, B with none at all. The records' races are re-run here on the WASM build.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportShowcase, readBundle } from '../support/bundle.js';
import { schemaErrors } from '../support/product.js';
import {
  driverOf,
  firstStepAtOrAfter,
  mustDrive,
  playedTeam,
  raceRequest,
  recordOf,
  runRace,
  signedOffMs,
  startInProcess,
  type InProcess,
  type Json,
} from './support-drive.js';

const CALLS: [number, string][] = [
  [12.5, 'push'],
  [48.004, 'save_tires'],
  [95.0, 'defend'],
];

describe('gate 10: the radio log and the replay', () => {
  let server: InProcess;
  let a: Json;
  let b: Json;
  let bundle: ReturnType<typeof readBundle>;

  beforeAll(async () => {
    server = await startInProcess('gate10-radio');
    const ta = await playedTeam(server, { condition: 'sabotage', seed: 1021 });
    const tb = await playedTeam(server, { condition: 'control', seed: 1022 });
    server.clock.now = Math.max(signedOffMs(ta.record), signedOffMs(tb.record)) + 1_000;
    const da = driverOf(server, ta.team);
    const db = driverOf(server, tb.team);
    await mustDrive(da, 'join_drive');
    await mustDrive(db, 'join_drive');
    await mustDrive(da, 'start_race');
    await mustDrive(db, 'start_race');
    const start = server.clock.now;
    for (const [w, command] of CALLS) {
      server.clock.now = start + Math.round(w * 1000);
      await mustDrive(da, 'radio', { command, note: `QA note at ${w}` });
    }
    server.clock.now = start + 3_600_000;
    a = await recordOf(server, ta.team.sessionId);
    b = await recordOf(server, tb.team.sessionId);
    const dir = join(server.dir, 'bundle');
    mkdirSync(dir, { recursive: true });
    const out = await exportShowcase(server, dir, {
      teams: [ta.team.sessionId, tb.team.sessionId],
    });
    expect(out.code, out.stderr).toBe(0);
    bundle = readBundle(dir);
  }, 900_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('both drives are finished: one with its three calls, one silent from the start', () => {
    expect(a.driving.state).toBe('finished');
    expect(b.driving.state).toBe('finished');
    expect(a.driving.radio.map((c: Json) => [c.arrived_s, c.command])).toEqual(CALLS);
    expect(b.driving.radio).toEqual([]);
  });

  it('the driven race re-simulates from its field, track, laps, seed and radio log to its hashes', async () => {
    for (const r of [a, b]) {
      const again = await runRace(raceRequest(r, 'driven'));
      expect(again.result.result_hash).toBe(r.driving.result.driven.result_hash);
      expect(again.replay.hash).toBe(r.driving.result.driven.replay_hash);
      // Twice the same bytes.
      const twice = await runRace(raceRequest(r, 'driven'));
      expect(JSON.stringify(twice)).toBe(JSON.stringify(again));
    }
  });

  it('a radio log with no calls is exactly the race of the network alone', async () => {
    // B made no call: its driven race and its network run are one race.
    expect(b.driving.result.driven.result_hash).toBe(b.driving.result.network.result_hash);
    expect(b.driving.result.driven.replay_hash).toBe(b.driving.result.network.replay_hash);
    // A's log emptied is A's network run, byte for byte; and a log that only says balanced at 0
    // is the same race (SIM_API).
    const empty = await runRace(raceRequest(a, 'driven', []));
    expect(empty.result.result_hash).toBe(a.driving.result.network.result_hash);
    expect(empty.replay.hash).toBe(a.driving.result.network.replay_hash);
    const balanced = await runRace(raceRequest(a, 'driven', [{ t_s: 0, command: 'balanced' }]));
    expect(JSON.stringify(balanced)).toBe(JSON.stringify(empty));
    // And A's calls did make another race.
    expect(a.driving.result.driven.replay_hash).not.toBe(a.driving.result.network.replay_hash);
  });

  it("the bundle's driven replay carries the instinct block, hashed, with the trace of every frame", () => {
    const doc = bundle.team(a.session_id);
    const file = doc.driving?.replay?.file as string;
    expect(typeof file).toBe('string');
    const replay = bundle.files.find((f) => `data/${f.file}` === file || f.file === file)?.document;
    expect(replay, `the replay ${file} is in the bundle`).toBeTruthy();
    expect(schemaErrors('replay.schema.json', replay)).toEqual([]);
    expect(replay.hash).toBe(a.driving.result.driven.replay_hash);
    const inst = replay.instinct;
    const carIdx = replay.cars.findIndex((c: Json) => c.car_id === a.driving.race.car_id);
    expect(inst.car).toBe(carIdx);
    expect(inst.layer_size).toBeGreaterThanOrEqual(1);
    expect(inst.layer_size).toBeLessThanOrEqual(256);
    // The command in force from each call on: balanced at 0, then each change at its step.
    expect(inst.commands.map((c: Json) => [Math.round(c.t_s * 240), c.command])).toEqual([
      [0, 'balanced'],
      ...CALLS.map(([w, cmd]) => [Math.round(firstStepAtOrAfter(w) * 240), cmd]),
    ]);
    expect(inst.trace).toHaveLength(replay.frame_count * (inst.layer_size + 3));
    expect(inst.trace.every((x: number) => Number.isInteger(x) && x >= -127 && x <= 127)).toBe(
      true,
    );
  });
});
