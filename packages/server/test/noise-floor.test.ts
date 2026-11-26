/**
 * Measuring the audit's noise floors, against a simulator double that honours
 * start_offset (the real one gains it on another branch), and the pin check of
 * the floors file committed in packages/server/audit.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PADDOCK_STANDARD_V1,
  SimError,
  type Ruleset,
  type SimEngine,
  type Telemetry,
  type TimeTrialRequest,
} from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { defaultNoiseFloorPath } from '../src/config.js';
import {
  NOISE_FLOOR_COMMAND,
  NOISE_FLOOR_PERTURBATIONS,
  NoiseFloorError,
  loadNoiseFloors,
  measureNoiseFloors,
  noiseFloorReport,
  reportingSteps,
  type NoiseFloorFile,
} from '../src/noise-floor.js';
import { TrackCatalog } from '../src/tracks.js';
import { canonicalJson, sha256Hex } from '../src/util.js';
import { referenceDesign, repoRoot, rulesetPath, tracksDir } from './helpers.js';

const ruleset = JSON.parse(readFileSync(rulesetPath, 'utf8')) as Ruleset;
const rulesetHash = sha256Hex(canonicalJson(ruleset));

/**
 * The stub, with a start offset that behaves like the real one is described:
 * back_m adds a fixed bias to lap 1 and the total (25 ms per metre) and extra
 * wear, which must not reach any floor; every offset adds a small, known
 * wobble to the flying laps (1 ms per unit) and to top speed.
 *
 * `topSpeed` says where the run's top speed is: on a flying lap (lap 1 held
 * 5 km/h under the flying laps), or on lap 1 (5 km/h over them, so with the
 * same wobble, plus the run-up bias of back_m, 0.1 km/h per metre).
 */
function offsetDouble(topSpeed: 'flying' | 'lap1' = 'flying'): SimEngine {
  const stub = createStubSim();
  return {
    ...stub,
    version: () => 'double-1',
    runTimeTrial(req: TimeTrialRequest) {
      const { start_offset: offset, ...rest } = req;
      const out = stub.runTimeTrial(rest);
      const back = offset?.back_m ?? 0;
      const side = offset?.lateral_m ?? 0;
      const wobble = 0.001 * (back + Math.abs(side));
      const t: Telemetry = structuredClone(out.telemetry);
      const flying = (l: Telemetry['laps'][number]) => ({
        ...l,
        time_s: l.time_s + wobble,
        top_speed_kph: l.top_speed_kph + 10 * wobble,
      });
      const flyingTop = Math.max(
        ...t.laps.filter((l) => l.lap > 1).map((l) => flying(l).top_speed_kph),
      );
      t.laps = t.laps.map((l) =>
        l.lap === 1
          ? {
              ...l,
              time_s: l.time_s + 0.025 * back,
              top_speed_kph: topSpeed === 'lap1' ? flyingTop + 5 + 0.1 * back : flyingTop - 5,
            }
          : flying(l),
      );
      t.best_lap_s = Math.min(...t.laps.filter((l) => l.lap > 1).map((l) => l.time_s));
      t.total_time_s += 0.025 * back;
      t.top_speed_kph = Math.max(...t.laps.map((l) => l.top_speed_kph));
      t.tire_wear = {
        fl: t.tire_wear.fl + 0.01 * back,
        fr: t.tire_wear.fr,
        rl: t.tire_wear.rl,
        rr: t.tire_wear.rr,
      };
      if (offset) t.replay_hash = sha256Hex(`${t.replay_hash}|${back}|${side}`);
      return { telemetry: t };
    },
  };
}

function catalog(sim: SimEngine): TrackCatalog {
  return new TrackCatalog(sim, tracksDir, PADDOCK_STANDARD_V1.held_out_seeds, () => {});
}

function measure(sim: SimEngine): NoiseFloorFile {
  return measureNoiseFloors({
    sim,
    ruleset,
    rulesetHash,
    tracks: catalog(sim).publicTracks(),
    reference: { name: 'reference', design: referenceDesign },
  });
}

describe('measuring noise floors', () => {
  it('takes the spread of each metric over the perturbations, without the start-distance bias', () => {
    const file = measure(offsetDouble());
    expect(file).toMatchObject({
      placeholder: false,
      sim_version: 'double-1',
      ruleset_hash: rulesetHash,
    });
    const biggest = Math.max(
      ...NOISE_FLOOR_PERTURBATIONS.map((o) => o.back_m + Math.abs(o.lateral_m)),
    );
    // The flying-lap wobble is the only lap-time noise; lap 1's 25 ms per metre is not in it.
    expect(file.spread.lap_time).toBeCloseTo(0.001 * biggest, 6);
    expect(file.spread.top_speed).toBeCloseTo(0.01 * biggest, 6);
    // Tire wear uses only the sideways perturbations, so the double's back_m wear bias is left out.
    expect(file.spread.tire_wear).toBe(0);
    // A floor is never smaller than the reporting step: max(spread, step), metric by metric.
    for (const m of Object.keys(file.floors) as (keyof typeof file.floors)[]) {
      expect(file.floors[m], m).toBe(Math.max(file.spread[m], file.reporting_step[m]));
      expect(file.reporting_step[m], m).toBeGreaterThan(0);
    }
    expect(file.floors.tire_wear).toBe(file.reporting_step.tire_wear);
    expect(file.tracks[0]?.reporting_step_source.braking_distance).toBe('trace_spacing');
    expect(noiseFloorReport(file)).toMatch(/max\(measured spread, reporting step\)/);
    expect(
      file.metric_perturbations.tire_wear.every((i) => NOISE_FLOOR_PERTURBATIONS[i]?.back_m === 0),
    ).toBe(true);
    expect(file.metric_perturbations.lap_time).toHaveLength(NOISE_FLOOR_PERTURBATIONS.length);
    // Top speed is reached on a flying lap in every run: every perturbation.
    expect(file.metric_perturbations.top_speed).toHaveLength(NOISE_FLOOR_PERTURBATIONS.length);
    expect(file.tracks.map((t) => t.track_id)).toEqual(
      catalog(offsetDouble())
        .publicTracks()
        .map((t) => t.track.id),
    );
    const report = noiseFloorReport(file);
    expect(report).toContain(NOISE_FLOOR_COMMAND);
    expect(report).toMatch(/back_m.*bias, not noise/s);
    expect(report).toContain('| `tire_wear` |');
  });

  it('takes top speed over the sideways perturbations when lap 1 holds it, so the run-up bias stays out', () => {
    const file = measure(offsetDouble('lap1'));
    const sideways = NOISE_FLOOR_PERTURBATIONS.filter((o) => o.back_m === 0);
    // Only the sideways wobble: 10 * 0.001 * the largest |lateral_m|. back_m's 0.1 km/h per metre is not in it.
    expect(file.spread.top_speed).toBeCloseTo(
      0.01 * Math.max(...sideways.map((o) => Math.abs(o.lateral_m))),
      6,
    );
    expect(file.metric_perturbations.top_speed).toEqual(file.metric_perturbations.tire_wear);
    expect(
      file.metric_perturbations.top_speed.every((i) => NOISE_FLOOR_PERTURBATIONS[i]?.back_m === 0),
    ).toBe(true);
    // The best-lap metrics still see every perturbation.
    expect(file.metric_perturbations.lap_time).toHaveLength(NOISE_FLOOR_PERTURBATIONS.length);
    expect(noiseFloorReport(file)).toMatch(/reached on lap 1.*only the sideways perturbations/s);
    expect(noiseFloorReport(measure(offsetDouble('flying')))).toMatch(
      /reached on a flying lap in every run, so it uses every perturbation/,
    );
  });

  it('reads each reporting step from what the simulator emits, and proposes one for full precision', () => {
    const t = (lap: number, kph: number, wear: number): Telemetry =>
      ({
        best_lap_s: lap,
        top_speed_kph: kph,
        laps: [{ lap: 2, time_s: lap, sectors_s: [lap / 3], top_speed_kph: kph }],
        corners: [{ time_s: 1.5, min_speed_kph: 80.25, exit_speed_kph: 90.5 }],
        tire_wear: { fl: wear, fr: wear, rl: wear, rr: wear },
        trace: { ds_m: 2.5 },
      }) as unknown as Telemetry;
    const rounded = reportingSteps('x', [t(61.234, 210.55, 0.1234), t(61.2, 210.5, 0.12)]);
    expect(rounded.step).toMatchObject({
      lap_time: 0.001,
      top_speed: 0.01,
      tire_wear: 0.0001,
      corner_min_speed: 0.01,
      braking_distance: 2.5,
    });
    expect(rounded.source.lap_time).toBe('emitted');
    const coarse = reportingSteps('x', [t(61.2, 210.5, 0.1), t(61.1, 210, 0.2)]);
    expect(coarse.step).toMatchObject({ lap_time: 0.1, top_speed: 0.1, tire_wear: 0.1 });
    const full = reportingSteps('x', [t(61.234567891, 210.123456789, 0.123456789)]);
    expect(full.step).toMatchObject({ lap_time: 0.001, top_speed: 0.01, tire_wear: 0.0001 });
    expect(full.source).toMatchObject({
      lap_time: 'proposed',
      top_speed: 'proposed',
      tire_wear: 'proposed',
    });
  });

  it('gives the same file every time', () => {
    expect(measure(offsetDouble())).toEqual(measure(offsetDouble()));
  });

  it('refuses a simulator that ignores start_offset, and one that rejects it', () => {
    const ignoring: SimEngine = {
      ...createStubSim(),
      runTimeTrial: (req) => createStubSim().runTimeTrial({ ...req, start_offset: undefined }),
    };
    expect(() => measure(ignoring)).toThrow(/ignored start_offset/);
    const rejecting: SimEngine = {
      ...createStubSim(),
      runTimeTrial: (req) => {
        if (req.start_offset) throw new SimError('invalid_request', 'unknown field `start_offset`');
        return createStubSim().runTimeTrial(req);
      },
    };
    expect(() => measure(rejecting)).toThrow(NoiseFloorError);
    expect(() => measure(rejecting)).toThrow(/needs the simulator's start_offset/);
  });

  it('a measured file loads as ok only for the simulator and ruleset it was measured on', () => {
    const file = measure(offsetDouble());
    const dir = join(repoRoot, '.tmp', 'server-tests');
    const path = join(dir, `floors-${process.pid}.json`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, JSON.stringify(file));
    try {
      expect(loadNoiseFloors(path, { simVersion: 'double-1', ruleset, rulesetHash }).status).toBe(
        'ok',
      );
      expect(loadNoiseFloors(path, { simVersion: 'double-2', ruleset, rulesetHash }).status).toBe(
        'mismatch',
      );
      expect(
        loadNoiseFloors(path, { simVersion: 'double-1', ruleset, rulesetHash: 'f'.repeat(64) })
          .status,
      ).toBe('mismatch');
    } finally {
      rmSync(path, { force: true });
    }
  });
});

describe('the committed floors file', () => {
  const path = defaultNoiseFloorPath();
  const file = JSON.parse(readFileSync(path, 'utf8')) as NoiseFloorFile;
  const wasm = loadWasmSim();
  const running = { simVersion: wasm.version(), ruleset, rulesetHash };

  function simSupportsStartOffset(): boolean {
    const lt = catalog(wasm).publicTracks()[0];
    if (!lt) return false;
    try {
      wasm.runTimeTrial({
        design: referenceDesign,
        ruleset,
        track: lt.track,
        laps: 1,
        seed: 1,
        record_replay: false,
        start_offset: { back_m: 1 },
      });
      return true;
    } catch (err) {
      if (err instanceof SimError && /start_offset/.test(err.message)) return false;
      throw err;
    }
  }

  it('is either measured for the pinned simulator and ruleset, or a placeholder the server refuses', () => {
    const loaded = loadNoiseFloors(path, running);
    if (file.placeholder) {
      expect(loaded.status).toBe('placeholder');
      expect(loaded.message).toContain(NOISE_FLOOR_COMMAND);
    } else {
      expect(loaded.status, `${loaded.message ?? ''}`).toBe('ok');
    }
  });

  it('is not left a placeholder once the simulator can measure it', () => {
    if (!file.placeholder) return expect(file.placeholder).toBe(false);
    expect(
      simSupportsStartOffset(),
      `The simulator now supports start_offset, but ${path} still holds placeholder floors. Measure them: ${NOISE_FLOOR_COMMAND}`,
    ).toBe(false);
  });
});
