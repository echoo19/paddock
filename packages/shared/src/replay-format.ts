/**
 * Constants for reading and writing `paddock-replay-1` frames. Frames are flat
 * integer arrays: frames[car][frame * REPLAY_CHANNELS.length + channel].
 */
import type { Replay } from './generated/types.js';

export const REPLAY_FORMAT = 'paddock-replay-1' as const;

export const REPLAY_CHANNELS = [
  'x_cm',
  'y_cm',
  'heading_mrad',
  'speed_cms',
  'steer_mrad',
  'throttle_pct',
  'brake_pct',
  'gear',
  'lap',
  's_cm',
  'wear_permille',
  'flags',
] as const satisfies Replay['channels'];

export type ReplayChannel = (typeof REPLAY_CHANNELS)[number];

/** Index of each channel within a frame. */
export const CH = Object.fromEntries(REPLAY_CHANNELS.map((c, i) => [c, i])) as {
  readonly [K in ReplayChannel]: number;
};

/** Bits of the `flags` channel. */
export const FLAG = {
  lockup: 1 << 0,
  wheelspin: 1 << 1,
  offTrack: 1 << 2,
  contact: 1 << 3,
  slipstream: 1 << 4,
  sliding: 1 << 5,
  finished: 1 << 6,
  retired: 1 << 7,
  /** Bits 8-11: this tire is leaving a mark. */
  markFL: 1 << 8,
  markFR: 1 << 9,
  markRL: 1 << 10,
  markRR: 1 << 11,
} as const;

/** All four tire-mark bits. */
export const TIRE_MARKS = FLAG.markFL | FLAG.markFR | FLAG.markRL | FLAG.markRR;

/** Flags that are sticky across the sample interval: set if the condition held at any step since the previous frame. */
export const STICKY_FLAGS =
  FLAG.lockup |
  FLAG.wheelspin |
  FLAG.offTrack |
  FLAG.contact |
  FLAG.slipstream |
  FLAG.sliding |
  TIRE_MARKS;

/** Reads one channel of one frame for one car. */
export function frameValue(
  replay: Pick<Replay, 'frames' | 'channels'>,
  car: number,
  frame: number,
  channel: ReplayChannel,
): number {
  const data = replay.frames[car];
  const value = data?.[frame * replay.channels.length + CH[channel]];
  if (value === undefined) throw new RangeError(`no frame ${frame} for car ${car}`);
  return value;
}
