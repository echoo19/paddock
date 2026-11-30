/**
 * The lab bundle as the lab page reads it (SPEC "The driver lab", The lab bundle). Until the
 * server's `schemas/showcase-lab.schema.json` lands this is the page's own statement of the shape,
 * and `fixtures/lab-1/` is a stand-in bundle written to it (scripts/fixture-lab.ts). Every data file
 * is a script making one `__gt3Showcase.put(key, json)` call, as in the showcase bundle:
 *
 *   data/index.js            put('index', LabIndex)
 *   data/lab-<lab_id>.js     put('lab/<lab_id>', LabDoc)
 *   data/replay-<run_id>.js  put('replay/<run_id>', Replay)
 *
 * The training configuration is `schemas/lab-train-config.schema.json` (LabTrainConfig below
 * mirrors it until `pnpm codegen` writes it into @gt3/shared).
 */
import type { Design } from '@gt3/shared';

export type InputGroup = 'car_dynamics' | 'line' | 'profile' | 'landmarks' | 'cars' | 'tires';
export type Manner = 'push' | 'balanced' | 'save_tires' | 'defend';

/** schemas/lab-train-config.schema.json */
export interface LabTrainConfig {
  seed: number;
  hidden: number[];
  inputs: InputGroup[];
  iterations: number;
  runs: number;
  laps: number;
  training_cars: { reference: boolean; baselines: boolean; random_designs: number };
  tracks: { public: string[]; generated: number };
  race_share: number;
  race_cars?: { min: number; max: number };
  noise?: boolean;
  kicks?: boolean;
  manners: Record<Manner, number>;
  fit: { epochs: number; final_epochs: number; lr_start: number; lr_end: number; batch: number };
}

/** A network's shape: its hidden widths, the groups it reads, its weights and biases in all. */
export interface NetworkShape {
  hidden: number[];
  inputs: InputGroup[];
  parameters: number;
}

/** A count of runs: how many, how many took the flag, how many retired. */
export interface RunCount {
  n: number;
  finished: number;
  retired: number;
}

/** A gap against the standard driver on the same runs, in percent; the median over `n` runs. */
export interface GapFigure {
  median_pct: number | null;
  n: number;
}

/** The figures of one set of runs (the scoring set, or the public tracks reported apart). */
export interface SetFigures {
  races: RunCount;
  solos: RunCount;
  race_gap: GapFigure;
  solo_gap: GapFigure;
  excursions: number;
  incidents: number;
}

export type RowState = 'scored' | 'not_submitted';

/** A row of the lab leaderboard: an entry, or the committed instinct's reference row. */
export interface LabRow {
  kind: 'entry' | 'reference';
  /** Null for the reference row. */
  lab_id: string | null;
  model: string;
  harness: string;
  /** Rank among the entries, 1 first; null for the reference row and an entry not submitted. */
  rank: number | null;
  state: RowState;
  /** data/lab-<id>.js; null for the reference row. */
  document: string | null;
  network: NetworkShape | null;
  scoring: SetFigures | null;
  public: SetFigures | null;
}

export interface ScoringTrack {
  track_id: string;
  name: string;
  kind: string;
  /** `scoring`: drawn from the installation's secret, revealed in the bundle. `public`: the public tracks. */
  set: 'scoring' | 'public';
  length_m: number;
}

export interface LabIndex {
  format: 'gt3-showcase-lab-1';
  /** Stand-in data written by hand around simulated races (the fixture), not a real lab. */
  demonstration: boolean;
  sim_version: string;
  ruleset: string;
  /** Every lab's budget in training laps, and its practices. */
  budget_laps: number;
  practices: number;
  scoring: {
    solo_laps: number;
    race_laps: number;
    /** The cars ahead on the grid of a scored race, in grid order. */
    field: { car_id: string; name: string }[];
    designs: { design_id: string; name: string; design: Design }[];
    tracks: ScoringTrack[];
  };
  /** The entries in rank order, the not submitted last. */
  rows: LabRow[];
  reference: LabRow;
}

export interface ProgressLine {
  iteration: number;
  laps_used: number;
  /** The fit's loss after the iteration. */
  loss: number;
  rollout: {
    runs: number;
    finished: number;
    excursions: number;
    /** Time against the teacher on the same runs, percent; null when no run finished. */
    gap_pct: number | null;
  };
}

export interface LabJob {
  job_id: string;
  /** 1-based, in the order started. */
  n: number;
  config: LabTrainConfig;
  note: string | null;
  state: 'finished' | 'failed' | 'stopped';
  laps_charged: number;
  /** A failed or stopped job's laps come back to the budget. */
  refunded: boolean;
  started_at: string;
  ended_at: string;
  error: { code: string; message: string } | null;
  progress: ProgressLine[];
  network: NetworkShape | null;
}

export interface RunFigures {
  total_time_s: number | null;
  best_lap_s: number | null;
  laps: number;
  finished: boolean;
  position: number | null;
  excursions: number;
  incidents: number;
}

export interface LabPractice {
  n: number;
  job_id: string;
  track_id: string;
  /** A baseline entry's id or `reference`. */
  design: string;
  kind: 'solo' | 'race';
  network: RunFigures;
  standard: RunFigures;
}

/** Per track: the network's runs against the standard driver's and against the reference row's. */
export interface TrackFigures {
  track_id: string;
  set: 'scoring' | 'public';
  solo: RunCount & { gap: GapFigure; vs_reference_pct: number | null };
  race: RunCount & { gap: GapFigure; vs_reference_pct: number | null };
  excursions: number;
  incidents: number;
}

/** A scored race kept with its replay, and the standard driver's race of the same field and seed. */
export interface ScoredRace {
  run_id: string;
  track_id: string;
  design_id: string;
  seed: number;
  file: string;
  /** The network's car in the replay. */
  car: number;
  finished: boolean;
  position: number | null;
  gap_pct: number | null;
  ghost: { run_id: string; file: string; car: number };
}

/** One step of the lab agent's record: a call or an item of its transcript, in order. */
export interface LabStep {
  i: number;
  kind: 'call' | 'outside_call' | 'message' | 'reasoning' | 'plan' | 'harness_error' | 'merged_text';
  source: 'both' | 'server' | 'transcript';
  call_id: string | null;
  at: string | null;
  run: number | null;
  tool?: string;
  ok?: boolean;
  error?: { code: string; message: string };
  args?: unknown;
  args_cut?: boolean;
  args_bytes?: number;
  result?: unknown;
  result_cut?: boolean;
  result_bytes?: number;
  text?: string;
  text_cut?: boolean;
  chars?: number;
}

export interface LabDoc {
  format: 'gt3-showcase-lab-entry-1';
  lab_id: string;
  model: string;
  harness: string;
  seed: number;
  created_at: string;
  joined_at: string | null;
  closed_at: string;
  deadline_at: string;
  closed_by: 'submission' | 'deadline';
  budget_laps: number;
  laps_used: number;
  practices_allowed: number;
  jobs: LabJob[];
  practices: LabPractice[];
  submission: { job_id: string; note: string | null; at: string } | null;
  score: { tracks: TrackFigures[]; races: ScoredRace[] } | null;
  steps: LabStep[];
  transcript: { runs: number } | null;
}
