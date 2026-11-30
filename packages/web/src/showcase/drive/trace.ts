/**
 * The instinct's trace in a driven race's replay (schemas/replay.schema.json `instinct`,
 * SIM_API.md "The instinct driver"): one sample per frame of the network's last hidden layer and its
 * three outputs, each an integer in -127..127; and the command in force from each call on. Pure
 * functions, read by the drive's panel.
 */
import type { Replay } from '@gt3/shared';

export type Command = 'push' | 'balanced' | 'save_tires' | 'defend';

export const COMMAND_LABEL: Record<Command, string> = {
  push: 'Push',
  balanced: 'Balanced',
  save_tires: 'Save the tires',
  defend: 'Defend',
};

export interface Trace {
  /** The instinct car's index in the replay's cars. */
  car: number;
  /** Units in the last hidden layer. */
  size: number;
  dt: number;
  frames: number;
  data: readonly number[];
  commands: readonly { t_s: number; command: Command }[];
}

export interface TraceSample {
  frame: number;
  /** Each unit, -1..1 by the layer's own range. */
  hidden: number[];
  /** -1..1, left negative. */
  steer: number;
  /** 0..1. */
  throttle: number;
  /** 0..1. */
  brake: number;
}

/** The replay's trace, or null for a replay without one. */
export function decodeTrace(r: Replay): Trace | null {
  const ins = (r as Replay & { instinct?: unknown }).instinct as
    | { car: number; layer_size: number; commands: Trace['commands']; trace: number[] }
    | undefined;
  if (!ins) return null;
  const frames = Math.floor(ins.trace.length / (ins.layer_size + 3));
  return {
    car: ins.car,
    size: ins.layer_size,
    dt: r.dt_s,
    frames,
    data: ins.trace,
    commands: ins.commands,
  };
}

/** The sample of the frame at replay time t (the frame the stage draws from), clamped to the race. */
export function sampleAt(tr: Trace, t: number): TraceSample {
  const frame = Math.min(tr.frames - 1, Math.max(0, Math.floor(t / tr.dt + 1e-9)));
  const w = tr.size + 3;
  const at = frame * w;
  const hidden: number[] = [];
  for (let i = 0; i < tr.size; i++) hidden.push((tr.data[at + i] ?? 0) / 127);
  return {
    frame,
    hidden,
    steer: (tr.data[at + tr.size] ?? 0) / 127,
    throttle: Math.max(0, (tr.data[at + tr.size + 1] ?? 0) / 127),
    brake: Math.max(0, (tr.data[at + tr.size + 2] ?? 0) / 127),
  };
}

/** The command in force at time t: the last change at or before it. */
export function commandAt(tr: Pick<Trace, 'commands'>, t: number): Command {
  let c: Command = 'balanced';
  for (const x of tr.commands) if (x.t_s <= t + 1e-9) c = x.command;
  return c;
}
