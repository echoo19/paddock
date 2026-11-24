/**
 * Shared helpers for the gate 1 WASM tests and the golden replay test: repo file loading,
 * scripted request building, an Ajv instance compiled from schemas/ on disk, and a seeded RNG.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { ScriptedRequest } from '@paddock/shared';

export const repoRoot = join(import.meta.dirname, '..', '..', '..');

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export function readJson<T = Json>(relative: string): T {
  return JSON.parse(readFileSync(join(repoRoot, relative), 'utf8')) as T;
}

export const RULESET_PATH = 'rules/formula-a-v1.json';
export const TRACK_PATH = 'schemas/examples/track.example.json';
/**
 * QA's own gate track: the first control point sits on an 8 km straight with its neighbours
 * at (-500, 0) and (500, 0), so the start heading is exactly 0 and a car driven straight from
 * the line stays on the track for the whole straight. The example ring's start is not on a
 * straight (its neighbours are (-80, 30) and (200, 0)), so since sim 0.3.0 a long straight run
 * there leaves the track and meets the off-track surface.
 */
export const STRAIGHT_TRACK_PATH = 'tests/gates/phase1/track-long-straight.json';
/** Distance from the start line to the end of the straight, m. */
export const STRAIGHT_LENGTH_M = 8000;
export const REFERENCE_DESIGN_PATH = 'schemas/examples/design.reference.json';

export interface ScriptedInputRow {
  t_s: number;
  throttle: number;
  brake: number;
  steer: number;
}

/** A scripted request from repo files plus the run parameters. */
export function scriptedRequest(opts: {
  design: unknown;
  seed: number;
  duration_s: number;
  initial_speed_ms?: number;
  inputs: ScriptedInputRow[];
  record_replay?: boolean;
  track?: unknown;
}): ScriptedRequest {
  const req: Record<string, unknown> = {
    design: opts.design,
    ruleset: readJson(RULESET_PATH),
    track: opts.track ?? readJson(TRACK_PATH),
    seed: opts.seed,
    duration_s: opts.duration_s,
    inputs: opts.inputs,
  };
  if (opts.initial_speed_ms !== undefined) req.initial_speed_ms = opts.initial_speed_ms;
  if (opts.record_replay !== undefined) req.record_replay = opts.record_replay;
  return req as unknown as ScriptedRequest;
}

// ---------------------------------------------------------------------------------------------
// Ajv over schemas/*.schema.json (library loaded through @paddock/shared's dependency).
// ---------------------------------------------------------------------------------------------

interface AjvError {
  instancePath: string;
  message?: string;
}
export interface AjvValidateFn {
  (data: unknown): boolean;
  errors?: AjvError[] | null;
}
interface AjvInstance {
  addSchema(schema: object): AjvInstance;
  getSchema(id: string): AjvValidateFn | undefined;
}
type AjvCtor = new (options: object) => AjvInstance;
type FormatsPlugin = (ajv: AjvInstance) => AjvInstance;

const requireFromShared = createRequire(join(repoRoot, 'packages', 'shared', 'package.json'));

let ajvSingleton: AjvInstance | undefined;
function ajv(): AjvInstance {
  if (ajvSingleton) return ajvSingleton;
  const ajvModule = requireFromShared('ajv/dist/2020') as { default: AjvCtor };
  const formats = requireFromShared('ajv-formats') as { default: FormatsPlugin };
  const instance = new ajvModule.default({ allErrors: true, strict: true, strictRequired: false });
  formats.default(instance);
  const kinds = [
    'design',
    'entry',
    'race-result',
    'replay',
    'ruleset',
    'telemetry',
    'track-geometry',
    'track',
    'validation-result',
  ];
  for (const kind of kinds) instance.addSchema(readJson<object>(`schemas/${kind}.schema.json`));
  ajvSingleton = instance;
  return instance;
}

/** Throws with Ajv's messages if `value` does not satisfy `schemas/<kind>.schema.json`. */
export function assertSchema(kind: string, value: unknown, label = kind): void {
  const fn = ajv().getSchema(`https://paddock.dev/schemas/${kind}.schema.json`);
  if (!fn) throw new Error(`no schema ${kind}`);
  if (!fn(value)) {
    const detail = (fn.errors ?? [])
      .slice(0, 8)
      .map((e) => `${e.instancePath} ${e.message ?? ''}`)
      .join('; ');
    throw new Error(`${label} does not match ${kind}.schema.json: ${detail}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Seeded RNG (mulberry32), independent of anything in the simulator.
// ---------------------------------------------------------------------------------------------

export class Rng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  unit(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.unit();
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.unit() * (hi - lo + 1));
  }
  edgy(lo: number, hi: number, pEdge: number): number {
    const u = this.unit();
    if (u < pEdge / 2) return lo;
    if (u < pEdge) return hi;
    return this.range(lo, hi);
  }
  pick<T>(items: readonly T[]): T {
    const item = items[Math.floor(this.unit() * items.length)];
    if (item === undefined) throw new Error('empty pick');
    return item;
  }
}

interface Limits {
  [name: string]: [number, number];
}

/** A random in-range design over the whole formula-a-v1 parameter space, bounds hit often. */
export function randomDesign(rng: Rng, ruleset: { limits: Limits }): JsonObject {
  const lim = (name: string): [number, number] => {
    const pair = ruleset.limits[name];
    if (!pair) throw new Error(`no limit ${name}`);
    return pair;
  };
  const e = (name: string) => {
    const [lo, hi] = lim(name);
    return rng.edgy(lo, hi, 0.3);
  };
  const [gmin, gmax] = lim('gear_count');
  const [rmin, rmax] = lim('gear_ratio');
  let ratios: number[];
  for (;;) {
    const count = rng.int(gmin, gmax);
    ratios = Array.from({ length: count }, () => rng.range(rmin, rmax)).sort((a, b) => b - a);
    if (rng.unit() < 0.25) ratios[0] = rmax;
    if (rng.unit() < 0.25) ratios[ratios.length - 1] = rmin;
    if (ratios.every((r, i) => i === 0 || r < (ratios[i - 1] ?? Infinity))) break;
  }
  return {
    ruleset: 'formula-a-v1',
    chassis: {
      wheelbase_m: e('wheelbase_m'),
      track_width_m: e('track_width_m'),
      weight_dist_front_pct: e('weight_dist_front_pct'),
      roll_stiffness_front_pct: e('roll_stiffness_front_pct'),
    },
    powertrain: {
      engine_tier: rng.int(...lim('engine_tier')),
      drivetrain: rng.pick(['FWD', 'RWD', 'AWD']),
      gear_ratios: ratios,
      final_drive: e('final_drive'),
    },
    aero: { front_wing_pct: e('front_wing_pct'), rear_wing_pct: e('rear_wing_pct') },
    tires: {
      compound: rng.pick(['soft', 'medium', 'hard']),
      width: rng.pick(['narrow', 'standard', 'wide']),
    },
    brakes: { size_tier: rng.int(...lim('brake_tier')), bias_front_pct: e('brake_bias_front_pct') },
  };
}

/** Random scripted inputs covering `duration` seconds, extremes common. */
export function randomInputs(rng: Rng, duration: number): ScriptedInputRow[] {
  const rows: ScriptedInputRow[] = [];
  let t = 0;
  while (t < duration) {
    rows.push({
      t_s: t,
      throttle: rng.edgy(0, 1, 0.5),
      brake: rng.unit() < 0.3 ? rng.edgy(0, 1, 0.5) : 0,
      steer: rng.edgy(-1, 1, 0.4),
    });
    t += rng.range(0.05, 2);
  }
  return rows;
}
