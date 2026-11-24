/**
 * Gate 1 (BUILD.md, Phase 1) on the canonical WASM build, loaded through
 * `@paddock/shared/wasm-sim`'s loadWasmSim():
 *
 * - Item 4: the same scripted request run twice gives a byte-identical response and replay
 *   hash, in this process and in a fresh Node process; a different seed, input, or design
 *   changes the hash; `record_replay: false` keeps it.
 * - Supporting: responses and replays match their schemas, validate_design results match
 *   validation-result.schema.json, a braking and a top-speed run on WASM agree with closed-form
 *   values computed here from the ruleset, and a random-design sweep stays finite on WASM.
 *   The closed-form runs use QA's long-straight track (support.ts), so the car stays on the
 *   track surface; they check that it did.
 *
 * The analytic numbers are computed in this file from rules/formula-a-v1.json and the design
 * (SPEC.md, crates/sim-core/PHYSICS.md), not from the simulator.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { SimError, type ScriptedResponse, type SimEngine } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import {
  REFERENCE_DESIGN_PATH,
  RULESET_PATH,
  Rng,
  STRAIGHT_LENGTH_M,
  STRAIGHT_TRACK_PATH,
  assertSchema,
  randomDesign,
  randomInputs,
  readJson,
  repoRoot,
  scriptedRequest,
  type JsonObject,
  type ScriptedInputRow,
} from './support.js';

let sim: SimEngine;
beforeAll(() => {
  sim = loadWasmSim();
});

const ruleset = readJson<RulesetJson>(RULESET_PATH);
const referenceDesign = readJson<JsonObject>(REFERENCE_DESIGN_PATH);

const drivingScript: ScriptedInputRow[] = [
  { t_s: 0, throttle: 1, brake: 0, steer: 0 },
  { t_s: 6, throttle: 0.7, brake: 0, steer: 0.3 },
  { t_s: 10, throttle: 0, brake: 1, steer: -0.2 },
  { t_s: 12, throttle: 1, brake: 0, steer: 0 },
  { t_s: 20, throttle: 1, brake: 0, steer: 1 },
  { t_s: 25, throttle: 0, brake: 0.5, steer: -0.5 },
  { t_s: 30, throttle: 0.4, brake: 0, steer: 0.1 },
];

function baseRequest() {
  return scriptedRequest({
    design: structuredClone(referenceDesign),
    seed: 42,
    duration_s: 40,
    inputs: structuredClone(drivingScript),
  });
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

describe('gate 1 item 4: same seed twice on WASM gives a byte-identical replay hash', () => {
  it('is byte-identical within one process', () => {
    const a = sim.runScripted(baseRequest());
    const b = sim.runScripted(baseRequest());
    expect(a.replay_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(b.replay_hash).toBe(a.replay_hash);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(a.replay?.hash).toBe(a.replay_hash);
  });

  it('is byte-identical in a fresh Node process', () => {
    const requests = [baseRequest(), { ...baseRequest(), seed: 7 }];
    const local = requests.map((r) => {
      const response = sim.runScripted(r);
      return {
        version: sim.version(),
        replay_hash: response.replay_hash,
        response_sha256: sha(JSON.stringify(response)),
      };
    });
    const runChild = () => {
      const child = spawnSync(process.execPath, [join(import.meta.dirname, 'hash-child.mjs')], {
        input: JSON.stringify(requests),
        cwd: join(repoRoot, 'tests'),
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      expect(child.status, child.stderr).toBe(0);
      return JSON.parse(child.stdout) as typeof local;
    };
    const first = runChild();
    const second = runChild();
    expect(first).toEqual(local);
    expect(second).toEqual(local);
  });

  it('changes when the seed, an input, the design, or the duration changes', () => {
    const base = sim.runScripted(baseRequest()).replay_hash;
    const variants: [string, ReturnType<typeof baseRequest>][] = [];
    variants.push(['seed', { ...baseRequest(), seed: 43 }]);
    const nudged = baseRequest();
    (nudged.inputs[1] as ScriptedInputRow).throttle = 0.7000001;
    variants.push(['input', nudged]);
    const wing = baseRequest();
    (wing.design.aero as { front_wing_pct: number }).front_wing_pct = 50.5;
    variants.push(['design', wing]);
    variants.push(['duration', { ...baseRequest(), duration_s: 39.99 }]);
    variants.push(['initial speed', { ...baseRequest(), initial_speed_ms: 0.01 }]);
    const hashes = new Set([base]);
    for (const [label, request] of variants) {
      const hash = sim.runScripted(request).replay_hash;
      expect(hash, label).not.toBe(base);
      hashes.add(hash);
    }
    expect(hashes.size).toBe(variants.length + 1);
  });

  it('does not depend on record_replay', () => {
    const withReplay = sim.runScripted(baseRequest());
    const without = sim.runScripted({ ...baseRequest(), record_replay: false });
    expect(without.replay_hash).toBe(withReplay.replay_hash);
    expect(without.replay).toBeUndefined();
    expect(without.final_state).toEqual(withReplay.final_state);
    expect(without.max_speed_ms).toBe(withReplay.max_speed_ms);
    expect(without.distance_m).toBe(withReplay.distance_m);
  });

  it('returns a schema-valid replay', () => {
    const response = sim.runScripted(baseRequest());
    const replay = response.replay;
    expect(replay).toBeDefined();
    assertSchema('replay', replay, 'scripted replay');
    expect(replay?.kind).toBe('time_trial');
    expect(replay?.laps).toBe(1);
    expect(replay?.seed).toBe(42);
    expect(replay?.sim_version).toBe(sim.version());
    expect(replay?.ruleset).toBe('formula-a-v1');
    // 20 Hz frames over 40 s, frame 0 at t = 0.
    expect(replay?.frame_count).toBe(801);
    expect(replay?.frames[0]?.length).toBe(801 * 12);
    expect(response.final_state.t_s).toBeCloseTo(40, 9);
  });
});

// ---------------------------------------------------------------------------------------------
// Closed-form checks on WASM, computed here from the ruleset
// ---------------------------------------------------------------------------------------------

interface RulesetJson {
  limits: { [name: string]: [number, number] };
  budget_cap: number;
  min_mass_kg: number;
  components: {
    environment: { gravity_ms2: number; air_density_kgm3: number };
    chassis: {
      base_mass_kg: number;
      mass_per_m_wheelbase_kg: number;
      mass_per_m_track_width_kg: number;
      wheel_radius_m: number;
    };
    engines: { mass_kg: number; idle_rpm: number; redline_rpm: number; torque_curve: number[][] }[];
    gearbox: { mass_per_gear_kg: number };
    drivetrains: { [k: string]: { mass_kg: number; efficiency: number } };
    tire_widths: { [k: string]: { mass_kg: number; cd_a: number } };
    brakes: { mass_kg: number; max_force_n: number }[];
    aero: {
      body_cd_a: number;
      body_cd_a_per_m_track_width: number;
      front_wing_cd_a_max: number;
      rear_wing_cd_a_max: number;
    };
  };
}

interface DesignLike {
  chassis: { wheelbase_m: number; track_width_m: number };
  powertrain: {
    engine_tier: number;
    drivetrain: string;
    gear_ratios: number[];
    final_drive: number;
  };
  aero: { front_wing_pct: number; rear_wing_pct: number };
  tires: { width: string };
  brakes: { size_tier: number };
}

function component<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`missing ${what}`);
  return value;
}

function massKg(d: DesignLike): number {
  const c = ruleset.components;
  return (
    c.chassis.base_mass_kg +
    d.chassis.wheelbase_m * c.chassis.mass_per_m_wheelbase_kg +
    d.chassis.track_width_m * c.chassis.mass_per_m_track_width_kg +
    component(c.engines[d.powertrain.engine_tier - 1], 'engine').mass_kg +
    component(c.drivetrains[d.powertrain.drivetrain], 'drivetrain').mass_kg +
    component(c.tire_widths[d.tires.width], 'width').mass_kg +
    component(c.brakes[d.brakes.size_tier - 1], 'brake').mass_kg +
    d.powertrain.gear_ratios.length * c.gearbox.mass_per_gear_kg
  );
}

function dragCoefficient(d: DesignLike): number {
  const c = ruleset.components;
  const trackMin = component(ruleset.limits.track_width_m, 'limit')[0];
  const cda =
    c.aero.body_cd_a +
    Math.max(0, d.chassis.track_width_m - trackMin) * c.aero.body_cd_a_per_m_track_width +
    component(c.tire_widths[d.tires.width], 'width').cd_a +
    (d.aero.front_wing_pct / 100) * c.aero.front_wing_cd_a_max +
    (d.aero.rear_wing_pct / 100) * c.aero.rear_wing_cd_a_max;
  return 0.5 * c.environment.air_density_kgm3 * cda;
}

function gearedTopSpeed(d: DesignLike): number {
  const c = ruleset.components;
  const engine = component(c.engines[d.powertrain.engine_tier - 1], 'engine');
  const eta = component(c.drivetrains[d.powertrain.drivetrain], 'drivetrain').efficiency;
  const rw = c.chassis.wheel_radius_m;
  const k = dragCoefficient(d);
  const torque = (rpm: number): number => {
    const pts = engine.torque_curve as [number, number][];
    const first = component(pts[0], 'curve');
    const last = component(pts[pts.length - 1], 'curve');
    if (rpm <= first[0]) return first[1];
    if (rpm >= last[0]) return last[1];
    for (let i = 1; i < pts.length; i++) {
      const [r0, t0] = component(pts[i - 1], 'curve');
      const [r1, t1] = component(pts[i], 'curve');
      if (rpm <= r1) return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
    }
    return last[1];
  };
  const force = (v: number) =>
    Math.max(
      ...d.powertrain.gear_ratios.map((g) => {
        const ratio = g * d.powertrain.final_drive;
        const rpm = ((v / rw) * ratio * 60) / (2 * Math.PI);
        if (rpm > engine.redline_rpm) return 0;
        return (torque(Math.max(rpm, engine.idle_rpm)) * ratio * eta) / rw;
      }),
    );
  let v = 0.001;
  while (force(v) > k * v * v) v += 0.001;
  return v;
}

const straightTrack = readJson<JsonObject>(STRAIGHT_TRACK_PATH);

/** The run stayed on the straight: no off_track event, no off-track flag, |y| well inside. */
function expectStayedOnStraight(response: ScriptedResponse): void {
  const replay = component(response.replay, 'replay');
  expect(replay.events.filter((e) => e.type === 'off_track')).toEqual([]);
  const frames = component(replay.frames[0], 'frames');
  for (let i = 0; i < replay.frame_count; i++) {
    expect(Math.abs(component(frames[i * 12 + 1], 'y_cm')) / 100).toBeLessThan(1);
    expect(component(frames[i * 12 + 11], 'flags') & 4).toBe(0);
  }
  expect(response.final_state.x).toBeLessThan(STRAIGHT_LENGTH_M);
}

describe('gate 1 supporting: the long-straight track', () => {
  it('starts on a straight heading along +x and is accepted by the simulator', () => {
    const points = straightTrack.control_points as [number, number][];
    const first = component(points[0], 'p0');
    const next = component(points[1], 'p1');
    const prev = component(points[points.length - 1], 'p-1');
    expect(first).toEqual([0, 0]);
    expect(next[1]).toBe(0);
    expect(prev[1]).toBe(0);
    expect(prev[0]).toBeLessThan(0);
    expect(next[0]).toBeGreaterThan(0);
    assertSchema('track', straightTrack, 'long-straight track');
    const geometry = sim.trackGeometry(straightTrack as never);
    assertSchema('track-geometry', geometry, 'long-straight geometry');
    expect(geometry.start.heading_rad).toBe(0);
    expect(geometry.length_m).toBeLessThanOrEqual(20_000);
  });
});

describe('gate 1 supporting: WASM agrees with closed-form physics', () => {
  it('stops from 200 km/h within 5% of the no-lock closed form', () => {
    // Brake force low enough, and weight far enough back, that no wheel locks.
    const design = structuredClone(referenceDesign) as unknown as DesignLike & JsonObject;
    const d = design as unknown as {
      chassis: Record<string, number>;
      powertrain: Record<string, unknown>;
      aero: Record<string, number>;
      tires: Record<string, string>;
      brakes: Record<string, number>;
    };
    d.chassis.weight_dist_front_pct = 40;
    d.aero.front_wing_pct = 0;
    d.aero.rear_wing_pct = 0;
    d.tires.compound = 'soft';
    d.tires.width = 'wide';
    d.brakes.size_tier = 1;
    d.brakes.bias_front_pct = 50;
    d.powertrain.engine_tier = 2;
    expect(sim.validateDesign(design, ruleset as never).valid).toBe(true);

    const v0 = 200 / 3.6;
    const m = massKg(design);
    const k = dragCoefficient(design);
    const brakeMax = component(ruleset.components.brakes[0], 'brake').max_force_n;
    const closed = (m / (2 * k)) * Math.log(1 + (k * v0 * v0) / brakeMax);

    const response = sim.runScripted(
      scriptedRequest({
        design,
        track: straightTrack,
        seed: 1,
        duration_s: 15,
        initial_speed_ms: v0,
        inputs: [{ t_s: 0, throttle: 0, brake: 1, steer: 0 }],
      }),
    );
    expectStayedOnStraight(response);
    const err = (response.distance_m - closed) / closed;
    console.log(
      `WASM braking: sim ${response.distance_m.toFixed(2)} m, closed form ${closed.toFixed(2)} m, ` +
        `err ${(err * 100).toFixed(3)}%`,
    );
    expect(Math.abs(err)).toBeLessThanOrEqual(0.05);
    expect(response.final_state.speed_ms).toBeLessThan(0.01);
    // Precondition of the closed form: no lockup flag in any frame.
    const frames = component(response.replay?.frames[0], 'frames');
    const lockFrames = frames.filter((_, i) => i % 12 === 11).filter((f) => (f & 1) !== 0);
    expect(lockFrames.length).toBe(0);
  });

  it('reaches the geared drag-limited top speed within 2%', () => {
    const design = referenceDesign as unknown as DesignLike;
    const analytic = gearedTopSpeed(design);
    const response = sim.runScripted(
      scriptedRequest({
        design: referenceDesign,
        track: straightTrack,
        seed: 1,
        duration_s: 120,
        inputs: [{ t_s: 0, throttle: 1, brake: 0, steer: 0 }],
      }),
    );
    expectStayedOnStraight(response);
    const err = (response.final_state.speed_ms - analytic) / analytic;
    console.log(
      `WASM top speed (reference design): sim ${(response.final_state.speed_ms * 3.6).toFixed(2)} ` +
        `km/h, analytic ${(analytic * 3.6).toFixed(2)} km/h, err ${(err * 100).toFixed(3)}%`,
    );
    expect(Math.abs(err)).toBeLessThanOrEqual(0.02);
    expect(response.max_speed_ms).toBeLessThanOrEqual(analytic * 1.001);
  });
});

describe('gate 1 supporting: validate_design on WASM', () => {
  it('returns schema-valid results that name the field for invalid designs', () => {
    const cases: [string, unknown, string | null][] = [
      ['reference', referenceDesign, null],
      ['null', null, ''],
      ['array', [1, 2], ''],
      ['empty', {}, '/chassis'],
    ];
    const mutate = (label: string, path: string[], value: unknown, field: string) => {
      const d = structuredClone(referenceDesign) as Record<string, unknown>;
      let node = d;
      for (const key of path.slice(0, -1)) node = node[key] as Record<string, unknown>;
      const last = component(path[path.length - 1], 'path');
      if (value === undefined) delete node[last];
      else node[last] = value;
      cases.push([label, d, field]);
    };
    mutate('wheelbase high', ['chassis', 'wheelbase_m'], 9, '/chassis/wheelbase_m');
    mutate('wheelbase string', ['chassis', 'wheelbase_m'], 'long', '/chassis/wheelbase_m');
    mutate('no aero', ['aero'], undefined, '/aero');
    mutate('tier 6', ['powertrain', 'engine_tier'], 6, '/powertrain/engine_tier');
    mutate('gear order', ['powertrain', 'gear_ratios'], [2, 3], '/powertrain/gear_ratios/1');
    mutate('bad enum', ['tires', 'width'], 'slick', '/tires/width');
    mutate('extra key', ['nitro'], true, '/nitro');
    mutate('bias low', ['brakes', 'bias_front_pct'], 10, '/brakes/bias_front_pct');
    const rich = structuredClone(referenceDesign) as {
      powertrain: Record<string, unknown>;
      tires: Record<string, unknown>;
    };
    rich.powertrain.engine_tier = 5;
    rich.powertrain.drivetrain = 'AWD';
    rich.tires.compound = 'soft';
    rich.tires.width = 'wide';
    cases.push(['over budget', rich, '']);

    for (const [label, design, field] of cases) {
      const result = sim.validateDesign(design, ruleset as never);
      assertSchema('validation-result', result, label);
      if (field === null) {
        expect(result.valid, label).toBe(true);
        expect(result.errors).toEqual([]);
      } else {
        expect(result.valid, label).toBe(false);
        expect(
          result.errors.some((e) => e.field === field),
          `${label}: ${JSON.stringify(result.errors)}`,
        ).toBe(true);
      }
    }
  });
});

describe('gate 1 item 5 on WASM: random valid designs stay finite', () => {
  it('300 random valid designs with random inputs give finite, bounded, schema-valid output', () => {
    const rng = new Rng(0x9a7e1);
    let checked = 0;
    let rejected = 0;
    while (checked < 300) {
      const design = randomDesign(rng, ruleset);
      const validation = sim.validateDesign(design, ruleset as never);
      assertSchema('validation-result', validation, 'random design validation');
      if (!validation.valid) {
        rejected++;
        continue;
      }
      const v0 = rng.unit() < 0.5 ? 0 : rng.range(0, 90);
      const duration = 20;
      const response: ScriptedResponse = sim.runScripted(
        scriptedRequest({
          design,
          seed: rng.int(0, 4294967295),
          duration_s: duration,
          initial_speed_ms: v0,
          inputs: randomInputs(rng, duration),
        }),
      );
      const fs = response.final_state;
      for (const v of [
        fs.t_s,
        fs.x,
        fs.y,
        fs.heading_rad,
        fs.speed_ms,
        fs.yaw_rate_rads,
        response.max_speed_ms,
        response.distance_m,
      ]) {
        expect(Number.isFinite(v)).toBe(true);
      }
      expect(response.max_speed_ms).toBeLessThan(Math.max(v0, 90) * 1.05 + 1);
      expect(response.distance_m).toBeLessThanOrEqual(response.max_speed_ms * duration + 1e-6);
      const frames = component(response.replay?.frames[0], 'frames');
      expect(frames.every((f) => Number.isInteger(f))).toBe(true);
      if (checked < 25) assertSchema('replay', response.replay, `random replay ${checked}`);
      checked++;
    }
    console.log(`WASM random sweep: ${checked} valid designs run, ${rejected} invalid skipped`);
  });
});

describe('gate 1 supporting: request limits from the review fixes (SIM_API.md)', () => {
  function codeOf(run: () => unknown): string {
    try {
      run();
    } catch (err) {
      if (err instanceof SimError) return err.code;
      throw err;
    }
    return 'ok';
  }
  const straight = (extra: Record<string, unknown>) =>
    scriptedRequest({
      design: referenceDesign,
      track: straightTrack,
      seed: 1,
      duration_s: 1,
      inputs: [{ t_s: 0, throttle: 0, brake: 0, steer: 0 }],
      record_replay: false,
      ...extra,
    });

  it('accepts an initial speed of 150 m/s and rejects anything above it', () => {
    expect(codeOf(() => sim.runScripted(straight({ initial_speed_ms: 150 })))).toBe('ok');
    expect(codeOf(() => sim.runScripted(straight({ initial_speed_ms: 150.001 })))).toBe(
      'invalid_request',
    );
    expect(codeOf(() => sim.runScripted(straight({ initial_speed_ms: 1e6 })))).toBe(
      'invalid_request',
    );
  });

  it('rejects tracks over the size limits with invalid_track', () => {
    const points = straightTrack.control_points as [number, number][];
    // The 19.5 km gate track scaled up by 5%: a lap over 20 km.
    const long = { ...straightTrack, control_points: points.map(([x, y]) => [x * 1.05, y * 1.05]) };
    expect(codeOf(() => sim.trackGeometry(long as never))).toBe('invalid_track');
    // A coordinate beyond 20,000 m.
    const far = {
      ...straightTrack,
      control_points: [
        [0, 0],
        [100, 0],
        [20_001, 50],
        [100, 100],
      ],
    };
    expect(codeOf(() => sim.trackGeometry(far as never))).toBe('invalid_track');
    // More than 500 control points (a circle of radius 1000 m).
    const many = {
      ...straightTrack,
      control_points: Array.from({ length: 501 }, (_, i) => {
        const a = (2 * Math.PI * i) / 501;
        return [1000 * Math.cos(a), 1000 * Math.sin(a)];
      }),
    };
    expect(codeOf(() => sim.trackGeometry(many as never))).toBe('invalid_track');
    // The same circle with 500 points is fine.
    const ok = { ...many, control_points: many.control_points.slice(0, 500) };
    expect(codeOf(() => sim.trackGeometry(ok as never))).toBe('ok');
  });
});
