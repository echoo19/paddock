/**
 * The expensive simulator work, shared by the worker threads and the inline
 * pool: run a time trial or a race, and write the replay compressed to disk.
 */
import type {
  RaceRequest,
  RaceResult,
  SimEngine,
  Telemetry,
  TimeTrialRequest,
} from '@paddock/shared';
import { writeJsonGz } from './util.js';

export type SimTask =
  | { op: 'timeTrial'; req: TimeTrialRequest; replayPath?: string }
  | { op: 'race'; req: RaceRequest; replayPath?: string };

export interface TimeTrialOutput {
  telemetry: Telemetry;
  replay_written: boolean;
}

export interface RaceOutput {
  result: RaceResult;
  replay_written: boolean;
}

export type SimTaskOutput = TimeTrialOutput | RaceOutput;

/** Runs one task synchronously on `sim`. Throws whatever the simulator throws. */
export function runTask(sim: SimEngine, task: SimTask): SimTaskOutput {
  const record = task.replayPath !== undefined;
  if (task.op === 'timeTrial') {
    const out = sim.runTimeTrial({ ...task.req, record_replay: record });
    if (record && out.replay) writeJsonGz(task.replayPath as string, out.replay);
    return { telemetry: out.telemetry, replay_written: record && out.replay !== undefined };
  }
  const out = sim.runRace({ ...task.req, record_replay: record });
  if (record && out.replay) writeJsonGz(task.replayPath as string, out.replay);
  return { result: out.result, replay_written: record && out.replay !== undefined };
}
