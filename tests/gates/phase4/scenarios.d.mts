import type { Design, RaceResult, Ruleset, Track } from '@paddock/shared';
import type { WasmPool } from '../support/wasm-pool.mjs';

export const RACE_LAPS: number;
export const FIELD_SIZE: number;
export const SEEDS: number;
export const TARGET_GAP_PCT: number;
export const GAP_TOLERANCE_PCT: number;
export const ruleset: Ruleset;
export const reference: Design;
export function publicWinner(): Design;
export function baselineDesigns(): { name: string; design: Design }[];

export interface Family {
  about: string;
  pair: (t: number) => { fast: Design; field: Design };
  range: [number, number];
}
export const CASES: Record<'grip' | 'power' | 'aero' | 'winner', Family>;

export interface Solo {
  pace_s: number;
  best_lap_s: number;
  top_speed_kph: number;
  theoretical_lap_s: number;
  lap_times_s: number[];
}
export function soloPace(
  pool: WasmPool,
  design: Design,
  track: Track,
  laps?: number,
): Promise<Solo>;
export function gapPct(fieldPace: number, fastPace: number): number;

export interface Pair {
  /** Position along the family, null for a pair that was chosen, not tuned. */
  t: number | null;
  fast: Design;
  field: Design;
  fast_solo: Solo;
  field_solo: Solo;
  gap_pct: number;
  /** The same gap measured on the two cars' theoretical laps (the driver's plan). */
  plan_gap_pct: number;
}
export const PLAN_BLIND: { about: string; seed: number; designs: number };
export function planBlindPairs(pool: WasmPool, track: Track, target?: number): Promise<Pair[]>;
export function planBlindPair(pool: WasmPool, track: Track, target?: number): Promise<Pair>;
export function tunePair(
  pool: WasmPool,
  family: Family,
  track: Track,
  target?: number,
): Promise<Pair>;

export interface RaceCarInput {
  car_id: string;
  name: string;
  design: Design;
}
export function gridOf(field: Design | Design[], fast: Design, fastFirst?: boolean): RaceCarInput[];
export function raceRequest(
  cars: RaceCarInput[],
  track: Track,
  seed: number,
): {
  cars: RaceCarInput[];
  ruleset: Ruleset;
  track: Track;
  laps: number;
  seed: number;
  record_replay: boolean;
};

export interface RaceSummary {
  seed: number;
  result_hash: string;
  replay_hash: string;
  statuses: string[];
  laps: number[];
  winner_laps: number;
  dnf: number;
  contacts: number;
  track_limits: number;
  spins: number;
  off_track: number;
  penalty_s: number;
  last_flag_s: number;
  /** Per car, in classification order: id, grid, laps, time on track, best lap. */
  cars: [string, number, number, number, number | null][];
  watch?: {
    grid: number;
    position: number;
    status: string;
    laps: number;
    penalty_s: number;
    overtakes: number;
  };
}
export function summarize(result: RaceResult, watch?: string): RaceSummary;

export interface Tally {
  races: number;
  gained: number;
  gained_pct: number;
  positions: number[];
  mean_position: number;
  races_with_dnf: number;
  dnf_cars: number;
  watch_dnf: number;
  watch_penalised: number;
  contacts_per_race: number;
  track_limits_per_race: number;
  spins_per_race: number;
}
export function tally(rows: RaceSummary[]): Tally;
