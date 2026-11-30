/**
 * createStubSim(): a deterministic fake SimEngine with toy kinematics. It
 * follows every rule in schemas/SIM_API.md (validation, envelopes, determinism,
 * hashes, event and timing semantics) so the server and web teams can build
 * before the real simulator lands. Node only (uses node:crypto for SHA-256).
 *
 * Results carry sim_version "0.0.0-stub" so they cannot be mistaken for real ones.
 */
import type {
  Design,
  Ruleset,
  Track,
  TrackGeometry,
  ValidationResult,
} from '../generated/types.js';
import {
  SimError,
  type InstinctDriver,
  type RaceRequest,
  type RadioCall,
  type RaceResponse,
  type RaceStatusResponse,
  type ScriptedRequest,
  type ScriptedResponse,
  type SimEngine,
  type TheoreticalLapRequest,
  type TheoreticalLapResponse,
  type TimeTrialRequest,
  type TimeTrialResponse,
} from '../sim-api.js';
import { formatIssues, validateAs } from '../validate.js';
import { buildCarModel, validateDesignStub } from './design.js';
import { generateTrackStub, selfIntersects } from './generator.js';
import { buildGeometry, geometryToJson, type Geometry } from './geometry.js';
import {
  profileLapTime,
  radioSchedule,
  simulate,
  stubNetworkPace,
  speedProfile,
  type RunCar,
} from './run.js';
import { isRecord, round } from './util.js';

export const STUB_SIM_VERSION = '0.0.0-stub';

export { selfIntersects, startLineClear, START_LINE_CLEARANCE_M } from './generator.js';
export { mulberry32 } from './util.js';

function requireRecord(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new SimError('invalid_request', `${what} must be a JSON object.`);
  return value;
}

/**
 * SIM_API.md: an argument that does not parse into its type is invalid_request
 * (the message names the argument and the field path). A document that parses
 * but is wrong in meaning is invalid_ruleset or invalid_track.
 */
function checkRuleset(value: unknown, arg = 'ruleset'): Ruleset {
  if (value === undefined) throw new SimError('invalid_request', `${arg} is required.`);
  const r = validateAs('ruleset', value);
  if (!r.ok) {
    throw new SimError('invalid_request', `${arg} is not a Ruleset:\n${formatIssues(r.errors)}`);
  }
  const problems = rulesetProblems(r.value);
  if (problems.length) {
    throw new SimError('invalid_ruleset', `Invalid ruleset ${r.value.id}: ${problems.join(' ')}`);
  }
  return r.value;
}

function rulesetProblems(ruleset: Ruleset): string[] {
  const problems: string[] = [];
  for (const [key, [lo, hi]] of Object.entries(ruleset.limits)) {
    if (!(lo <= hi)) problems.push(`limits.${key} has min ${lo} above max ${hi}.`);
  }
  const c = ruleset.components;
  c.engines.forEach((e, i) => {
    if (e.tier !== i + 1)
      problems.push(`components.engines[${i}] is tier ${e.tier}, expected ${i + 1}.`);
    if (!(e.idle_rpm < e.redline_rpm)) {
      problems.push(`components.engines[${i}] idle_rpm must be below redline_rpm.`);
    }
    e.torque_curve.forEach((point, j) => {
      const prev = e.torque_curve[j - 1];
      if (prev && !((point[0] ?? 0) > (prev[0] ?? 0))) {
        problems.push(`components.engines[${i}].torque_curve rpm must ascend at point ${j}.`);
      }
    });
  });
  c.brakes.forEach((b, i) => {
    if (b.tier !== i + 1)
      problems.push(`components.brakes[${i}] is tier ${b.tier}, expected ${i + 1}.`);
  });
  if (c.gearbox.shift_time_s > 1) {
    problems.push(`components.gearbox.shift_time_s ${c.gearbox.shift_time_s} s is over 1 s.`);
  }
  if (c.gearbox.mass_per_gear_kg > 50) {
    problems.push(
      `components.gearbox.mass_per_gear_kg ${c.gearbox.mass_per_gear_kg} is over 50 kg.`,
    );
  }
  for (const [name, w] of Object.entries(c.tire_widths)) {
    if (w.nominal_load_n < 200 || w.nominal_load_n > 10000) {
      problems.push(`components.tire_widths.${name}.nominal_load_n must be 200 to 10000 N.`);
    }
    if (w.load_sensitivity > 0.2) {
      problems.push(`components.tire_widths.${name}.load_sensitivity must be at most 0.2 per kN.`);
    }
  }
  return problems;
}

function checkTrack(
  value: unknown,
  arg = 'track',
): { track: Track; geo: Geometry; geometry: TrackGeometry } {
  if (value === undefined) throw new SimError('invalid_request', `${arg} is required.`);
  const r = validateAs('track', value);
  if (!r.ok) {
    throw new SimError('invalid_request', `${arg} is not a Track:\n${formatIssues(r.errors)}`);
  }
  let geo: Geometry;
  try {
    geo = buildGeometry(r.value);
  } catch (err) {
    throw new SimError('invalid_track', `Invalid track ${r.value.id}: ${(err as Error).message}`);
  }
  if (selfIntersects(geo.x, geo.y)) {
    throw new SimError(
      'invalid_track',
      `Invalid track ${r.value.id}: the centerline crosses itself.`,
    );
  }
  return { track: r.value, geo, geometry: geometryToJson(r.value, geo) };
}

function checkDesign(value: unknown, ruleset: Ruleset, label: string): Design {
  if (value === undefined) throw new SimError('invalid_request', `${label} is required.`);
  const result = validateDesignStub(value, ruleset);
  const first = result.errors[0];
  if (first) {
    const where = first.field ? ` (${first.field})` : '';
    throw new SimError('invalid_design', `${label}${where}: ${first.message}`);
  }
  return value as Design;
}

function checkInt(value: unknown, name: string, lo: number, hi: number, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < lo || value > hi) {
    throw new SimError(
      'invalid_request',
      `${name} must be an integer from ${lo} to ${hi}, got ${JSON.stringify(value)}.`,
    );
  }
  return value;
}

function checkBool(value: unknown, name: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') {
    throw new SimError(
      'invalid_request',
      `${name} must be a boolean, got ${JSON.stringify(value)}.`,
    );
  }
  return value;
}

/**
 * start_offset (SIM_API.md, "Start offset"): absent or both zero is no offset
 * at all, so the request and its hash are exactly as before the field existed.
 * Out-of-range values are invalid_request.
 */
function checkStartOffset(value: unknown): { back_m: number; lateral_m: number } | undefined {
  if (value === undefined) return undefined;
  const r = requireRecord(value, 'start_offset');
  for (const k of Object.keys(r)) {
    if (k !== 'back_m' && k !== 'lateral_m') {
      throw new SimError('invalid_request', `start_offset has an unknown field "${k}".`);
    }
  }
  const num = (v: unknown, name: string, lo: number, hi: number): number => {
    if (v === undefined) return 0;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
      throw new SimError(
        'invalid_request',
        `start_offset.${name} must be a number from ${lo} to ${hi}, got ${JSON.stringify(v)}.`,
      );
    }
    return v;
  };
  const back = num(r.back_m, 'back_m', 0, 5);
  const lateral = num(r.lateral_m, 'lateral_m', -1, 1);
  return back === 0 && lateral === 0 ? undefined : { back_m: back, lateral_m: lateral };
}

function checkString(value: unknown, name: string, fallback?: string): string {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || value.length === 0) {
    throw new SimError('invalid_request', `${name} must be a non-empty string.`);
  }
  return value;
}

/** Converts unexpected exceptions into SimError('internal'), like the WASM envelope would. */
function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof SimError) throw err;
    throw new SimError('internal', err instanceof Error ? err.message : String(err));
  }
}

const U32_MAX = 4294967295;

const COMMANDS = ['push', 'balanced', 'save_tires', 'defend'] as const;

/** SIM_API.md "The instinct driver": `{ kind: "instinct", radio }`, radio t_s >= 0 and strictly increasing. */
function checkDriver(value: unknown, label: string): InstinctDriver | undefined {
  if (value === undefined) return undefined;
  const d = requireRecord(value, label);
  if (d.kind !== 'instinct')
    throw new SimError('invalid_request', `${label}.kind must be "instinct".`);
  if (!Array.isArray(d.radio))
    throw new SimError('invalid_request', `${label}.radio must be an array.`);
  let last = -Infinity;
  const radio: RadioCall[] = d.radio.map((raw: unknown, i) => {
    const r = requireRecord(raw, `${label}.radio[${i}]`);
    const t = r.t_s;
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t <= last)
      throw new SimError(
        'invalid_request',
        `${label}.radio[${i}].t_s must be a number >= 0, strictly after the call before it.`,
      );
    last = t;
    if (!(COMMANDS as readonly unknown[]).includes(r.command))
      throw new SimError(
        'invalid_request',
        `${label}.radio[${i}].command must be one of ${COMMANDS.join(', ')}.`,
      );
    return { t_s: t, command: r.command as RadioCall['command'] };
  });
  const extra = Object.keys(d).filter((k) => k !== 'kind' && k !== 'radio' && k !== 'network');
  if (extra.length)
    throw new SimError(
      'invalid_request',
      `${label}.${extra[0]} is not a field of the instinct driver.`,
    );
  if (d.network !== undefined) {
    const n = d.network;
    if (typeof n !== 'string' || !/^gt3-instinct-[12]\r?\n/.test(n))
      throw new SimError(
        'invalid_request',
        `${label}.network must be a weights file whose first line is gt3-instinct-2 (or gt3-instinct-1).`,
      );
    return { kind: 'instinct', radio: radioSchedule(radio), network: n };
  }
  return { kind: 'instinct', radio: radioSchedule(radio) };
}

function checkStop(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    throw new SimError('invalid_request', 'stop_at_s must be a number above 0.');
  return value;
}

export function createStubSim(): SimEngine {
  return {
    version: () => STUB_SIM_VERSION,

    validateDesign(design: unknown, ruleset: Ruleset): ValidationResult {
      return guard(() => validateDesignStub(design, checkRuleset(ruleset)));
    },

    trackGeometry(track: Track): TrackGeometry {
      return guard(() => checkTrack(track).geometry);
    },

    generateTrack(seed: number): Track {
      return guard(() => generateTrackStub(checkInt(seed, 'seed', 0, U32_MAX)));
    },

    theoreticalLap(req: TheoreticalLapRequest): TheoreticalLapResponse {
      return guard(() => {
        const r = requireRecord(req, 'request');
        const ruleset = checkRuleset(r.ruleset);
        const design = checkDesign(r.design, ruleset, 'design');
        const { geo } = checkTrack(r.track);
        const car = buildCarModel(design, ruleset);
        return { lap_time_s: round(profileLapTime(speedProfile(car, geo, 0), geo.ds), 3) };
      });
    },

    runTimeTrial(req: TimeTrialRequest): TimeTrialResponse {
      return guard(() => {
        const r = requireRecord(req, 'request');
        const ruleset = checkRuleset(r.ruleset);
        const design = checkDesign(r.design, ruleset, 'design');
        const { track, geo, geometry } = checkTrack(r.track);
        const laps = checkInt(r.laps, 'laps', 1, 50);
        const seed = checkInt(r.seed, 'seed', 0, U32_MAX);
        const recordReplay = checkBool(r.record_replay, 'record_replay', true);
        const carId = checkString(r.car_id, 'car_id', 'car');
        const name = checkString(r.name, 'name', design.cosmetic?.name ?? 'Car');
        const offset = checkStartOffset(r.start_offset);
        const driver = checkDriver(r.driver, 'driver');
        const out = simulate({
          kind: 'time_trial',
          simVersion: STUB_SIM_VERSION,
          ruleset,
          track,
          geo,
          geometry,
          laps,
          seed,
          contact: false,
          cars: [
            {
              car_id: carId,
              name,
              design,
              car: buildCarModel(design, ruleset),
              ...(driver ? { radio: driver.radio } : {}),
              ...(driver?.network !== undefined
                ? { networkPace: stubNetworkPace(driver.network) }
                : {}),
            },
          ],
          normalizedRequest: {
            design,
            ruleset,
            track,
            laps,
            seed,
            car_id: carId,
            name,
            ...(offset ? { start_offset: offset } : {}),
            ...(driver ? { driver } : {}),
          },
          ...(offset ? { startOffset: offset } : {}),
        });
        if (!out.telemetry) throw new Error('time trial produced no telemetry');
        return recordReplay && out.replay
          ? { telemetry: out.telemetry, replay: out.replay }
          : { telemetry: out.telemetry };
      });
    },

    runRace: ((req: RaceRequest): RaceResponse | RaceStatusResponse => {
      return guard(() => {
        const r = requireRecord(req, 'request');
        const ruleset = checkRuleset(r.ruleset);
        if (!Array.isArray(r.cars) || r.cars.length < 2 || r.cars.length > 12) {
          throw new SimError('invalid_request', 'cars must be an array of 2 to 12 cars.');
        }
        const seen = new Set<string>();
        let instinctCars = 0;
        const cars: RunCar[] = r.cars.map((value: unknown, i) => {
          const c = requireRecord(value, `cars[${i}]`);
          const carId = checkString(c.car_id, `cars[${i}].car_id`);
          if (seen.has(carId))
            throw new SimError('invalid_request', `car_id "${carId}" is not unique.`);
          seen.add(carId);
          const design = checkDesign(c.design, ruleset, `cars[${i}].design`);
          const car: RunCar = {
            car_id: carId,
            name: checkString(c.name, `cars[${i}].name`),
            design,
            car: buildCarModel(design, ruleset),
          };
          if (c.model !== undefined) car.model = checkString(c.model, `cars[${i}].model`);
          if (c.harness !== undefined) car.harness = checkString(c.harness, `cars[${i}].harness`);
          if (c.penalty_s !== undefined) {
            const v = c.penalty_s;
            if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 600) {
              throw new SimError(
                'invalid_request',
                `cars[${i}].penalty_s must be between 0 and 600 s; got ${JSON.stringify(v)}.`,
              );
            }
            // 0 is the same as absent, so the request (and its hash) is unchanged.
            if (v > 0) car.penalty_s = v;
          }
          const driver = checkDriver(c.driver, `cars[${i}].driver`);
          if (driver) {
            if (instinctCars++ > 0)
              throw new SimError(
                'invalid_request',
                'At most one car of a race may have an instinct driver.',
              );
            car.radio = driver.radio;
            if (driver.network !== undefined) {
              car.network = driver.network;
              car.networkPace = stubNetworkPace(driver.network);
            }
          }
          return car;
        });
        const { track, geo, geometry } = checkTrack(r.track);
        const laps = checkInt(r.laps, 'laps', 1, 50);
        const seed = checkInt(r.seed, 'seed', 0, U32_MAX);
        const contact = checkBool(r.contact, 'contact', true);
        const recordReplay = checkBool(r.record_replay, 'record_replay', true);
        const stopAt = checkStop(r.stop_at_s);
        const out = simulate({
          kind: 'race',
          simVersion: STUB_SIM_VERSION,
          ruleset,
          track,
          geo,
          geometry,
          laps,
          seed,
          contact,
          cars,
          ...(stopAt !== undefined ? { stopAtS: stopAt } : {}),
          normalizedRequest: {
            cars: cars.map(({ car: _car, radio, network, networkPace: _np, ...rest }) =>
              radio
                ? {
                    ...rest,
                    driver: {
                      kind: 'instinct',
                      radio,
                      ...(network !== undefined ? { network } : {}),
                    },
                  }
                : rest,
            ),
            ruleset,
            track,
            laps,
            seed,
            contact,
          },
        });
        if (out.status) return { status: out.status };
        if (!out.result) throw new Error('race produced no result');
        return recordReplay && out.replay
          ? { result: out.result, replay: out.replay }
          : { result: out.result };
      });
    }) as SimEngine['runRace'],

    runScripted(_req: ScriptedRequest): ScriptedResponse {
      throw new SimError(
        'not_implemented',
        'run_scripted is a physics debugging export and the stub simulator has no physics. Use loadWasmSim().',
      );
    },
  };
}
export { STUB_DT, STUB_INSTINCT_LAYER, stepAtOrAfter } from './run.js';
