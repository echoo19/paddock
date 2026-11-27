import type { Design, Ruleset, Track } from '@paddock/shared';
import type { WasmPool } from '../support/wasm-pool.mjs';

export const ruleset: Ruleset;
export const schemaReference: Design;
export const BALANCE_PATH: string;
export const REPORT_PATH: string;

export interface TrackScore {
  track_id: string;
  held_out: boolean;
  scored_s: number;
  status: string;
}
export interface Winner {
  objective: string;
  name: string;
  design: Design;
  cost: number;
  mass_kg: number;
  total_s: number;
  protocol: TrackScore[];
}
export interface StoredSweepRow {
  name: string;
  parameter: string;
  values: (number | string)[];
  times: { track_id: string; scored_s: number[] }[];
  change: { track_id: string; pct: number }[];
  max: { track_id: string; pct: number };
}
export interface BalanceData {
  format: string;
  sim_version: string;
  ruleset_id: string;
  ruleset_hash: string;
  protocol: {
    laps: number;
    seed: number;
    tracks: { id: string; kind: string; held_out: boolean; hash: string }[];
  };
  candidates: { name: string; design: Design; protocol: TrackScore[] }[];
  winners: Record<'tight' | 'mixed' | 'fast' | 'public' | 'protocol', Winner>;
  random: {
    seed: number;
    sample_size: number;
    chosen_index: number;
    chosen_design: Design;
    dnf_runs: number;
    spread: { track_id: string; p5: number; p50: number; p95: number; spread_pct: number }[];
  };
  reference: { design: Design; cost: number; mass_kg: number };
  sensitivity: { base: Design; rows: StoredSweepRow[] };
  baselines: Record<'reference' | 'random' | 'optimizer_20' | 'optimizer_unlimited', TrackScore[]>;
}
export function loadBalance(): BalanceData;

export const SCORE_LAPS: number;
export const SCORE_SEED: number;
export const DNF_SCORE_S: number;
export const HELD_OUT_SEEDS: number[];
export const MIN_DIFFERING_PARAMETERS: number;
export const ALIVE_PCT: number;
export const MIN_RANDOM_SPREAD_PCT: number;
export const MAX_REFERENCE_GAP_PCT: number;
export const RANGE_FRACTION: number;

export function contentHash(value: unknown): string;
export function protocolTracks(pool: WasmPool): Promise<Track[]>;

export interface Score {
  scored_s: number;
  status: string;
  total_time_s: number;
  penalty_s: number;
  best_lap_s?: number;
  theoretical_lap_s: number;
  top_speed_kph: number;
  lap_times_s: number[];
  lap_penalties_s: number[];
  peak: { lateral_g: number; braking_g: number; accel_g: number };
  excursions: number;
}
export function score(pool: WasmPool, design: Design, track: Track, laps?: number): Promise<Score>;

export interface Parameter {
  name: string;
  kind: 'continuous' | 'ordered' | 'choice' | 'gearing';
  limit?: [number, number];
  scale?: (number | string)[];
  get: (d: Design) => number | string;
}
export const PARAMETERS: Parameter[];
export function differs(p: Parameter, a: Design, b: Design): boolean;
export function boundOf(p: Parameter, d: Design): string | null;

export interface SweepRow {
  parameter: string;
  name: string;
  labels: string[];
  refused: number;
  tracks: { track_id: string; times: number[]; dnf: number; change_pct: number; best: string }[];
  largest_pct: number;
}
export function sweepsOf(base: Design): {
  parameter: string;
  name: string;
  points: { label: string; design: Design }[];
  refused: number;
}[];
export function runSweeps(pool: WasmPool, base: Design, tracks: Track[]): Promise<SweepRow[]>;
export function aliveness(
  rows: SweepRow[],
): { parameter: string; largest_pct: number; alive: boolean }[];
export function dragLimitedKph(design: Design): number;
export function gripLimitG(design: Design): { grip_g: number; drag_g: number };
