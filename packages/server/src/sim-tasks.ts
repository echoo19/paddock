import {
  raceStatusOf,
  type RaceRequest,
  type RaceResult,
  type RaceStatus,
  type SimEngine,
  type Telemetry,
  type TimeTrialRequest,
} from '@gt3/shared';
import { writeJsonGz } from './util.js';

export type SimTask =
  | { op: 'timeTrial'; req: TimeTrialRequest; replayPath?: string }
  | { op: 'race'; req: RaceRequest; replayPath?: string }
  | { op: 'raceStatus'; req: RaceRequest & { stop_at_s: number } };

export interface TimeTrialOutput {
  telemetry: Telemetry;
  replay_written: boolean;
}

export interface RaceOutput {
  result: RaceResult;
  replay_written: boolean;
}

export interface RaceStatusOutput {
  status: RaceStatus;
}

export type SimTaskOutput = TimeTrialOutput | RaceOutput | RaceStatusOutput;

export function runTask(sim: SimEngine, task: SimTask): SimTaskOutput {
  if (task.op === 'raceStatus') return { status: raceStatusOf(sim, task.req) };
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
