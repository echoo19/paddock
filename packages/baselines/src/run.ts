/**
 * One time trial, reduced to what scoring and the build history need. Shared
 * by the in-thread evaluator and the worker threads, so both produce the same
 * object from the same simulator output.
 */
import type { Design, Ruleset, SimEngine, Track } from '@paddock/shared';

export interface RunResult {
  status: 'finished' | 'dnf';
  total_time_s: number;
  laps_completed: number;
  best_lap_s?: number;
  lap_times_s: number[];
  top_speed_kph: number;
  /** Mean of the four tire wears at the end of the run, 0..1. */
  tire_wear: number;
  /** The most worn of the four tires at the end of the run, 0..1. */
  tire_wear_max: number;
  penalty_s?: number;
}

export function runOnce(
  sim: SimEngine,
  design: Design,
  ruleset: Ruleset,
  track: Track,
  laps: number,
  seed: number,
): RunResult {
  const { telemetry: t } = sim.runTimeTrial({
    design,
    ruleset,
    track,
    laps,
    seed,
    record_replay: false,
  });
  const w = t.tire_wear;
  const out: RunResult = {
    status: t.status === 'finished' ? 'finished' : 'dnf',
    total_time_s: t.total_time_s,
    laps_completed: t.laps_completed,
    lap_times_s: t.laps.map((l) => l.time_s),
    top_speed_kph: t.top_speed_kph,
    tire_wear: Math.round(((w.fl + w.fr + w.rl + w.rr) / 4) * 1e4) / 1e4,
    tire_wear_max: Math.round(Math.max(w.fl, w.fr, w.rl, w.rr) * 1e4) / 1e4,
  };
  if (t.best_lap_s !== undefined) out.best_lap_s = t.best_lap_s;
  if (t.penalty_s) out.penalty_s = t.penalty_s;
  return out;
}

/** The benchmark's score for one run: a DNF counts as the full time limit, never its short total. */
export function scoredTime(r: RunResult, laps: number, dnfSecondsPerLap: number): number {
  return r.status === 'finished' ? r.total_time_s : laps * dnfSecondsPerLap;
}
