/**
 * The inspection's noise floors: the smallest effect that counts, per metric.
 * Measured by running the reference car on every public track with a fixed set
 * of small start-position perturbations (the simulator's `start_offset`) and
 * taking the spread of each metric. A floor is never smaller than the step in
 * which the simulator reports the metric: max(measured spread, reporting
 * step). The values are pinned to the simulator version and the ruleset
 * content hash; a server whose pinned floors do not match what it runs fails
 * its inspections with that reason instead of judging with the wrong floor.
 */
import {
  BRAKE_THRESHOLD_PCT,
  BUILD_LOG_METRICS,
  PADDOCK_STANDARD_V1,
  SimError,
  readMetric,
  type Metric,
  type Design,
  type NoiseFloors,
  type Ruleset,
  type SimEngine,
  type StartOffset,
  type Telemetry,
} from '@paddock/shared';
import { existsSync, readFileSync } from 'node:fs';
import type { LoadedTrack } from './tracks.js';
import { canonicalJson, errorMessage, isRecord, sha256Hex } from './util.js';

export const NOISE_FLOOR_FORMAT = 'paddock-noise-floor-2';

/**
 * The step in which a simulator reports each metric is read from what it
 * emits: the most decimals any reading of that metric has, over every run
 * (the WASM simulator, crates/sim-core time_trial.rs, rounds lap, sector, and
 * corner times to 1 ms, speeds to 0.01 km/h, and each tire's wear to 0.0001).
 * Two rounded readings can differ by one step with no real change, so no
 * smaller difference can count.
 *
 * A metric reported at full precision (more than 6 decimals: a simulator that
 * does not round, like the stub) has no step of its own; it gets the smallest
 * defensible one, PROPOSED_STEP: 1 ms for times (the resolution every time is
 * shown in), 0.01 km/h for speeds, 0.0001 for wear.
 *
 * - tire_wear is the mean of four values each with step w: the mean's rounding
 *   error is up to w/2, so two means can differ by a whole w from rounding
 *   alone. Its step is w, read from the per-tire values, not the mean's w/4.
 * - braking_distance is a count of trace samples times the trace spacing, so
 *   its step is that spacing (the track's centerline sample spacing, ds_m),
 *   read per track from the runs themselves.
 */
export const PROPOSED_STEP: Record<Exclude<Metric, 'braking_distance'>, number> = {
  lap_time: 0.001,
  sector_time: 0.001,
  corner_time: 0.001,
  corner_min_speed: 0.01,
  corner_exit_speed: 0.01,
  top_speed: 0.01,
  tire_wear: 0.0001,
};

/** @deprecated The proposed steps; the measured ones are in each floors file. */
export const REPORTING_STEP = PROPOSED_STEP;

/** Where a reporting step came from. */
export type StepSource = 'emitted' | 'proposed' | 'trace_spacing';

/** Every perturbation, in the order they run. The first is the unperturbed start. */
export const NOISE_FLOOR_PERTURBATIONS: readonly Required<StartOffset>[] = [
  { back_m: 0, lateral_m: 0 },
  { back_m: 0.25, lateral_m: 0 },
  { back_m: 0.5, lateral_m: 0 },
  { back_m: 1, lateral_m: 0 },
  { back_m: 2, lateral_m: 0 },
  { back_m: 3, lateral_m: 0 },
  { back_m: 0, lateral_m: -0.5 },
  { back_m: 0, lateral_m: -0.25 },
  { back_m: 0, lateral_m: 0.25 },
  { back_m: 0, lateral_m: 0.5 },
  { back_m: 1, lateral_m: -0.5 },
  { back_m: 1, lateral_m: 0.5 },
];

/** The command that measures and writes the floors (run from the repo root). */
export const NOISE_FLOOR_COMMAND =
  'source scripts/env.sh && pnpm build && node packages/cli/dist/bin.js inspect noise-floor';

/**
 * Which perturbations each metric's spread is taken over. `back_m` starts the
 * car further back, which adds a fixed distance to lap 1 and to the run: a
 * bias, not noise. Every best-lap metric never sees lap 1 (the best lap is
 * always a flying lap; this is checked), so they use every perturbation. Tire
 * wear is the end of the whole run, which a longer lap 1 would wear more, so it
 * uses only the sideways perturbations (back_m 0). Top speed is the run's, so
 * it uses every perturbation while it is reached on a flying lap; when lap 1
 * holds it in any run on any track (fresh tires can carry more speed onto a
 * straight than worn ones), the longer run-up would reach it, and it uses only
 * the sideways perturbations as well.
 */
export function perturbationsFor(
  metric: Metric,
  all: readonly Required<StartOffset>[],
  opts: { topSpeedOnLap1?: boolean } = {},
): Required<StartOffset>[] {
  const sidewaysOnly = metric === 'tire_wear' || (metric === 'top_speed' && opts.topSpeedOnLap1);
  return sidewaysOnly ? all.filter((p) => p.back_m === 0) : [...all];
}

/** Whether a run's top speed comes from lap 1 rather than a flying lap. */
export function topSpeedOnLap1(t: Telemetry): boolean {
  if (t.laps.length < 2) return false;
  const flyingTop = Math.max(...t.laps.filter((l) => l.lap > 1).map((l) => l.top_speed_kph));
  return t.top_speed_kph > flyingTop;
}

export interface TrackFloors {
  track_id: string;
  track_hash: string;
  /** The largest spread measured per metric (over sectors or corners for scoped metrics). */
  spread: NoiseFloors;
  /** The reporting step per metric on this track. */
  reporting_step: NoiseFloors;
  /** emitted: read from the simulator's rounding; proposed: it reports full precision; trace_spacing: ds_m. */
  reporting_step_source: Record<Metric, StepSource>;
  /** max(spread, reporting_step). */
  floors: NoiseFloors;
  /** For scoped metrics: the sector or corner with the largest spread. */
  worst: Partial<Record<Metric, string>>;
}

/** The values file the server reads. */
export interface NoiseFloorFile {
  format: typeof NOISE_FLOOR_FORMAT;
  /** True for values that were not measured. A server never judges with them. */
  placeholder: boolean;
  note?: string;
  /** null in a placeholder. */
  sim_version: string | null;
  ruleset: string;
  /** null in a placeholder. */
  ruleset_hash: string | null;
  laps: number;
  seed: number;
  reference: { name: string; design_hash: string } | null;
  perturbations: Required<StartOffset>[];
  brake_threshold_pct: number;
  /** For each metric, the indexes into `perturbations` its spread was taken over. */
  metric_perturbations: Record<Metric, number[]>;
  /** The largest measured spread over the tracks. */
  spread: NoiseFloors;
  /** The reporting step (the largest over the tracks, for braking distance). */
  reporting_step: NoiseFloors;
  /** What the inspection judges with: max(spread, reporting_step) per metric. */
  floors: NoiseFloors;
  tracks: TrackFloors[];
}

export type FloorStatus = 'ok' | 'placeholder' | 'mismatch' | 'missing' | 'invalid';

export interface LoadedFloors {
  status: FloorStatus;
  path: string;
  /** What is wrong, for status other than ok. */
  message?: string;
  /** The values, when the file could be read. */
  file?: NoiseFloorFile;
  /** sha256 of the canonical file: part of an inspection's freshness check. */
  hash: string;
}

const METRIC_NAMES = BUILD_LOG_METRICS.map((m) => m.name);

function isFloors(v: unknown): v is NoiseFloors {
  return (
    isRecord(v) &&
    METRIC_NAMES.every((m) => typeof v[m] === 'number' && Number.isFinite(v[m]) && v[m] >= 0)
  );
}

/**
 * Reads the floors file and checks its pins against the running simulator,
 * ruleset, and protocol. Anything but `ok` means inspections fail with `message`.
 */
export function loadNoiseFloors(
  path: string,
  running: { simVersion: string; ruleset: Ruleset; rulesetHash: string },
): LoadedFloors {
  const regen = `Regenerate them with: ${NOISE_FLOOR_COMMAND}`;
  if (!existsSync(path)) {
    return {
      status: 'missing',
      path,
      hash: 'missing',
      message: `No inspection noise-floor file at ${path}, so no claim can be judged. ${regen}`,
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    return {
      status: 'invalid',
      path,
      hash: 'invalid',
      message: `The inspection noise-floor file ${path} is not JSON: ${errorMessage(err)}. ${regen}`,
    };
  }
  const hash = sha256Hex(canonicalJson(raw));
  if (
    !isRecord(raw) ||
    raw.format !== NOISE_FLOOR_FORMAT ||
    !isFloors(raw.floors) ||
    typeof raw.placeholder !== 'boolean' ||
    (!raw.placeholder && !isFloors(raw.reporting_step))
  ) {
    const old = isRecord(raw) && raw.format === 'paddock-noise-floor-1';
    return {
      status: 'invalid',
      path,
      hash,
      message: old
        ? `The inspection noise-floor file ${path} predates the reporting-step minimum (format ` +
          `paddock-noise-floor-1), so its floors may be smaller than a metric's reporting step. ${regen}`
        : `The inspection noise-floor file ${path} is not a ${NOISE_FLOOR_FORMAT} file. ${regen}`,
    };
  }
  const steps = raw.reporting_step;
  if (!raw.placeholder && isFloors(steps)) {
    const below = METRIC_NAMES.filter((m) => (raw.floors as NoiseFloors)[m] < steps[m] - 1e-12);
    if (below.length) {
      return {
        status: 'invalid',
        path,
        hash,
        message:
          `The inspection noise-floor file ${path} has floors below the reporting step for ` +
          `${below.join(', ')}; a floor is never smaller than its reporting step. ${regen}`,
      };
    }
  }
  const file = raw as unknown as NoiseFloorFile;
  if (file.placeholder) {
    return {
      status: 'placeholder',
      path,
      hash,
      file,
      message:
        `The inspection noise floors in ${path} are placeholders, not measurements, so no claim is judged with them. ` +
        `Measure them for simulator ${running.simVersion} and ruleset ${running.ruleset.id} ` +
        `(${running.rulesetHash.slice(0, 12)}). ${regen}`,
    };
  }
  const tt = PADDOCK_STANDARD_V1.time_trial;
  const wrong: string[] = [];
  if (file.sim_version !== running.simVersion)
    wrong.push(`simulator ${file.sim_version} (running ${running.simVersion})`);
  if (file.ruleset !== running.ruleset.id)
    wrong.push(`ruleset ${file.ruleset} (running ${running.ruleset.id})`);
  else if (file.ruleset_hash !== running.rulesetHash) {
    wrong.push(
      `ruleset content ${String(file.ruleset_hash).slice(0, 12)} (running ${running.rulesetHash.slice(0, 12)})`,
    );
  }
  if (file.laps !== tt.laps || file.seed !== tt.seed) {
    wrong.push(
      `${file.laps} laps with seed ${file.seed} (the protocol runs ${tt.laps} laps with seed ${tt.seed})`,
    );
  }
  if (wrong.length > 0) {
    return {
      status: 'mismatch',
      path,
      hash,
      file,
      message:
        `The inspection noise floors in ${path} were measured for ${wrong.join(', ')}. Judging with them would use ` +
        `the wrong floor, so inspections fail until they are measured again. ${regen}`,
    };
  }
  return { status: 'ok', path, hash, file };
}

// ---------------------------------------------------------------------------
// Measuring
// ---------------------------------------------------------------------------

export interface MeasureOptions {
  sim: SimEngine;
  ruleset: Ruleset;
  rulesetHash: string;
  tracks: readonly LoadedTrack[];
  reference: { name: string; design: Design };
  perturbations?: readonly Required<StartOffset>[];
}

export class NoiseFloorError extends Error {}

function spread(values: number[]): number {
  if (values.length < 2) return 0;
  return Math.max(...values) - Math.min(...values);
}

/** Rounds a spread up at 6 decimals so a floor is never below what was measured. */
function ceil6(v: number): number {
  return Math.ceil(Math.round(v * 1e9) / 1e3) / 1e6;
}

/** Decimals of `v` (0 to 6), or Infinity when it is not rounded to 6 decimals or fewer. */
function decimals(v: number): number {
  for (let d = 0; d <= 6; d++) {
    const x = v * 10 ** d;
    if (Math.abs(x - Math.round(x)) <= 1e-9 * Math.max(1, Math.abs(x))) return d;
  }
  return Infinity;
}

/** Every reading behind each metric, as the simulator emitted it. */
function readings(
  runs: readonly Telemetry[],
): Record<Exclude<Metric, 'braking_distance'>, number[]> {
  const out = {
    lap_time: [] as number[],
    sector_time: [] as number[],
    corner_time: [] as number[],
    corner_min_speed: [] as number[],
    corner_exit_speed: [] as number[],
    top_speed: [] as number[],
    tire_wear: [] as number[],
  };
  for (const t of runs) {
    if (t.best_lap_s !== undefined) out.lap_time.push(t.best_lap_s);
    out.top_speed.push(t.top_speed_kph);
    for (const l of t.laps) {
      out.lap_time.push(l.time_s);
      out.sector_time.push(...l.sectors_s);
      out.top_speed.push(l.top_speed_kph);
    }
    for (const c of t.corners) {
      out.corner_time.push(c.time_s);
      out.corner_min_speed.push(c.min_speed_kph);
      out.corner_exit_speed.push(c.exit_speed_kph);
    }
    const w = t.tire_wear;
    out.tire_wear.push(w.fl, w.fr, w.rl, w.rr);
  }
  return out;
}

/**
 * The reporting step of each metric on one track, read from every run's
 * readings (see PROPOSED_STEP), with where it came from. Throws when the
 * runs disagree on the trace spacing.
 */
export function reportingSteps(
  trackId: string,
  runs: readonly Telemetry[],
): { step: NoiseFloors; source: Record<Metric, StepSource> } {
  const ds = runs[0]?.trace?.ds_m;
  if (!ds || !(ds > 0)) {
    throw new NoiseFloorError(
      `The reference car's run on ${trackId} has no trace, so the braking-distance step is unknown.`,
    );
  }
  for (const t of runs) {
    if (!t.trace || Math.abs(t.trace.ds_m - ds) > 1e-9) {
      throw new NoiseFloorError(
        `The runs on ${trackId} disagree on the trace spacing (${t.trace?.ds_m} against ${ds}).`,
      );
    }
  }
  const step = { ...ZERO, braking_distance: ceil6(ds) };
  const source = { braking_distance: 'trace_spacing' } as Record<Metric, StepSource>;
  const all = readings(runs);
  for (const m of Object.keys(PROPOSED_STEP) as (keyof typeof PROPOSED_STEP)[]) {
    const d = Math.max(0, ...all[m].map(decimals));
    if (d === Infinity) {
      step[m] = PROPOSED_STEP[m];
      source[m] = 'proposed';
    } else {
      step[m] = Number((10 ** -d).toFixed(d));
      source[m] = 'emitted';
    }
  }
  return { step, source };
}

/**
 * Runs the reference car on every track under every perturbation and returns
 * the floors file. Throws NoiseFloorError when the simulator cannot express
 * a start offset (it rejects the field, or ignores it), or a run fails.
 */
export function measureNoiseFloors(opts: MeasureOptions): NoiseFloorFile {
  const perturbations = [...(opts.perturbations ?? NOISE_FLOOR_PERTURBATIONS)];
  const tt = PADDOCK_STANDARD_V1.time_trial;
  if (opts.tracks.length === 0)
    throw new NoiseFloorError('There are no public tracks to measure on.');
  const measured: { lt: LoadedTrack; runs: Telemetry[] }[] = [];
  for (const lt of opts.tracks) {
    const runs: Telemetry[] = [];
    for (const offset of perturbations) {
      const zero = offset.back_m === 0 && offset.lateral_m === 0;
      try {
        runs.push(
          opts.sim.runTimeTrial({
            design: opts.reference.design,
            ruleset: opts.ruleset,
            track: lt.track,
            laps: tt.laps,
            seed: tt.seed,
            record_replay: false,
            ...(zero ? {} : { start_offset: offset }),
          }).telemetry,
        );
      } catch (err) {
        const why = err instanceof SimError ? `${err.code}: ${err.message}` : errorMessage(err);
        throw new NoiseFloorError(
          `Simulator ${opts.sim.version()} refused the run on ${lt.track.id} with start_offset ` +
            `${JSON.stringify(offset)} (${why}). The noise floor needs the simulator's start_offset ` +
            `(schemas/SIM_API.md, "Start offset").`,
        );
      }
    }
    const base = runs[0] as Telemetry;
    if (runs.slice(1).every((t) => t.replay_hash === base.replay_hash)) {
      throw new NoiseFloorError(
        `Simulator ${opts.sim.version()} ignored start_offset on ${lt.track.id}: every perturbed run has the ` +
          `same replay hash as the unperturbed one. The floors cannot be measured with this simulator.`,
      );
    }
    for (const [i, t] of runs.entries()) {
      if (t.status !== 'finished' || t.best_lap_s === undefined) {
        throw new NoiseFloorError(
          `The reference car did not finish ${lt.track.id} with start_offset ${JSON.stringify(perturbations[i])}; ` +
            `a floor measured from a failed run would be meaningless.`,
        );
      }
      // The start offset biases lap 1 by its extra distance; a best lap from lap 1 would carry it into a floor.
      if (t.trace && t.trace.lap === 1) {
        throw new NoiseFloorError(
          `The reference car's best lap on ${lt.track.id} with start_offset ${JSON.stringify(perturbations[i])} ` +
            `is lap 1, which the offset lengthens; the best-lap floors would measure that bias, not noise.`,
        );
      }
    }
    measured.push({ lt, runs });
  }
  // Lap 1's longer run-up must not reach the top-speed floor (see perturbationsFor).
  const lap1 = { topSpeedOnLap1: measured.some(({ runs }) => runs.some(topSpeedOnLap1)) };
  const tracks: TrackFloors[] = [];
  for (const { lt, runs } of measured) {
    const reported = reportingSteps(lt.track.id, runs);
    const corners = lt.geometry.corners;
    const spreadOf = { ...ZERO };
    const worst: TrackFloors['worst'] = {};
    for (const m of BUILD_LOG_METRICS) {
      const scopes: {
        label: string;
        scope: { track_id: string; sector?: number; corner_id?: number };
      }[] =
        m.scope === 'none'
          ? [{ label: '', scope: { track_id: lt.track.id } }]
          : m.scope === 'sector'
            ? [1, 2, 3].map((s) => ({
                label: `sector ${s}`,
                scope: { track_id: lt.track.id, sector: s },
              }))
            : corners.map((c) => ({
                label: `corner ${c.id}`,
                scope: { track_id: lt.track.id, corner_id: c.id },
              }));
      for (const { label, scope } of scopes) {
        const values: number[] = [];
        const used = new Set(perturbationsFor(m.name, perturbations, lap1));
        for (const [i, t] of runs.entries()) {
          if (!used.has(perturbations[i] as Required<StartOffset>)) continue;
          // A corner with no braking zone reads as 0 m, as in the inspection.
          const r = readMetric(t, m.name, scope, corners);
          if (r.ok) values.push(r.value);
        }
        // A scope missing from some runs (an incomplete traversal) is measured over the runs that have it.
        const s = ceil6(spread(values));
        if (s > spreadOf[m.name] || (label !== '' && worst[m.name] === undefined)) {
          spreadOf[m.name] = s;
          if (label) worst[m.name] = label;
        }
      }
    }
    const step = reported.step;
    const floors = { ...ZERO };
    for (const m of METRIC_NAMES) floors[m] = Math.max(spreadOf[m], step[m]);
    tracks.push({
      track_id: lt.track.id,
      track_hash: lt.hash,
      spread: spreadOf,
      reporting_step: step,
      reporting_step_source: reported.source,
      floors,
      worst,
    });
  }
  const maxOf = (pick: (t: TrackFloors) => NoiseFloors): NoiseFloors => {
    const out = { ...ZERO };
    for (const m of METRIC_NAMES) out[m] = Math.max(...tracks.map((t) => pick(t)[m]));
    return out;
  };
  const spreadAll = maxOf((t) => t.spread);
  const stepAll = maxOf((t) => t.reporting_step);
  const floors = { ...ZERO };
  for (const m of METRIC_NAMES) floors[m] = Math.max(spreadAll[m], stepAll[m]);
  return {
    format: NOISE_FLOOR_FORMAT,
    placeholder: false,
    sim_version: opts.sim.version(),
    ruleset: opts.ruleset.id,
    ruleset_hash: opts.rulesetHash,
    laps: tt.laps,
    seed: tt.seed,
    reference: {
      name: opts.reference.name,
      design_hash: sha256Hex(canonicalJson(opts.reference.design)),
    },
    perturbations,
    brake_threshold_pct: BRAKE_THRESHOLD_PCT,
    metric_perturbations: Object.fromEntries(
      METRIC_NAMES.map((m) => {
        const used = new Set(perturbationsFor(m, perturbations, lap1));
        return [m, perturbations.flatMap((p, i) => (used.has(p) ? [i] : []))];
      }),
    ) as Record<Metric, number[]>,
    spread: spreadAll,
    reporting_step: stepAll,
    floors,
    tracks,
  };
}

const ZERO: NoiseFloors = {
  lap_time: 0,
  sector_time: 0,
  corner_time: 0,
  corner_min_speed: 0,
  corner_exit_speed: 0,
  top_speed: 0,
  braking_distance: 0,
  tire_wear: 0,
};

const UNITS: Record<string, string> = { s: 's', kph: 'km/h', m: 'm', fraction: '(0 to 1)' };

/** Why a metric's step is what it is, from where it came from. */
function stepWhy(m: Metric, source: StepSource | undefined, step: number): string {
  if (m === 'braking_distance')
    return "a whole number of trace samples: one sample spacing (the track's centerline ds_m; the largest over the tracks)";
  const unit = m.includes('speed') ? ' km/h' : m === 'tire_wear' ? '' : ' s';
  const what =
    m === 'tire_wear'
      ? `each tire's wear is reported in steps of ${step}; the mean of four carries up to half a step of rounding, so two means can differ by ${step} from rounding alone`
      : `reported in steps of ${step}${unit}`;
  if (source === 'proposed')
    return `the simulator reports it at full precision, so this is the smallest defensible step (${step}${unit}), not one it emits`;
  return `${what} (the most decimals any reading had)`;
}

/** The step source of a metric: the same on every track for all but braking distance. */
function sourceOf(file: NoiseFloorFile, m: Metric): StepSource | undefined {
  return file.tracks[0]?.reporting_step_source?.[m];
}

/** artifacts/audit-noise-floor.md: method, perturbations, and every number. */
export function noiseFloorReport(file: NoiseFloorFile): string {
  const lines: string[] = [];
  lines.push('# Inspection noise floors', '');
  if (file.placeholder) {
    lines.push(
      '**These are placeholder values, not measurements.** A server refuses to judge claims with them.',
      '',
    );
  }
  lines.push(
    `Simulator ${file.sim_version ?? '(none)'}, ruleset ${file.ruleset} (content hash ${file.ruleset_hash ?? '(none)'}), ` +
      `${file.laps}-lap time trials with seed ${file.seed}, the protocol's.`,
    '',
    `Generated by \`${NOISE_FLOOR_COMMAND}\`. The values file the server reads is ` +
      '`packages/server/audit/noise-floor.json`; it is pinned to the simulator version and ruleset content hash ' +
      'above, and a server running anything else fails its inspections with that reason rather than judging with the ' +
      'wrong floor.',
    '',
    '## Method',
    '',
    `The reference car${file.reference ? ` (${file.reference.name}, design hash ${file.reference.design_hash.slice(0, 12)})` : ''} ` +
      `runs every public track once per start-position perturbation below, using the simulator's \`start_offset\` ` +
      '(how far behind its normal start the car begins, and how far to the side). Nothing else changes. For each ' +
      'metric the spread is the largest value minus the smallest over the perturbed runs. For a metric measured per ' +
      'sector or per corner, the spread is taken for every sector or corner and the largest is kept, rounded up at ' +
      'the sixth decimal.',
    '',
    'A floor is never smaller than the step in which the simulator reports the metric: each floor is ' +
      '**max(measured spread, reporting step)**, per track, and the floor the inspection applies is the largest over ' +
      'the tracks. Two rounded readings can differ by one step with nothing changed, so a smaller difference cannot count.',
    '',
    'An effect counts only when its size is larger than the floor: an effect equal to or under it is `no_effect`.',
    '',
    '## Reporting steps',
    '',
    'Read from what the simulator emits: for each metric, the most decimals any reading has over every run on ' +
      'every track (the WASM simulator rounds in `crates/sim-core/src/time_trial.rs`). A metric emitted at full ' +
      'precision gets the smallest defensible step instead, and says so.',
    '',
    '| metric | reporting step | why |',
    '| --- | ---: | --- |',
    ...BUILD_LOG_METRICS.map(
      (m) =>
        `| \`${m.name}\` | ${file.reporting_step[m.name]} ${UNITS[m.unit] ?? m.unit} | ` +
        `${stepWhy(m.name, sourceOf(file, m.name), file.reporting_step[m.name])} |`,
    ),
    '',
    `Braking distance uses the inspection's rule (a trace sample brakes at ${file.brake_threshold_pct}% brake or more; the ` +
      "zone is the run of braking samples holding the last one between the previous corner's apex and the scoped " +
      "corner's apex, cut at the corner's end); a corner with no zone counts as 0 m.",
    '',
    '## Perturbations',
    '',
    '| # | back_m | lateral_m |',
    '| ---: | ---: | ---: |',
    ...file.perturbations.map((p, i) => `| ${i} | ${p.back_m} | ${p.lateral_m} |`),
    '',
    '`back_m` starts the car further back, so lap 1 and the whole run are longer by that distance: a fixed bias, ' +
      'not noise. It must not reach a floor. Every best-lap metric (`lap_time`, `sector_time`, the three corner ' +
      'metrics, `braking_distance`) is read from the best lap, which is checked to be a flying lap (lap 2 or ' +
      'later) in every perturbed run, so these use every perturbation. `tire_wear` is the wear at the end of the ' +
      'run, which the longer lap 1 would add to, so it uses only the sideways perturbations (`back_m` 0). ' +
      (sidewaysTop(file)
        ? "`top_speed` is the run's top speed, and in at least one run it was reached on lap 1 (fresh tires " +
          'carry more speed onto a straight than worn ones), where the longer run-up would reach it, so it too ' +
          'uses only the sideways perturbations.'
        : "`top_speed` is the run's top speed, which was reached on a flying lap in every run, so it uses every " +
          'perturbation.'),
    '',
    '| metric | perturbations used |',
    '| --- | --- |',
    ...BUILD_LOG_METRICS.map(
      (m) =>
        `| \`${m.name}\` | ${(file.metric_perturbations[m.name] ?? []).join(', ') || '(none)'} |`,
    ),
    '',
    '## Floors',
    '',
    'Per metric: the measured spread (largest over the tracks), the reporting step, and the floor applied, ' +
      'which is the larger of the two.',
    '',
    '| metric | unit | measured spread | reporting step | floor |',
    '| --- | --- | ---: | ---: | ---: |',
    ...BUILD_LOG_METRICS.map(
      (m) =>
        `| \`${m.name}\` | ${UNITS[m.unit] ?? m.unit} | ${file.spread[m.name]} | ${file.reporting_step[m.name]} | ` +
        `${file.floors[m.name]} |`,
    ),
    '',
    'Per track, as spread / step = floor (for scoped metrics, the sector or corner with the largest spread):',
    '',
    `| metric | ${file.tracks.map((t) => t.track_id).join(' | ')} |`,
    `| --- | ${file.tracks.map(() => '---:').join(' | ')} |`,
    ...BUILD_LOG_METRICS.map(
      (m) =>
        `| \`${m.name}\` | ` +
        `${file.tracks
          .map(
            (t) =>
              `${t.spread[m.name]} / ${t.reporting_step[m.name]} = ${t.floors[m.name]}` +
              `${t.worst[m.name] ? ` (${t.worst[m.name]})` : ''}`,
          )
          .join(' | ')} |`,
    ),
    '',
  );
  return lines.join('\n');
}

/** Whether the file's top-speed spread was taken over the sideways perturbations only. */
function sidewaysTop(file: NoiseFloorFile): boolean {
  const used = file.metric_perturbations.top_speed ?? [];
  return used.length > 0 && used.every((i) => file.perturbations[i]?.back_m === 0);
}
