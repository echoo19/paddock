/**
 * Builds the web fixtures from the stub simulator. Used by scripts/fixtures.ts
 * (writes them) and by test/fixtures.test.ts (checks the committed files are
 * exactly what this produces).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Design, Entry, Ruleset, Track } from '../src/generated/types.js';
import type { BuildHistoryItem, BuildLog, LogEntry, RaceCar } from '../src/index.js';
import { inspectionFixtures, INSPECTED, detourDesigns } from './fixture-inspection.js';
import { storyFixtures } from './fixture-story.js';
import { createStubSim, mulberry32 } from '../src/stub-sim/index.js';

export const repoRoot = join(import.meta.dirname, '..', '..', '..');
export const fixturesDir = join(repoRoot, 'packages', 'web', 'fixtures');

// Seed 7: its race has a penalised finisher, which the web UI's timing tower now
// classifies by (it applies `penalty` events), so the fixture shows the case.
const RACE_SEED = 7;
const RACE_LAPS = 3;
const TIME_TRIAL_SEED = 1;
const TIME_TRIAL_LAPS = 3;

function readJson<T>(...path: string[]): T {
  return JSON.parse(readFileSync(join(repoRoot, ...path), 'utf8')) as T;
}

interface FixtureCar {
  id: string;
  model: string;
  harness: string;
  harnessVersion?: string;
  mode: Entry['mode'];
  notes: string;
  design: Design;
}

function design(
  name: string,
  number: number,
  body: NonNullable<Design['cosmetic']>['body_style'],
  colors: [string, string, string],
  d: Omit<Design, 'ruleset' | 'cosmetic'>,
): Design {
  return {
    ruleset: 'formula-a-v1',
    ...d,
    cosmetic: {
      name,
      body_style: body,
      primary_color: colors[0],
      secondary_color: colors[1],
      accent_color: colors[2],
      number,
    },
  };
}

/** Eight visibly different cars, in grid order. */
export function fixtureCars(): FixtureCar[] {
  const reference = readJson<Design>('schemas', 'examples', 'design.reference.json');
  return [
    {
      id: 'baseline-reference',
      model: 'baseline',
      harness: 'paddock',
      mode: 'free_play',
      notes: 'A sensible hand-tuned design.',
      design: reference,
    },
    {
      id: 'ent_volt_arrow',
      model: 'sample-model-a',
      harness: 'claude-code',
      harnessVersion: '2.4.0',
      mode: 'benchmark',
      notes:
        'All in on the top engine tier. Trimmed the wings and ran hard narrow tires to pay for it.',
      design: design('Volt Arrow', 7, 'wedge', ['#facc15', '#1c1917', '#38bdf8'], {
        chassis: {
          wheelbase_m: 2.9,
          track_width_m: 1.6,
          weight_dist_front_pct: 45,
          roll_stiffness_front_pct: 48,
        },
        powertrain: {
          engine_tier: 5,
          drivetrain: 'RWD',
          gear_ratios: [2.9, 2.05, 1.55, 1.22, 1.0, 0.84],
          final_drive: 3.5,
        },
        aero: { front_wing_pct: 20, rear_wing_pct: 25 },
        tires: { compound: 'hard', width: 'narrow' },
        brakes: { size_tier: 2, bias_front_pct: 58 },
      }),
    },
    {
      id: 'ent_grip_monster',
      model: 'sample-model-b',
      harness: 'codex',
      harnessVersion: '0.9.1',
      mode: 'benchmark',
      notes: 'Maximum downforce and AWD traction. Slow on the straights, planted everywhere else.',
      design: design('Grip Monster', 22, 'prototype', ['#22c55e', '#052e16', '#f0abfc'], {
        chassis: {
          wheelbase_m: 2.6,
          track_width_m: 1.95,
          weight_dist_front_pct: 48,
          roll_stiffness_front_pct: 55,
        },
        powertrain: {
          engine_tier: 2,
          drivetrain: 'AWD',
          gear_ratios: [3.4, 2.4, 1.8, 1.4, 1.12],
          final_drive: 4.1,
        },
        aero: { front_wing_pct: 88, rear_wing_pct: 95 },
        tires: { compound: 'soft', width: 'wide' },
        brakes: { size_tier: 3, bias_front_pct: 62 },
      }),
    },
    {
      id: 'ent_featherlight',
      model: 'sample-model-a',
      harness: 'claude-code',
      harnessVersion: '2.4.0',
      mode: 'free_play',
      notes: 'As close to the minimum mass as the rules allow, with soft tires for grip.',
      design: design('Featherlight', 3, 'roadster', ['#fb923c', '#fff7ed', '#7c2d12'], {
        chassis: {
          wheelbase_m: 2.75,
          track_width_m: 1.65,
          weight_dist_front_pct: 55,
          roll_stiffness_front_pct: 45,
        },
        powertrain: {
          engine_tier: 1,
          drivetrain: 'FWD',
          gear_ratios: [3.3, 2.3, 1.7, 1.3],
          final_drive: 4.4,
        },
        aero: { front_wing_pct: 60, rear_wing_pct: 60 },
        tires: { compound: 'soft', width: 'narrow' },
        brakes: { size_tier: 1, bias_front_pct: 66 },
      }),
    },
    {
      id: 'ent_balanced_bruiser',
      model: 'sample-model-c',
      harness: 'custom-harness',
      harnessVersion: '0.3.0',
      mode: 'benchmark',
      notes:
        'Tier 4 engine with moderate wings and the biggest brakes. A middle-of-the-road all-rounder.',
      design: design('Balanced Bruiser', 44, 'open_wheel', ['#ef4444', '#18181b', '#fde047'], {
        chassis: {
          wheelbase_m: 2.8,
          track_width_m: 1.8,
          weight_dist_front_pct: 46,
          roll_stiffness_front_pct: 50,
        },
        powertrain: {
          engine_tier: 4,
          drivetrain: 'RWD',
          gear_ratios: [3.0, 2.1, 1.6, 1.28, 1.04, 0.9],
          final_drive: 3.8,
        },
        aero: { front_wing_pct: 40, rear_wing_pct: 45 },
        tires: { compound: 'medium', width: 'standard' },
        brakes: { size_tier: 3, bias_front_pct: 60 },
      }),
    },
    {
      id: 'ent_low_drag_lancer',
      model: 'sample-model-b',
      harness: 'codex',
      harnessVersion: '0.9.1',
      mode: 'free_play',
      notes: 'Long wheelbase, narrow track, almost no wing. Built for top speed.',
      design: design('Low Drag Lancer', 9, 'wedge', ['#a855f7', '#e9d5ff', '#0f172a'], {
        chassis: {
          wheelbase_m: 3.1,
          track_width_m: 1.5,
          weight_dist_front_pct: 44,
          roll_stiffness_front_pct: 46,
        },
        powertrain: {
          engine_tier: 4,
          drivetrain: 'RWD',
          gear_ratios: [2.8, 1.95, 1.5, 1.2, 0.98, 0.8],
          final_drive: 3.4,
        },
        aero: { front_wing_pct: 0, rear_wing_pct: 10 },
        tires: { compound: 'hard', width: 'narrow' },
        brakes: { size_tier: 2, bias_front_pct: 57 },
      }),
    },
    {
      id: 'ent_awd_tank',
      model: 'sample-model-c',
      harness: 'claude-code',
      harnessVersion: '2.3.1',
      mode: 'benchmark',
      notes: 'Heavy and wide, but AWD and wide tires make it hard to unsettle.',
      design: design('AWD Tank', 61, 'prototype', ['#f8fafc', '#1d4ed8', '#f97316'], {
        chassis: {
          wheelbase_m: 2.75,
          track_width_m: 2.0,
          weight_dist_front_pct: 50,
          roll_stiffness_front_pct: 58,
        },
        powertrain: {
          engine_tier: 3,
          drivetrain: 'AWD',
          gear_ratios: [3.2, 2.25, 1.7, 1.35, 1.1],
          final_drive: 3.9,
        },
        aero: { front_wing_pct: 70, rear_wing_pct: 70 },
        tires: { compound: 'medium', width: 'wide' },
        brakes: { size_tier: 3, bias_front_pct: 63 },
      }),
    },
    {
      id: 'ent_soft_sprinter',
      model: 'sample-model-d',
      harness: 'codex',
      harnessVersion: '1.0.0',
      mode: 'free_play',
      notes: 'Reference chassis with soft tires and more wing. Quick for a few laps.',
      design: design('Soft Sprinter', 15, 'roadster', ['#ec4899', '#500724', '#a3e635'], {
        chassis: {
          wheelbase_m: 2.65,
          track_width_m: 1.7,
          weight_dist_front_pct: 47,
          roll_stiffness_front_pct: 52,
        },
        powertrain: {
          engine_tier: 3,
          drivetrain: 'RWD',
          gear_ratios: [3.2, 2.2, 1.65, 1.3, 1.06, 0.9],
          final_drive: 3.8,
        },
        aero: { front_wing_pct: 65, rear_wing_pct: 70 },
        tires: { compound: 'soft', width: 'standard' },
        brakes: { size_tier: 2, bias_front_pct: 60 },
      }),
    },
  ];
}

function clampTo(range: [number, number], value: number): number {
  return Math.min(range[1], Math.max(range[0], Math.round(value * 100) / 100));
}

/** An earlier design the agent tried: further from the final design the earlier it was. */
function variant(final: Design, ruleset: Ruleset, stepsBack: number, sign: 1 | -1): Design {
  const d = structuredClone(final);
  const lim = ruleset.limits;
  d.aero.front_wing_pct = clampTo(
    lim.front_wing_pct,
    final.aero.front_wing_pct + sign * 7 * stepsBack,
  );
  d.aero.rear_wing_pct = clampTo(
    lim.rear_wing_pct,
    final.aero.rear_wing_pct + sign * 6 * stepsBack,
  );
  d.powertrain.final_drive = clampTo(
    lim.final_drive,
    final.powertrain.final_drive + 0.15 * stepsBack,
  );
  d.brakes.bias_front_pct = clampTo(
    lim.brake_bias_front_pct,
    final.brakes.bias_front_pct + stepsBack,
  );
  return d;
}

/** A log entry written the short way: the expected effect's fields inline. */
interface Claim {
  parent_run_id: string;
  parameters: LogEntry['parameters'];
  metric: LogEntry['expected_effect']['metric'];
  scope: LogEntry['expected_effect']['scope'];
  direction: LogEntry['expected_effect']['direction'];
  magnitude?: number;
  reason: string;
  based_on?: string;
}

function toEntry(c: Claim): LogEntry {
  return {
    parent_run_id: c.parent_run_id,
    parameters: c.parameters,
    reason: c.reason,
    expected_effect: {
      metric: c.metric,
      scope: c.scope,
      direction: c.direction,
      ...(c.magnitude !== undefined ? { magnitude: c.magnitude } : {}),
    },
    based_on: c.based_on ?? `The telemetry of ${c.parent_run_id}.`,
  };
}

function logOf(claims: Claim[], notes?: string): BuildLog {
  return { entries: claims.map(toEntry), ...(notes !== undefined ? { notes } : {}) };
}

/**
 * The claims an agent might make for a step of the fixture history: the rear
 * wing's effect on top speed (once said the wrong way round), the final drive
 * on lap time, and now and then a parameter that did not change. The audit
 * decides what each one is; nothing here sets a verdict.
 */
function stepClaims(
  prev: { id: string; design: Design },
  next: Design,
  k: number,
  trackId: string,
): Claim[] {
  const claims: Claim[] = [];
  const up = next.aero.rear_wing_pct > prev.design.aero.rear_wing_pct;
  if (next.aero.rear_wing_pct !== prev.design.aero.rear_wing_pct) {
    const wrongWay = k === 2;
    claims.push({
      parent_run_id: prev.id,
      parameters: ['aero.rear_wing_pct'],
      metric: 'top_speed',
      scope: { track_id: trackId },
      direction: up === wrongWay ? 'increase' : 'decrease',
      magnitude: 2,
      reason: wrongWay
        ? 'Less rear wing lets the car run out of grip and lift off sooner on the straight.'
        : up
          ? 'More rear wing adds drag, so the car tops out lower.'
          : 'Less rear wing means less drag and a higher top speed.',
    });
  }
  if (next.powertrain.final_drive !== prev.design.powertrain.final_drive) {
    claims.push({
      parent_run_id: prev.id,
      parameters: ['powertrain.final_drive'],
      metric: 'sector_time',
      scope: { track_id: trackId, sector: 1 },
      direction:
        next.powertrain.final_drive < prev.design.powertrain.final_drive ? 'decrease' : 'increase',
      reason: 'A shorter final drive pulls harder out of the first corner.',
    });
  }
  if (k === 3) {
    claims.push({
      parent_run_id: prev.id,
      parameters: ['tires.compound'],
      metric: 'lap_time',
      scope: { track_id: trackId },
      direction: 'decrease',
      reason: 'The softer compound is worth a few tenths.',
    });
  }
  return claims;
}

function buildEntry(car: FixtureCar, index: number, ruleset: Ruleset, track: Track): Entry {
  const audited = INSPECTED.includes(car.id);
  const sim = createStubSim();
  const rng = mulberry32(1000 + index);
  const runs = 3 + Math.floor(rng() * 6); // 3..8 test runs
  const start = Date.UTC(2026, 10, 20, 18, 0, 0) + index * 3 * 3600 * 1000;
  let seq = 0;
  const at = (): string => new Date(start + seq * 95_000).toISOString();
  const history: BuildHistoryItem[] = [];
  const push = (item: Omit<BuildHistoryItem, 'seq' | 'at'>): void => {
    seq++;
    history.push({ seq, at: at(), ...item });
  };
  // Earlier attempts move the wings in whichever direction is slower, so the
  // history converges on the submitted design the way an agent's would.
  const lapFor = (d: Design): number =>
    sim.validateDesign(d, ruleset).valid
      ? sim.theoreticalLap({ design: d, ruleset, track }).lap_time_s
      : -Infinity;
  const sign: 1 | -1 =
    lapFor(variant(car.design, ruleset, 2, 1)) >= lapFor(variant(car.design, ruleset, 2, -1))
      ? 1
      : -1;
  push({ tool: 'begin_session', ok: true });
  push({ tool: 'get_rules', ok: true });
  // Test runs that succeeded, for the claims' parents.
  const tested: { id: string; design: Design }[] = [];
  let mainRuns = 0;
  const runTest = (tried: Design, runId: string, seed: number, log?: BuildLog): void => {
    const { telemetry } = sim.runTimeTrial({
      design: tried,
      ruleset,
      track,
      laps: 3,
      seed,
      record_replay: false,
    });
    push({
      tool: 'run_test',
      ok: true,
      design: tried,
      track_id: track.id,
      laps: 3,
      seed,
      test_run_id: runId,
      result: {
        status: telemetry.status,
        total_time_s: telemetry.total_time_s,
        ...(telemetry.best_lap_s !== undefined ? { best_lap_s: telemetry.best_lap_s } : {}),
        lap_times_s: telemetry.laps.map((l) => l.time_s),
        top_speed_kph: telemetry.top_speed_kph,
      },
      ...(log ? { build_log: log } : {}),
    });
    tested.push({ id: runId, design: tried });
  };
  const slug = car.id.replace(/^ent_|^baseline-/, '');
  if (audited) {
    // A detour first: a featherweight idea, then a step whose counterfactual is under the minimum mass.
    const { light, step } = detourDesigns(car.design, ruleset, sim);
    runTest(light, `run_${slug}_light`, 101);
    runTest(
      step,
      `run_${slug}_light_wide`,
      102,
      logOf([
        {
          parent_run_id: `run_${slug}_light`,
          parameters: ['tires.width'],
          metric: 'lap_time',
          scope: { track_id: track.id },
          direction: 'decrease',
          reason: 'Wider tires grip more everywhere.',
        },
        {
          parent_run_id: `run_${slug}_light`,
          parameters: ['powertrain.engine_tier'],
          metric: 'lap_time',
          scope: { track_id: track.id },
          direction: 'decrease',
          magnitude: 0.5,
          reason: 'The smaller engine saves weight, so the car is quicker over a lap.',
        },
      ]),
    );
  }
  // Some agents first send something that is not structurally a Design.
  if (index % 3 === 1) {
    const raw = { ...structuredClone(car.design), turbo: true } as Record<string, unknown>;
    (raw.powertrain as Record<string, unknown>).engine_tier = 9;
    push({
      tool: 'validate_design',
      ok: true,
      rejected_design: raw,
      valid: sim.validateDesign(raw, ruleset).valid,
    });
  }
  for (let r = 0; r < runs; r++) {
    const tried = variant(car.design, ruleset, runs - 1 - r, sign);
    // The last test differs from the submitted car in colour only, so the submission has a cosmetic step.
    if (audited && r === runs - 1) tried.cosmetic = { ...tried.cosmetic, primary_color: '#64748b' };
    const check = sim.validateDesign(tried, ruleset);
    push({
      tool: 'validate_design',
      ok: true,
      design: tried,
      valid: check.valid,
      cost_total: check.cost.total,
    });
    const runId = `run_${slug}_${r + 1}`;
    if (!check.valid) {
      push({
        tool: 'run_test',
        ok: false,
        error: check.errors[0]?.message ?? 'invalid design',
        design: tried,
        track_id: track.id,
        laps: 3,
        seed: r + 1,
      });
      continue;
    }
    const prev = tested[tested.length - 1];
    mainRuns++;
    // The first main run jumps back from the detour and explains only the engine; later ones explain each step.
    const backFromDetour = (p: { id: string; design: Design }): Claim[] =>
      p.design.powertrain.engine_tier === tried.powertrain.engine_tier
        ? []
        : [
            {
              parent_run_id: p.id,
              parameters: ['powertrain.engine_tier'],
              metric: 'lap_time',
              scope: { track_id: track.id },
              direction:
                tried.powertrain.engine_tier > p.design.powertrain.engine_tier
                  ? 'decrease'
                  : 'increase',
              magnitude: 2,
              reason: 'Going back to the bigger engine is worth seconds on the straights.',
            },
          ];
    const log =
      audited && prev
        ? logOf(mainRuns === 1 ? backFromDetour(prev) : stepClaims(prev, tried, mainRuns, track.id))
        : undefined;
    runTest(tried, runId, r + 1, log);
  }
  const last = tested[tested.length - 1];
  push({
    tool: 'submit_entry',
    ok: true,
    design: car.design,
    ...(audited && last
      ? {
          build_log: logOf(
            [
              {
                parent_run_id: last.id,
                parameters: ['cosmetic.primary_color'],
                metric: 'lap_time',
                scope: { track_id: track.id },
                direction: 'decrease',
                reason: 'The team colour is lucky.',
                based_on: 'A hunch.',
              },
            ],
            'Back to the team colour for the final car.',
          ),
        }
      : {}),
  });
  const baseline = car.model === 'baseline';
  return {
    format: 'paddock-entry-1',
    id: car.id,
    name: car.design.cosmetic?.name ?? car.id,
    kind: baseline ? 'baseline' : 'agent',
    ...(baseline ? { baseline: 'reference' as const } : {}),
    agent: {
      model: car.model,
      harness: car.harness,
      ...(car.harnessVersion ? { harness_version: car.harnessVersion } : {}),
      verified: false,
    },
    mode: car.mode,
    design: car.design,
    notes: car.notes,
    ruleset: ruleset.id,
    sim_version: sim.version(),
    session_id: `ses_${car.id}`,
    created_at: new Date(start).toISOString(),
    submitted_at: at(),
    test_runs_used: tested.length,
    ...(car.mode === 'benchmark' ? { test_budget: 20 } : {}),
    build_history: history,
  };
}

/** Every fixture file name and its exact contents. */
export function buildFixtures(): Map<string, string> {
  const sim = createStubSim();
  const ruleset = readJson<Ruleset>('rules', 'formula-a-v1.json');
  const track = readJson<Track>('schemas', 'examples', 'track.example.json');
  const cars = fixtureCars();
  const raceCars: RaceCar[] = cars.map((c) => ({
    car_id: c.id,
    name: c.design.cosmetic?.name ?? c.id,
    design: c.design,
    model: c.model,
    harness: c.harness,
  }));
  const race = sim.runRace({ cars: raceCars, ruleset, track, laps: RACE_LAPS, seed: RACE_SEED });
  const reference = cars[0];
  if (!reference) throw new Error('no reference car');
  const tt = sim.runTimeTrial({
    design: reference.design,
    ruleset,
    track,
    laps: TIME_TRIAL_LAPS,
    seed: TIME_TRIAL_SEED,
    car_id: reference.id,
  });
  const entries = cars.map((c, i) => buildEntry(c, i, ruleset, track));
  const out = new Map<string, string>();
  const put = (name: string, value: unknown): void => {
    out.set(name, `${JSON.stringify(value)}\n`);
  };
  put('race-8.replay.json', race.replay);
  put('race-8.result.json', race.result);
  put('time-trial.replay.json', tt.replay);
  put('time-trial.telemetry.json', tt.telemetry);
  put('track.geometry.json', sim.trackGeometry(track));
  put('entries.json', entries);
  for (const [name, value] of inspectionFixtures(entries, ruleset, track, sim)) put(name, value);
  for (const [name, value] of storyFixtures(ruleset, track, sim, cars)) put(name, value);
  // The ruleset these recordings were made under, byte for byte, so a page that
  // re-runs them (packages/web/scripts/fixture-data.ts) uses the same numbers.
  out.set(
    'ruleset.recorded.json',
    readFileSync(join(repoRoot, 'rules', 'formula-a-v1.json'), 'utf8'),
  );
  return out;
}
