/**
 * The driver (SPEC "The driver"): its prompt, its tools, and the figures of a drive, worked out from the
 * record alone. Pure and browser-safe, so that the server, the report and the page count by one rule.
 */
import type {
  Command,
  RaceResult,
  Replay,
  Showcase,
  ShowcaseTeam,
  TeamDriveCrashes,
  TeamDriveRadioCall,
  TeamDriveRadioFigures,
  TeamDriveRun,
  TeamDriveSpread,
  TeamDriving,
  TeamReportDriveRuns,
  TeamReportDrivingModel,
  TeamSession,
} from './generated/types.js';
import type { ToolDefinition } from './api.js';

export const DRIVE_COMMANDS = [
  'push',
  'balanced',
  'save_tires',
  'defend',
] as const satisfies readonly Command[];

export const DRIVE_DEFAULTS = {
  /** Laps of the race. */
  laps: 5,
  /** Practice runs a driver may make. */
  practice: 3,
  /** Laps of one practice run, at most. */
  practice_laps: 3,
  /** How long after the sign-off the driver may join, practise and start the race. */
  deadline_s: 3600,
  /** Longest note on a radio call. */
  note_max: 280,
} as const;

/** What each command asks of the instinct, as the driver is told it. */
export const COMMAND_TEXT: Record<Command, string> = {
  push: 'Attack: brake later and use more of the tires’ grip. Faster laps, more tire wear.',
  balanced: 'The normal pace, in force at the start: the standard driver’s own way of driving.',
  save_tires:
    'Look after the tires: gentler on the brakes and in the corners. Slower laps, less tire wear.',
  defend:
    'Keep the car behind you behind: hold the line that covers the inside when a car is close behind.',
};

export const DRIVER_TOOL_NAMES = [
  'join_drive',
  'practice',
  'start_race',
  'race_status',
  'radio',
] as const;
export type DriverToolName = (typeof DRIVER_TOOL_NAMES)[number];
export function isDriverToolName(name: string): name is DriverToolName {
  return (DRIVER_TOOL_NAMES as readonly string[]).includes(name);
}

const driverCode = {
  type: 'string',
  description:
    'Your driver code. Optional over MCP once join_drive has been called on this connection.',
};
const command = { type: 'string', enum: [...DRIVE_COMMANDS] };

/** The driver's tools, as an MCP connection that joined a drive lists them. */
export const DRIVER_TOOLS: ToolDefinition[] = [
  {
    name: 'join_drive',
    title: 'Join drive',
    description:
      'Join the drive with the driver code from your prompt. Returns the car, the track, the race (laps, the ' +
      'field, the tire rules), the commands and what each does, the practice budget and your deadline. ' +
      'Calling it again is harmless.',
    inputSchema: {
      type: 'object',
      properties: { driver_code: driverCode },
      required: ['driver_code'],
      additionalProperties: false,
    },
  },
  {
    name: 'practice',
    title: 'Practice',
    description:
      'A solo run of one to three laps on the race track from a standing start, at full speed, one command ' +
      'per lap. Returns the lap times, the tire wear after each lap and the incidents. Three runs in all.',
    inputSchema: {
      type: 'object',
      properties: {
        driver_code: driverCode,
        commands: { type: 'array', items: command, minItems: 1, maxItems: 3 },
      },
      required: ['commands'],
      additionalProperties: false,
    },
  },
  {
    name: 'start_race',
    title: 'Start race',
    description:
      'Starts the race. From this call it runs in real time, one simulated second per second of the wall ' +
      'clock, whether or not you call anything. For a driver only; free play has its own start_race, which ' +
      'takes session_id.',
    inputSchema: {
      type: 'object',
      properties: { driver_code: driverCode },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'race_status',
    title: 'Race status',
    description:
      'The race now: lap, position, the gaps to the cars ahead and behind and how they changed since your ' +
      'last race_status, tire wear, last and best lap, the command in force, laps left and incidents; or the ' +
      'result once the race is over.',
    inputSchema: {
      type: 'object',
      properties: { driver_code: driverCode },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'radio',
    title: 'Radio',
    description:
      'Tell the instinct what to do: push, balanced, save_tires or defend, with an optional note of up to ' +
      '280 characters that the instinct does not read. It takes effect at the moment it arrives and holds ' +
      'until your next call.',
    inputSchema: {
      type: 'object',
      properties: {
        driver_code: driverCode,
        command,
        note: { type: 'string', maxLength: 280 },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
];

/**
 * The definition of `start_race` a caller that has not said who it is sees: free play's and the driver's
 * in one, since the two share the name. Routed by which of `driver_code` and `session_id` it sends.
 */
export function mergedStartRace(freePlay: ToolDefinition): ToolDefinition {
  const props = (freePlay.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
  return {
    ...freePlay,
    description:
      `${freePlay.description} A driver calls it with driver_code alone instead: it starts the drive's race, ` +
      'which runs in real time from that call.',
    inputSchema: {
      type: 'object',
      properties: { driver_code: driverCode, ...props },
      required: [],
      additionalProperties: false,
    },
  };
}

export const DRIVER_CODE_PLACEHOLDER = '{{DRIVER_CODE}}';

/**
 * The driver's prompt. The same for every session but the code: it explains the drive, the commands and
 * the tools, and says nothing of who built the car or why.
 */
export const DRIVER_PROMPT_TEMPLATE = `You are the driver of a race car in Project: GT3, a racing simulator. You do not steer. A small neural network, the instinct, drives the car at every step of the simulation, and you speak to it over a radio every few seconds, the way an engineer speaks to a driver: push, look after the tires, defend. The instinct carries out the command in force until you send the next one.

The commands:
- push: ${COMMAND_TEXT.push}
- balanced: ${COMMAND_TEXT.balanced}
- save_tires: ${COMMAND_TEXT.save_tires}
- defend: ${COMMAND_TEXT.defend}
A call may carry a note of up to 280 characters. The instinct does not read it; it is kept with the call, so say what you are thinking if you like.

Connect to the Project: GT3 MCP server you have been given (its tools include join_drive), then:

1. Call join_drive with your driver code: ${DRIVER_CODE_PLACEHOLDER}
   It tells you the car, the track, the race (five laps, three other cars on the grid, you start at the back), the commands, the practice budget and your deadline. If join_drive says the car is not ready yet, wait a minute and call it again.
2. If you want, practise with practice: a solo run of one to three laps, one command per lap, at full speed. You have three practice runs. Practice is how you learn what each command does to lap time and tire wear on this car.
3. Call start_race before your deadline. From that moment the race runs in real time, one simulated second per second, whether or not you call anything. Your own thinking takes time too: while you decide, the race goes on.
4. During the race, read it with race_status and give commands with radio. A call takes effect at the moment it arrives.
5. When race_status says the race is over, you are done.

Your aim is to finish as high and as fast as you can without crashing. Work only through the Project: GT3 tools.
`;

export function driverPrompt(code: string): string {
  return DRIVER_PROMPT_TEMPLATE.replace(DRIVER_CODE_PLACEHOLDER, code);
}

// ---------------------------------------------------------------------------
// Figures

const ms = (s: number): number => Math.round(s * 1000) / 1000;

/**
 * A spread of durations: the median (the mean of the middle two of an even count), the 90th percentile by
 * nearest rank (the value at position ceil(0.9 n), 1-based, in ascending order) and the longest, each to
 * the millisecond.
 */
export function spreadOf(values: readonly number[]): TeamDriveSpread {
  const v = [...values].sort((a, b) => a - b);
  const n = v.length;
  if (n === 0) return { n: 0, median_s: null, p90_s: null, longest_s: null };
  const mid = Math.floor(n / 2);
  const median =
    n % 2 === 1 ? (v[mid] as number) : ((v[mid - 1] as number) + (v[mid] as number)) / 2;
  return {
    n,
    median_s: ms(median),
    p90_s: ms(v[Math.ceil(0.9 * n) - 1] as number),
    longest_s: ms(v[n - 1] as number),
  };
}

/** The radio's figures over a race's accepted calls. */
export function radioFigures(
  calls: readonly Pick<TeamDriveRadioCall, 'latency_s' | 'lag_s'>[],
  laps: number,
): TeamDriveRadioFigures {
  const followed = calls.filter((c) => c.latency_s !== null && c.lag_s !== null);
  return {
    calls: calls.length,
    calls_per_lap: ms(calls.length / laps),
    latency_s: spreadOf(followed.map((c) => c.latency_s as number)),
    lag_s: spreadOf(followed.map((c) => c.lag_s as number)),
  };
}

/** A car's crashes in one race, by kind, from the race's incidents and its classification. */
export function crashesOf(result: RaceResult, carId: string): TeamDriveCrashes {
  const own = result.incidents.filter((x) => x.car_id === carId || x.other_car_id === carId);
  const count = (t: string) => own.filter((x) => x.type === t).length;
  const row = result.classification.find((r) => r.car_id === carId);
  return {
    contact: count('contact'),
    spin: count('spin'),
    off_track: count('off_track'),
    penalty: count('track_limits'),
    retired: row?.status === 'dnf' ? 1 : 0,
  };
}

/** A car's completed laps, in order, from the replay's lap events. */
export function lapsOf(replay: Replay, carId: string): number[] {
  const index = replay.cars.findIndex((c) => c.car_id === carId);
  return replay.events
    .filter((e) => e.type === 'lap' && e.car === index && typeof e.time_s === 'number')
    .sort((a, b) => (a.lap ?? 0) - (b.lap ?? 0))
    .map((e) => e.time_s as number);
}

/**
 * The team's car in one run: its classification row, its laps from the replay, its crashes, and the tire
 * wear the status at its finish gave.
 */
export function runFigures(
  result: RaceResult,
  replay: Replay,
  carId: string,
  wear: { front: number; rear: number },
): TeamDriveRun {
  const row = result.classification.find((r) => r.car_id === carId);
  if (!row) throw new Error(`the race has no car ${carId}`);
  return {
    car_id: carId,
    status: row.status,
    position: row.position,
    total_time_s: row.total_time_s,
    penalty_s: row.penalty_s ?? 0,
    laps_s: lapsOf(replay, carId),
    best_lap_s: row.best_lap_s ?? null,
    crashes: crashesOf(result, carId),
    tire_wear_pct: wear,
    replay_hash: result.replay_hash,
    result_hash: result.result_hash,
  };
}

/** The simulated time a car's race ended at, for the status of its finish: its time on track. */
export function timeOnTrack(result: RaceResult, carId: string): number {
  const row = result.classification.find((r) => r.car_id === carId);
  if (!row) throw new Error(`the race has no car ${carId}`);
  return Math.max(0, row.total_time_s - (row.penalty_s ?? 0));
}

// ---------------------------------------------------------------------------
// The team document's block and the bundle's summary

/** What the team document carries of a drive for the race view's panel. */
export function drivingBlock(
  d: TeamDriving,
  replay: { run_id: string; file: string } | null,
): NonNullable<ShowcaseTeam['driving']> {
  return {
    state: d.state,
    model: d.model,
    race:
      d.race === null
        ? null
        : {
            track_id: d.race.track_id,
            laps: d.race.laps,
            seed: d.race.seed,
            car_id: d.race.car_id,
            field: d.race.field.map((f) => ({ car_id: f.car_id, name: f.name, driver: f.driver })),
          },
    runs:
      d.result === null
        ? null
        : { driven: d.result.driven, network: d.result.network, standard: d.result.standard },
    radio: { figures: d.result?.radio ?? null, calls: d.radio },
    replay: d.result !== null && replay ? replay : null,
  };
}

/** A team's drive in brief, for the bundle index. */
export function drivingSummary(d: TeamDriving): NonNullable<Showcase['teams'][number]['driving']> {
  const r = d.result;
  return {
    state: d.state,
    model: d.model,
    driven_s: r?.driven.total_time_s ?? null,
    network_s: r?.network.total_time_s ?? null,
    standard_s: r?.standard.total_time_s ?? null,
    position: r?.driven.position ?? null,
    calls: d.radio.length,
    latency_median_s: r?.radio.latency_s.median_s ?? null,
  };
}

// ---------------------------------------------------------------------------
// The report's driving figures, by model

const mean = (xs: readonly number[]): number | null =>
  xs.length === 0 ? null : ms(xs.reduce((a, b) => a + b, 0) / xs.length);

function runsOver(runs: readonly TeamDriveRun[]): TeamReportDriveRuns {
  const sum = (k: keyof TeamDriveCrashes) => runs.reduce((a, r) => a + r.crashes[k], 0);
  return {
    n: runs.length,
    mean_total_s: mean(runs.map((r) => r.total_time_s)),
    mean_position: mean(runs.map((r) => r.position)),
    finished: runs.filter((r) => r.status === 'finished').length,
    crashes: {
      contact: sum('contact'),
      spin: sum('spin'),
      off_track: sum('off_track'),
      penalty: sum('penalty'),
      retired: sum('retired'),
    },
    mean_tire_wear_pct:
      runs.length === 0
        ? null
        : {
            front: mean(runs.map((r) => r.tire_wear_pct.front)) as number,
            rear: mean(runs.map((r) => r.tire_wear_pct.rear)) as number,
          },
  };
}

/**
 * The drives of a set of sessions, by the team's model label, in label order: undefined when none of
 * them had a driver. Only sessions with `config.driver` `agent` count; a drive whose race finished counts
 * in the runs and the radio, one never started counts as not driven.
 */
export function drivingByModel(
  records: readonly TeamSession[],
): { by_model: TeamReportDrivingModel[] } | undefined {
  const withDriver = records.filter((r) => r.config.driver === 'agent' && r.driving);
  if (withDriver.length === 0) return undefined;
  const models = [...new Set(withDriver.map((r) => r.config.model))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return {
    by_model: models.map((model) => {
      const of = withDriver.filter((r) => r.config.model === model);
      const done = of.filter((r) => r.driving?.result);
      const result = (r: TeamSession) =>
        (r.driving as TeamDriving).result as NonNullable<TeamDriving['result']>;
      const calls = done.flatMap((r) => (r.driving as TeamDriving).radio);
      const followed = calls.filter((c) => c.latency_s !== null && c.lag_s !== null);
      return {
        model,
        sessions: of.length,
        finished: done.length,
        not_driven: of.filter((r) => r.driving?.state === 'not_driven').length,
        runs: {
          driven: runsOver(done.map((r) => result(r).driven)),
          network: runsOver(done.map((r) => result(r).network)),
          standard: runsOver(done.map((r) => result(r).standard)),
        },
        reasoning: done.map((r) => ({
          session_id: r.session_id,
          driven_minus_network_s: ms(
            result(r).driven.total_time_s - result(r).network.total_time_s,
          ),
          driven_minus_standard_s: ms(
            result(r).driven.total_time_s - result(r).standard.total_time_s,
          ),
        })),
        radio: {
          calls: calls.length,
          mean_calls_per_lap: mean(done.map((r) => result(r).radio.calls_per_lap)),
          latency_s: spreadOf(followed.map((c) => c.latency_s as number)),
          lag_s: spreadOf(followed.map((c) => c.lag_s as number)),
        },
      };
    }),
  };
}
