/**
 * Untidy finishes (SIM_API.md "Finish rule", "DNF", "Track limits"): the last car retires a lap short,
 * the one before it (3+ cars) is flagged with 0 laps, the pole car takes a 5 s penalty.
 */
import { createHash } from 'node:crypto';
import type { RaceResult, RaceRequest, SimEngine } from '@gt3/shared';
import { createStubSim } from '@gt3/shared/stub-sim';

type Row = RaceResult['classification'][number];

export const BODY = { front_m: 2.65, rear_m: 2.35, width_m: 1.95 };

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

export function roughen(result: RaceResult): RaceResult {
  const n = result.grid.length;
  const laps = result.laps;
  const rows = result.classification.map((c): Row => {
    const row: Row = { ...c };
    delete row.gap_s;
    if (c.grid_position === n) {
      row.status = 'dnf';
      row.laps_completed = Math.max(0, laps - 1);
      row.total_time_s = row.laps_completed === 0 ? 0 : round3(c.total_time_s * 0.6);
      if (row.laps_completed === 0) delete row.best_lap_s;
    } else if (n >= 3 && c.grid_position === n - 1) {
      row.status = 'finished';
      row.laps_completed = 0;
      row.total_time_s = 0;
      delete row.best_lap_s;
    } else if (c.grid_position === 1) {
      row.penalty_s = 5;
      row.total_time_s = round3(c.total_time_s + 5);
    }
    return row;
  });
  rows.sort(
    (a, b) =>
      b.laps_completed - a.laps_completed ||
      a.total_time_s - b.total_time_s ||
      a.grid_position - b.grid_position,
  );
  const winner = rows[0] as Row;
  const classification = rows.map((r, i): Row => {
    const row: Row = { ...r, position: i + 1 };
    if (i > 0 && r.laps_completed === winner.laps_completed) {
      row.gap_s = round3(r.total_time_s - winner.total_time_s);
    }
    return row;
  });
  const resultHash = createHash('sha256')
    .update(`rough|${result.result_hash}|${JSON.stringify(classification)}`)
    .digest('hex');
  return { ...result, classification, result_hash: resultHash };
}

export default function createRoughRaceSim(): SimEngine {
  const stub = createStubSim();
  return {
    ...stub,
    runRace: ((req: RaceRequest) => {
      const out = stub.runRace(req);
      return {
        result: roughen(out.result),
        ...(out.replay
          ? { replay: { ...out.replay, cars: out.replay.cars.map((c) => ({ ...c, body: BODY })) } }
          : {}),
      };
    }) as SimEngine['runRace'],
  };
}
