/**
 * The stub's side of SIM_API.md "The instinct driver": the radio, stopping early with a RaceStatus, and
 * the replay's `instinct` block. The server builds the live drive against these; the real simulator's own
 * tests hold it to the same rules.
 */
import { describe, expect, it } from 'vitest';
import {
  raceStatusOf,
  SimError,
  validateAs,
  type Design,
  type RaceCar,
  type RaceRequest,
  type RadioCall,
  type Ruleset,
  type Track,
} from '../src/index.js';
import { createStubSim } from '../src/stub-sim/index.js';
import { STUB_DT, STUB_INSTINCT_LAYER } from '../src/stub-sim/run.js';
import { readJson } from './helpers.js';

const sim = createStubSim();
const ruleset = readJson('rules', 'gt3-v1.json') as Ruleset;
const track = readJson('schemas', 'examples', 'track.example.json') as Track;
const reference = readJson('schemas', 'examples', 'design.reference.json') as Design;

function car(id: string, radio?: RadioCall[]): RaceCar {
  return {
    car_id: id,
    name: id,
    design: reference,
    ...(radio ? { driver: { kind: 'instinct' as const, radio } } : {}),
  };
}

function race(radio: RadioCall[] | undefined, extra: Partial<RaceRequest> = {}): RaceRequest {
  return {
    cars: [car('a'), car('b'), car('me', radio)],
    ruleset,
    track,
    laps: 2,
    seed: 7,
    ...extra,
  };
}

describe('the stub instinct', () => {
  it('leaves a race without a driver block exactly as it was', () => {
    const a = sim.runRace(race(undefined));
    const b = sim.runRace(race(undefined));
    expect(a.result.result_hash).toBe(b.result.result_hash);
    expect(a.replay?.instinct).toBeUndefined();
  });

  it('gives the same race for an empty radio and one that only says balanced', () => {
    const empty = sim.runRace(race([]));
    const balanced = sim.runRace(race([{ t_s: 0, command: 'balanced' }]));
    expect(balanced.result.classification).toEqual(empty.result.classification);
    // The radio is hashed as the changes it makes, so the two logs hash alike.
    expect(balanced.result.result_hash).toBe(empty.result.result_hash);
    expect(balanced.replay?.hash).toBe(empty.replay?.hash);
  });

  it('resolves the radio to its changes: the last of one step wins, a repeat changes nothing', () => {
    const plain = sim.runRace(race([{ t_s: 20, command: 'push' }]));
    // Two calls inside one 0.01 s step, the later one push; and a repeat of push later on.
    const busy = sim.runRace(
      race([
        { t_s: 19.991, command: 'defend' },
        { t_s: 19.995, command: 'push' },
        { t_s: 30, command: 'push' },
      ]),
    );
    expect(busy.result.result_hash).toBe(plain.result.result_hash);
    expect(busy.replay?.instinct?.commands).toEqual([
      { t_s: 0, command: 'balanced' },
      { t_s: 20, command: 'push' },
    ]);
  });

  it('records the instinct block, valid against the replay schema, one sample per frame', () => {
    const out = sim.runRace(race([{ t_s: 12.3456, command: 'push' }]));
    const replay = out.replay!;
    expect(validateAs('replay', replay).ok).toBe(true);
    const block = replay.instinct!;
    expect(block.car).toBe(2);
    expect(block.layer_size).toBe(STUB_INSTINCT_LAYER);
    expect(block.trace.length).toBe(replay.frame_count * (STUB_INSTINCT_LAYER + 3));
    expect(block.commands[0]).toEqual({ t_s: 0, command: 'balanced' });
    // The first step at or after 12.3456 s.
    const at = block.commands[1]!.t_s;
    expect(at).toBeGreaterThanOrEqual(12.3456);
    expect(at - 12.3456).toBeLessThan(STUB_DT);
  });

  it('changes the race only from the call on, and re-simulates to the same hash', () => {
    const quiet = sim.runRace(race([]));
    const pushed = sim.runRace(race([{ t_s: 20, command: 'push' }]));
    expect(pushed.result.result_hash).not.toBe(quiet.result.result_hash);
    const again = sim.runRace(race([{ t_s: 20, command: 'push' }]));
    expect(again.replay!.hash).toBe(pushed.replay!.hash);
    // Before 20 s both races are the same.
    const statusQuiet = { status: raceStatusOf(sim, { ...race([]), stop_at_s: 19.5 }) };
    const statusPushed = {
      status: raceStatusOf(sim, { ...race([{ t_s: 20, command: 'push' }]), stop_at_s: 19.5 }),
    };
    expect(statusPushed.status).toEqual(statusQuiet.status);
    expect(statusPushed.status.cars[2]!.command).toBe('balanced');
  });

  it('stops early with a status at the first step at or after stop_at_s', () => {
    const out = {
      status: raceStatusOf(sim, {
        ...race([{ t_s: 5, command: 'save_tires' }]),
        stop_at_s: 30.004,
      }),
    };
    expect(out.status.t_s).toBeGreaterThanOrEqual(30.004);
    expect(out.status.t_s - 30.004).toBeLessThan(STUB_DT);
    expect(out.status.cars.map((c) => c.car_id)).toEqual(['a', 'b', 'me']);
    expect(out.status.cars[2]!.command).toBe('save_tires');
    expect(out.status.cars[0]!.command).toBeUndefined();
    expect(out.status.cars.map((c) => c.position).sort((x, y) => x - y)).toEqual([1, 2, 3]);
  });

  it('refuses two instinct cars, a bad radio and a bad stop', () => {
    const code = (req: RaceRequest): string => {
      try {
        sim.runRace(req);
      } catch (err) {
        if (err instanceof SimError) return err.code;
        throw err;
      }
      return 'none';
    };
    expect(code({ ...race([]), cars: [car('a', []), car('b'), car('c', [])] })).toBe(
      'invalid_request',
    );
    expect(
      code(
        race([
          { t_s: 3, command: 'push' },
          { t_s: 3, command: 'defend' },
        ]),
      ),
    ).toBe('invalid_request');
    expect(code({ ...race([]), stop_at_s: 0 })).toBe('invalid_request');
  });

  it('drives a time trial with a radio log (the proposed practice run)', () => {
    const base = { design: reference, ruleset, track, laps: 2, seed: 3 };
    const balanced = sim.runTimeTrial({ ...base, driver: { kind: 'instinct', radio: [] } });
    const pushed = sim.runTimeTrial({
      ...base,
      driver: { kind: 'instinct', radio: [{ t_s: 0, command: 'push' }] },
    });
    const saved = sim.runTimeTrial({
      ...base,
      driver: { kind: 'instinct', radio: [{ t_s: 0, command: 'save_tires' }] },
    });
    const lap = (t: typeof balanced) => t.telemetry.laps[1]!.time_s;
    expect(lap(pushed)).toBeLessThan(lap(balanced));
    expect(lap(saved)).toBeGreaterThan(lap(balanced));
    expect(pushed.replay?.instinct?.car).toBe(0);
  });
});
