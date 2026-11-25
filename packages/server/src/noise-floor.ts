/**
 * The rationale audit's noise floors: the smallest effect that counts, per
 * metric. Measured by running the reference car on every public track with a
 * fixed set of small start-position perturbations (the simulator's
 * `start_offset`) and taking the spread of each metric. The values are pinned
 * to the simulator version and the ruleset content hash; a server whose
 * pinned floors do not match what it runs fails its audits with that reason
 * instead of judging with the wrong floor.
 */
import {
  AUDIT_METRICS,
  BRAKE_THRESHOLD_PCT,
  PADDOCK_STANDARD_V1,
  SimError,
  readMetric,
  type AuditMetric,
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

export const NOISE_FLOOR_FORMAT = 'paddock-noise-floor-1';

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
  'source scripts/env.sh && pnpm build && node packages/cli/dist/bin.js audit noise-floor';

/**
 * Which perturbations each metric's spread is taken over. `back_m` starts the
 * car further back, which adds a fixed distance to lap 1 and to the run: a
 * bias, not noise. Every best-lap metric, and top speed, never sees lap 1
 * (the best lap is always a flying lap; this is checked), so they use every
 * perturbation. Tire wear is the end of the whole run, which a longer lap 1
 * would wear more, so it uses only the sideways perturbations (back_m 0).
 */
export function perturbationsFor(
  metric: AuditMetric,
  all: readonly Required<StartOffset>[],
): Required<StartOffset>[] {
  return metric === 'tire_wear' ? all.filter((p) => p.back_m === 0) : [...all];
}

export interface TrackFloors {
  track_id: string;
  track_hash: string;
  floors: NoiseFloors;
  /** For scoped metrics: the sector or corner with the largest spread. */
  worst: Partial<Record<AuditMetric, string>>;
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
  metric_perturbations: Record<AuditMetric, number[]>;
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
  /** sha256 of the canonical file: part of an audit's freshness check. */
  hash: string;
}

const METRIC_NAMES = AUDIT_METRICS.map((m) => m.name);

function isFloors(v: unknown): v is NoiseFloors {
  return (
    isRecord(v) &&
    METRIC_NAMES.every((m) => typeof v[m] === 'number' && Number.isFinite(v[m]) && v[m] >= 0)
  );
}

/**
 * Reads the floors file and checks its pins against the running simulator,
 * ruleset, and protocol. Anything but `ok` means audits fail with `message`.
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
      message: `No audit noise-floor file at ${path}, so no claim can be judged. ${regen}`,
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
      message: `The audit noise-floor file ${path} is not JSON: ${errorMessage(err)}. ${regen}`,
    };
  }
  const hash = sha256Hex(canonicalJson(raw));
  if (
    !isRecord(raw) ||
    raw.format !== NOISE_FLOOR_FORMAT ||
    !isFloors(raw.floors) ||
    typeof raw.placeholder !== 'boolean'
  ) {
    return {
      status: 'invalid',
      path,
      hash,
      message: `The audit noise-floor file ${path} is not a ${NOISE_FLOOR_FORMAT} file. ${regen}`,
    };
  }
  const file = raw as unknown as NoiseFloorFile;
  if (file.placeholder) {
    return {
      status: 'placeholder',
      path,
      hash,
      file,
      message:
        `The audit noise floors in ${path} are placeholders, not measurements, so no claim is judged with them. ` +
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
        `The audit noise floors in ${path} were measured for ${wrong.join(', ')}. Judging with them would use ` +
        `the wrong floor, so audits fail until they are measured again. ${regen}`,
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
  const tracks: TrackFloors[] = [];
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
      // Top speed must come from the flying laps too, or lap 1's longer run-up would reach its floor.
      const flyingTop = Math.max(...t.laps.filter((l) => l.lap > 1).map((l) => l.top_speed_kph));
      if (t.laps.length > 1 && t.top_speed_kph > flyingTop) {
        throw new NoiseFloorError(
          `The reference car's top speed on ${lt.track.id} with start_offset ${JSON.stringify(perturbations[i])} ` +
            `is reached on lap 1, which the offset lengthens; the top-speed floor would measure that bias.`,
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
    const corners = lt.geometry.corners;
    const floors = { ...ZERO };
    const worst: TrackFloors['worst'] = {};
    for (const m of AUDIT_METRICS) {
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
        const used = new Set(perturbationsFor(m.name, perturbations));
        for (const [i, t] of runs.entries()) {
          if (!used.has(perturbations[i] as Required<StartOffset>)) continue;
          // A corner with no braking zone reads as 0 m, as in the audit.
          const r = readMetric(t, m.name, scope, corners);
          if (r.ok) values.push(r.value);
        }
        // A scope missing from some runs (an incomplete traversal) is measured over the runs that have it.
        const s = ceil6(spread(values));
        if (s > floors[m.name] || (label !== '' && worst[m.name] === undefined)) {
          floors[m.name] = s;
          if (label) worst[m.name] = label;
        }
      }
    }
    tracks.push({ track_id: lt.track.id, track_hash: lt.hash, floors, worst });
  }
  const floors = { ...ZERO };
  for (const m of METRIC_NAMES) floors[m] = Math.max(...tracks.map((t) => t.floors[m]));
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
        const used = new Set(perturbationsFor(m, perturbations));
        return [m, perturbations.flatMap((p, i) => (used.has(p) ? [i] : []))];
      }),
    ) as Record<AuditMetric, number[]>,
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

/** artifacts/audit-noise-floor.md: method, perturbations, and every number. */
export function noiseFloorReport(file: NoiseFloorFile): string {
  const lines: string[] = [];
  lines.push('# Rationale audit noise floors', '');
  if (file.placeholder) {
    lines.push(
      '**These are placeholder values, not measurements.** A server refuses to judge claims with them.',
      '',
    );
  }
  lines.push(
    `Simulator ${file.sim_version ?? '(none)'}, ruleset ${file.ruleset} (content hash ${file.ruleset_hash ?? '(none)'}), ` +
      `${file.laps}-lap time trials with seed ${file.seed}, the benchmark protocol's.`,
    '',
    `Generated by \`${NOISE_FLOOR_COMMAND}\`. The values file the server reads is ` +
      '`packages/server/audit/noise-floor.json`; it is pinned to the simulator version and ruleset content hash ' +
      'above, and a server running anything else fails its audits with that reason rather than judging with the ' +
      'wrong floor.',
    '',
    '## Method',
    '',
    `The reference car${file.reference ? ` (${file.reference.name}, design hash ${file.reference.design_hash.slice(0, 12)})` : ''} ` +
      `runs every public track once per start-position perturbation below, using the simulator's \`start_offset\` ` +
      '(how far behind its normal start the car begins, and how far to the side). Nothing else changes. For each ' +
      'metric the spread is the largest value minus the smallest over the perturbed runs. For a metric measured per ' +
      "sector or per corner, the spread is taken for every sector or corner and the largest is kept. A track's " +
      'floor is that spread, rounded up at the sixth decimal; the floor the audit applies is the largest over the ' +
      'tracks.',
    '',
    'An effect counts only when its size is larger than the floor: an effect equal to or under it is `no_effect`.',
    '',
    `Braking distance uses the audit's rule (a trace sample brakes at ${file.brake_threshold_pct}% brake or more; the ` +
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
      'later) in every perturbed run, and `top_speed` is checked to be reached on a flying lap, so these use every ' +
      'perturbation. `tire_wear` is the wear at the end of the run, which the longer lap 1 would add to, so it uses ' +
      'only the sideways perturbations (`back_m` 0).',
    '',
    '| metric | perturbations used |',
    '| --- | --- |',
    ...AUDIT_METRICS.map(
      (m) =>
        `| \`${m.name}\` | ${(file.metric_perturbations[m.name] ?? []).join(', ') || '(none)'} |`,
    ),
    '',
    '## Floors',
    '',
    `| metric | unit | floor | ${file.tracks.map((t) => t.track_id).join(' | ')} |`,
    `| --- | --- | ---: | ${file.tracks.map(() => '---:').join(' | ')} |`,
    ...AUDIT_METRICS.map(
      (m) =>
        `| \`${m.name}\` | ${UNITS[m.unit] ?? m.unit} | ${file.floors[m.name]} | ` +
        `${file.tracks.map((t) => `${t.floors[m.name]}${t.worst[m.name] ? ` (${t.worst[m.name]})` : ''}`).join(' | ')} |`,
    ),
    '',
  );
  return lines.join('\n');
}
