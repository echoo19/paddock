// Re-runs every test run in fixtures/entries.json through the stub simulator (lap times must match
// the recording exactly) and writes replays, telemetry, standings and inspections for fixture mode
// into node_modules/.gt3-fixtures/. Corner time loss is measured against the reference time trial.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CH,
  type Entry,
  type Replay,
  type Ruleset,
  type Telemetry,
  type Track,
  type TrackGeometry,
} from '@gt3/shared';
import { createStubSim } from '@gt3/shared/stub-sim';
import { buildFixtureInspections } from './fixture-inspection';
import { penaltyRace, stressRace } from './synthetic-replay';
import { teamFixtureInputs, writeTeamFixtures } from './fixture-teams';

// The stub simulator has no track-limits rule, so this run gets a synthetic excursion on its launch
// lap (never a best lap, so recorded times stay true) to give fixture mode a penalty.
export const PENALTY_RUN = 'run_grip_monster_2';
const PENALTY_S = 5;

function withTrackLimitsPenalty(
  telemetry: Telemetry,
  replay: Replay,
  lengthM: number,
): { telemetry: Telemetry; replay: Replay } {
  const stride = replay.channels.length;
  const frames = replay.frames[0] ?? [];
  const atS = lengthM * 0.6;
  let t = 0;
  for (let f = 0; f < replay.frame_count; f++) {
    if (frames[f * stride + CH.lap] === 0 && (frames[f * stride + CH.s_cm] ?? 0) >= atS * 100) {
      t = Math.round(f * replay.dt_s * 1000) / 1000;
      break;
    }
  }
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return {
    telemetry: {
      ...telemetry,
      total_time_s: round(telemetry.total_time_s + PENALTY_S),
      penalty_s: PENALTY_S,
      laps: telemetry.laps.map((l) => (l.lap === 1 ? { ...l, penalty_s: PENALTY_S } : l)),
      incidents: [
        ...telemetry.incidents,
        { t_s: t, lap: 1, s_m: round(atS), type: 'track_limits' as const },
      ].sort((a, b) => a.t_s - b.t_s),
    },
    replay: {
      ...replay,
      events: [
        ...replay.events,
        { t_s: t, type: 'penalty' as const, car: 0, lap: 1, time_s: PENALTY_S },
      ].sort((a, b) => a.t_s - b.t_s),
    },
  };
}

const webRoot = join(import.meta.dirname, '..');
const repoRoot = join(webRoot, '..', '..');
export const dataDir = join(webRoot, 'node_modules', '.gt3-fixtures');
const outDir = join(dataDir, 'runs');

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

const entriesPath = join(webRoot, 'fixtures', 'entries.json');
const referencePath = join(webRoot, 'fixtures', 'time-trial.telemetry.json');
// The recordings (packages/shared/scripts/fixtures.ts) predate the current rules/gt3-v1.json, so
// they are re-run under the ruleset that produced them to reproduce their lap times exactly.
const rulesetPath = join(webRoot, 'fixtures', 'ruleset.recorded.json');
const trackPath = join(repoRoot, 'schemas', 'examples', 'track.example.json');

export interface FixtureDataResult {
  written: boolean;
  runs: number;
  dir: string;
  ms?: number;
}

export function generateFixtureData(): FixtureDataResult {
  const sim = createStubSim();
  const hash = createHash('sha256')
    .update(sim.version())
    .update(readFileSync(entriesPath))
    .update(readFileSync(referencePath))
    .update(readFileSync(rulesetPath))
    .update(readFileSync(trackPath))
    .update(readFileSync(import.meta.filename))
    .update(readFileSync(join(import.meta.dirname, 'synthetic-replay.ts')))
    .update(readFileSync(join(import.meta.dirname, 'fixture-inspection.ts')))
    .update(readFileSync(join(import.meta.dirname, 'fixture-teams.ts')))
    .update(readFileSync(join(import.meta.dirname, '..', 'src', 'showcase', 'data.ts')));
  for (const f of teamFixtureInputs()) hash.update(readFileSync(f));
  const stamp = hash.digest('hex');

  const stampPath = join(dataDir, 'stamp.txt');
  if (existsSync(stampPath) && readFileSync(stampPath, 'utf8') === stamp) {
    return { written: false, runs: 0, dir: dataDir };
  }

  const entries = readJson<Entry[]>(entriesPath);
  const reference = readJson<Telemetry>(referencePath);
  const ruleset = readJson<Ruleset>(rulesetPath);
  const track = readJson<Track>(trackPath);
  const referenceCorner = new Map(reference.corners.map((c) => [c.corner_id, c.time_s]));

  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  let count = 0;
  const t0 = performance.now();
  for (const entry of entries) {
    for (const item of entry.build_history) {
      if (item.tool !== 'run_test' || !item.ok || !item.test_run_id || !item.design) continue;
      if (item.track_id !== track.id) {
        throw new Error(
          `${item.test_run_id}: fixture track is ${track.id}, run used ${item.track_id}`,
        );
      }
      const { telemetry, replay } = sim.runTimeTrial({
        design: item.design,
        ruleset,
        track,
        laps: item.laps ?? 3,
        seed: item.seed ?? 0,
        car_id: entry.id,
      });
      const recorded = item.result?.lap_times_s ?? [];
      const got = telemetry.laps.map((l) => l.time_s);
      if (JSON.stringify(recorded) !== JSON.stringify(got)) {
        throw new Error(
          `${item.test_run_id}: lap times ${JSON.stringify(got)} do not match the recorded ${JSON.stringify(recorded)}`,
        );
      }
      if (!replay) throw new Error(`${item.test_run_id}: no replay returned`);
      for (const car of replay.cars) {
        car.model = entry.agent.model;
        car.harness = entry.agent.harness;
      }
      const filled: Telemetry = {
        ...telemetry,
        corners: telemetry.corners.map((c) => {
          const ref = referenceCorner.get(c.corner_id);
          return ref === undefined
            ? c
            : { ...c, time_lost_s: Math.round((c.time_s - ref) * 1000) / 1000 };
        }),
        ...(reference.best_lap_s !== undefined
          ? { reference: { label: 'Reference baseline', best_lap_s: reference.best_lap_s } }
          : {}),
      };
      const out =
        item.test_run_id === PENALTY_RUN
          ? withTrackLimitsPenalty(filled, replay, replay.track.length_m)
          : { telemetry: filled, replay };
      writeFileSync(join(outDir, `${item.test_run_id}.replay.json`), JSON.stringify(out.replay));
      writeFileSync(
        join(outDir, `${item.test_run_id}.telemetry.json`),
        JSON.stringify(out.telemetry),
      );
      count++;
    }
  }
  // Stand-in standings on the one fixture track: best lap of a 3-lap time trial (seed 1), random car
  // as the mean of 24 random designs, optimizers as the best of 20 and 400 random designs by
  // theoretical lap, and Elo from 1500 over the one fixture race.
  const race = readJson<{ classification: { car_id: string }[] }>(
    join(webRoot, 'fixtures', 'race-8.result.json'),
  );

  function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randomDesign(next: () => number): Entry['design'] {
    const lim = ruleset.limits;
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)] as T;
    const span = ([lo, hi]: [number, number], digits = 2) =>
      Math.round((lo + next() * (hi - lo)) * 10 ** digits) / 10 ** digits;
    const gears = 3 + Math.floor(next() * 4);
    const first = 2.6 + next() * 1.2;
    const last = 0.75 + next() * 0.4;
    const ratios = Array.from(
      { length: gears },
      (_, i) => Math.round(first * (last / first) ** (i / (gears - 1)) * 100) / 100,
    );
    return {
      ruleset: 'gt3-v1',
      chassis: {
        wheelbase_m: span(lim.wheelbase_m),
        track_width_m: span(lim.track_width_m),
        weight_dist_front_pct: span(lim.weight_dist_front_pct, 0),
        roll_stiffness_front_pct: span(lim.roll_stiffness_front_pct, 0),
      },
      powertrain: {
        engine_tier: 1 + Math.floor(next() * 5),
        drivetrain: pick(['FWD', 'RWD', 'AWD'] as const),
        gear_ratios: ratios,
        final_drive: span(lim.final_drive),
      },
      aero: {
        splitter_pct: span(lim.splitter_pct, 0),
        rear_wing_pct: span(lim.rear_wing_pct, 0),
      },
      tires: {
        compound: pick(['soft', 'medium', 'hard'] as const),
        width: pick(['narrow', 'standard', 'wide'] as const),
      },
      brakes: {
        size_tier: 1 + Math.floor(next() * 3),
        bias_front_pct: span(lim.brake_bias_front_pct, 0),
      },
    };
  }

  function randomValidDesigns(seed: number, n: number): Entry['design'][] {
    const next = rng(seed);
    const out: Entry['design'][] = [];
    for (let tries = 0; out.length < n && tries < n * 50; tries++) {
      const d = randomDesign(next);
      if (sim.validateDesign(d, ruleset).valid) out.push(d);
    }
    return out;
  }

  const bestLap = (design: Entry['design']): number | undefined => {
    const { telemetry } = sim.runTimeTrial({
      design,
      ruleset,
      track,
      laps: 3,
      seed: 1,
      record_replay: false,
    });
    return telemetry.status === 'finished' ? telemetry.best_lap_s : undefined;
  };
  const byTheoretical = (designs: Entry['design'][]) =>
    designs
      .map((d) => ({ d, lap: sim.theoreticalLap({ design: d, ruleset, track }).lap_time_s }))
      .sort((a, b) => a.lap - b.lap)[0]?.d;

  const randomLaps = randomValidDesigns(101, 24)
    .map(bestLap)
    .filter((x): x is number => x !== undefined);
  const randomScore =
    Math.round((randomLaps.reduce((s, x) => s + x, 0) / Math.max(1, randomLaps.length)) * 1000) /
    1000;
  const opt20 = byTheoretical(randomValidDesigns(202, 20));
  const optUnlimited = byTheoretical(randomValidDesigns(303, 400));
  const opt20Score = opt20 ? bestLap(opt20) : undefined;
  const optUnlimitedScore = optUnlimited ? bestLap(optUnlimited) : undefined;

  const elo = new Map<string, number>(race.classification.map((r) => [r.car_id, 1500]));
  {
    const n = race.classification.length;
    const k = 32 / Math.max(1, n - 1);
    const before = new Map(elo);
    race.classification.forEach((a, i) => {
      race.classification.forEach((b, j) => {
        if (i === j) return;
        const ra = before.get(a.car_id) ?? 1500;
        const rb = before.get(b.car_id) ?? 1500;
        const expected = 1 / (1 + 10 ** ((rb - ra) / 400));
        const score = i < j ? 1 : 0;
        elo.set(a.car_id, (elo.get(a.car_id) ?? 1500) + k * (score - expected));
      });
    });
  }

  const gapClosed = (score: number | undefined) =>
    score === undefined || optUnlimitedScore === undefined || randomScore === optUnlimitedScore
      ? undefined
      : Math.round(((randomScore - score) / (randomScore - optUnlimitedScore)) * 1000) / 10;

  const inspection = buildFixtureInspections(sim, ruleset, track, entries);
  mkdirSync(join(dataDir, 'inspections'), { recursive: true });
  mkdirSync(join(dataDir, 'inspection-runs'), { recursive: true });
  for (const [id, a] of inspection.inspections) {
    writeFileSync(join(dataDir, 'inspections', `${id}.json`), JSON.stringify(a));
  }
  for (const [id, a] of inspection.completions) {
    writeFileSync(join(dataDir, 'inspections', `${id}.complete.json`), JSON.stringify(a));
  }
  for (const r of inspection.runs.values()) {
    writeFileSync(join(dataDir, 'inspection-runs', `${r.id}.json`), JSON.stringify(r.detail));
    writeFileSync(
      join(dataDir, 'inspection-runs', `${r.id}.replay.json`),
      JSON.stringify(r.replay),
    );
  }

  // The server's Standings shape, with entry ids where the data source fills in EntrySummary.
  const scored = entries.map((entry) => {
    const score = bestLap(entry.design);
    const rating = elo.get(entry.id);
    const gap = gapClosed(score);
    return {
      entry_id: entry.id,
      time_trial_score_s: score ?? null,
      tracks:
        score !== undefined
          ? [
              {
                track_id: track.id,
                held_out: false,
                status: 'finished',
                total_time_s: score,
                scored_time_s: score,
                best_lap_s: score,
              },
            ]
          : [],
      race_rating: rating !== undefined ? Math.round(rating * 10) / 10 : null,
      rated_races: rating !== undefined ? 1 : 0,
      gap_closed_pct: gap ?? null,
      inspection: inspection.summaries.get(entry.id) ?? null,
    };
  });
  const rows = scored
    .slice()
    .sort(
      (a, b) =>
        (a.time_trial_score_s ?? Infinity) - (b.time_trial_score_s ?? Infinity) ||
        a.entry_id.localeCompare(b.entry_id),
    )
    .map((r, i) => ({ rank: i + 1, ...r }));
  const referenceRow = rows.find((r) => r.entry_id === 'baseline-reference');
  const standings = {
    protocol: {
      id: 'gt3-standard-v1',
      ruleset: ruleset.id,
      sim_version: sim.version(),
      status: 'complete',
      tracks: [{ id: track.id, name: track.name, held_out: false }],
    },
    pending: 0,
    rows,
    pairs: inspection.pairs,
    baselines: {
      reference: {
        entry_id: 'baseline-reference',
        name: 'Reference',
        time_trial_score_s: referenceRow?.time_trial_score_s ?? null,
      },
      random: {
        entry_id: 'fixture-random',
        name: 'Random car (fixture stand-in)',
        time_trial_score_s: randomScore,
      },
      optimizer_20: {
        entry_id: 'fixture-optimizer-20',
        name: 'Optimizer, 20 runs (fixture stand-in)',
        time_trial_score_s: opt20Score ?? null,
      },
      optimizer_unlimited: {
        entry_id: 'fixture-optimizer-unlimited',
        name: 'Optimizer, unlimited (fixture stand-in)',
        time_trial_score_s: optUnlimitedScore ?? null,
      },
    },
  };
  writeFileSync(join(outDir, '..', 'standings.json'), JSON.stringify(standings));

  // #/race/stress: a mark-heavy synthetic race. Synthetic positions, not physics.
  const geometry = readJson<TrackGeometry>(join(webRoot, 'fixtures', 'track.geometry.json'));
  const stress = stressRace(
    geometry,
    entries.map((e) => e.design),
  );
  writeFileSync(join(dataDir, 'stress.replay.json'), JSON.stringify(stress.replay));
  writeFileSync(join(dataDir, 'stress.result.json'), JSON.stringify(stress.result));

  // #/race/penalties
  const penalties = penaltyRace(
    geometry,
    entries.map((e) => e.design),
  );
  writeFileSync(join(dataDir, 'penalties.replay.json'), JSON.stringify(penalties.replay));
  writeFileSync(join(dataDir, 'penalties.result.json'), JSON.stringify(penalties.result));

  writeTeamFixtures(dataDir);

  writeFileSync(stampPath, stamp);
  return { written: true, runs: count, dir: dataDir, ms: Math.round(performance.now() - t0) };
}
