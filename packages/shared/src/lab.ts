// The driver lab: limits, prompt and tools, training config checks, and scoring figures.
import type {
  LabRun,
  LabScore,
  LabScoredRun,
  LabSummary,
  LabTrackFigures,
  LabTrainConfig,
  RaceResult,
  Replay,
  ShowcaseLabLayer,
  TeamDriveCrashes,
  Telemetry,
} from './generated/types.js';
import type { ToolDefinition } from './api.js';
import { schemas } from './generated/schemas.js';
import { validate } from './validate.js';
import { lapsOf } from './drive.js';

export const LAB_DEFAULTS = {
  /** About twice what the built-in instinct was trained on. */
  budget_laps: 4000,
  practice: 20,
  /** 180 minutes from the join. */
  deadline_s: 10_800,
  /** With `balanced` held. */
  solo_laps: 3,
  /** From the back of the grid. */
  race_laps: 5,
  note_max: 2000,
  parameters_max: 10_000,
  threads_max: 8,
} as const;

/** Baseline entries ahead of the network on the grid, pole first. */
export const LAB_FIELD_ROLES = ['optimizer_20', 'reference', 'random'] as const;

export type LabInputGroup = LabTrainConfig['inputs'][number];

/**
 * In the schema's enum order. Widths must match `feature_group` in
 * crates/sim-core/src/driver/instinct (78 features: 5 always in, 73 in groups).
 * The trainer's own count is authoritative; this only checks the cap before charging.
 */
export const LAB_INPUT_GROUPS: readonly { group: LabInputGroup; units: number; what: string }[] = [
  {
    group: 'car_dynamics',
    units: 18,
    what: 'Sideslip, yaw rate, accelerations, the grip each axle has and uses, lock and spin, wheels off the road, a shift in progress, the car’s place across the road and the room to the edge.',
  },
  {
    group: 'line',
    units: 8,
    what: 'The lateral and heading error against the planned racing line, and its curvature ahead as the steering it needs.',
  },
  {
    group: 'profile',
    units: 8,
    what: 'The planned speed and the acceleration it asks for ahead, as pedal travel too, and the braking envelope.',
  },
  {
    group: 'landmarks',
    units: 10,
    what: 'The next corner, braking zone and timing gate, which way the gate runs, and the heading against the track.',
  },
  {
    group: 'cars',
    units: 27,
    what: 'The nearest cars, two ahead and one behind: gap, lateral offset, speed difference, closing rate and the braking that would match them.',
  },
  { group: 'tires', units: 2, what: 'The tire wear.' },
];

export const LAB_ALWAYS_IN: readonly { group: 'speed' | 'command'; units: number; what: string }[] =
  [
    { group: 'speed', units: 1, what: 'The car’s own speed.' },
    {
      group: 'command',
      units: 4,
      what: 'The command in force, one of four (always balanced here).',
    },
  ];

const OUTPUTS = 3;

export function labInputUnits(inputs: readonly string[]): number {
  let n = LAB_ALWAYS_IN.reduce((a, g) => a + g.units, 0);
  for (const g of LAB_INPUT_GROUPS) if (inputs.includes(g.group)) n += g.units;
  return n;
}

/** Weights plus biases. */
export function labParameters(hidden: readonly number[], inputs: readonly string[]): number {
  const widths = [labInputUnits(inputs), ...hidden, OUTPUTS];
  let n = 0;
  for (let i = 1; i < widths.length; i++)
    n += (widths[i - 1] as number) * (widths[i] as number) + (widths[i] as number);
  return n;
}

export function labLayers(
  hidden: readonly number[],
  inputs: readonly string[],
): ShowcaseLabLayer[] {
  const groups = [
    ...LAB_ALWAYS_IN.map((g) => ({ group: g.group, units: g.units })),
    ...LAB_INPUT_GROUPS.filter((g) => inputs.includes(g.group)).map((g) => ({
      group: g.group,
      units: g.units,
    })),
  ];
  return [
    { kind: 'input', units: labInputUnits(inputs), groups },
    ...hidden.map((units) => ({ kind: 'hidden' as const, units })),
    { kind: 'output', units: OUTPUTS },
  ];
}

export function labCost(c: Pick<LabTrainConfig, 'iterations' | 'runs' | 'laps'>): number {
  return c.iterations * c.runs * c.laps;
}

export type LabConfigCheck =
  | { ok: true; config: LabTrainConfig; cost: number; parameters: number }
  | { ok: false; setting: string; message: string };

/**
 * The schema first, then the rules it cannot express. Reports only the first
 * problem, with the setting as a JSON pointer.
 */
export function checkLabConfig(raw: unknown, publicTracks: readonly string[]): LabConfigCheck {
  const v = validate.labTrainConfig(raw);
  if (!v.ok) {
    const issue = [...v.errors].sort((a, b) =>
      a.field < b.field ? -1 : a.field > b.field ? 1 : 0,
    )[0] as { field: string; message: string };
    return {
      ok: false,
      setting: issue.field,
      message: `config${issue.field.replace(/\//g, '.')} ${issue.message.slice(issue.field.length + 1)}`,
    };
  }
  const c = v.value;
  const refuse = (setting: string, message: string): LabConfigCheck => ({
    ok: false,
    setting,
    message,
  });
  if (c.race_cars && c.race_cars.min > c.race_cars.max)
    return refuse(
      '/race_cars/min',
      `config.race_cars.min (${c.race_cars.min}) must not be above config.race_cars.max (${c.race_cars.max}).`,
    );
  if (c.tracks.public.length + c.tracks.generated < 1)
    return refuse(
      '/tracks',
      'config.tracks must name at least one track in all: a public track, or generated > 0.',
    );
  for (const [i, id] of c.tracks.public.entries())
    if (!publicTracks.includes(id))
      return refuse(
        `/tracks/public/${i}`,
        `config.tracks.public[${i}] "${id.slice(0, 64)}" is not a public track. Public tracks: ${publicTracks.join(', ')}.`,
      );
  const m = c.manners;
  if (m.push + m.balanced + m.save_tires + m.defend <= 0)
    return refuse('/manners', 'config.manners needs at least one weight above zero.');
  if (c.training_cars.redraw === true && c.training_cars.random_designs < 1)
    return refuse(
      '/training_cars/redraw',
      'config.training_cars.redraw needs random_designs of at least 1.',
    );
  if (
    !c.training_cars.reference &&
    !c.training_cars.baselines &&
    c.training_cars.random_designs < 1
  )
    return refuse(
      '/training_cars',
      'config.training_cars must name at least one car: the reference, the baselines, or random_designs > 0.',
    );
  const parameters = labParameters(c.hidden, c.inputs);
  if (parameters > LAB_DEFAULTS.parameters_max)
    return refuse(
      '/hidden',
      `config.hidden ${JSON.stringify(c.hidden)} over these inputs makes ${parameters} parameters; the most is ${LAB_DEFAULTS.parameters_max}.`,
    );
  return { ok: true, config: c, cost: labCost(c), parameters };
}

export function labConfigWords(c: LabTrainConfig): string[] {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const cars = [
    ...(c.training_cars.reference ? ['the reference design'] : []),
    ...(c.training_cars.baselines ? ['the baseline entries'] : []),
    ...(c.training_cars.random_designs > 0
      ? [
          `${c.training_cars.random_designs} random legal designs${c.training_cars.redraw ? ', drawn afresh for each run' : ''}`,
        ]
      : []),
  ];
  const tracks = [
    ...c.tracks.public,
    ...(c.tracks.generated > 0 ? [`${c.tracks.generated} generated`] : []),
  ];
  const rc = c.race_cars ?? { min: 1, max: 4 };
  const m = c.manners;
  const total = m.push + m.balanced + m.save_tires + m.defend;
  const share = (x: number) => pct(total > 0 ? x / total : 0);
  return [
    `Network: ${c.hidden.join(' x ')} hidden units over ${c.inputs.length ? c.inputs.join(', ') : 'speed and command only'} (${labParameters(c.hidden, c.inputs)} parameters)`,
    `DAgger: ${c.iterations} iterations of ${c.runs} runs of ${c.laps} lap${c.laps === 1 ? '' : 's'} (${labCost(c)} training laps)`,
    `Cars: ${cars.join(', ')}`,
    `Tracks: ${tracks.join(', ')}`,
    `Runs: ${c.race_share > 0 ? `${pct(c.race_share)} races with ${rc.min === rc.max ? rc.min : `${rc.min} to ${rc.max}`} other cars` : 'every run solo'}; noise ${c.noise === false ? 'off' : 'on'}, kicks ${c.kicks === false ? 'off' : 'on'}`,
    `Manners: push ${share(m.push)}, balanced ${share(m.balanced)}, save_tires ${share(m.save_tires)}, defend ${share(m.defend)}`,
    `Fit: ${c.fit.epochs} epochs per iteration, ${c.fit.final_epochs} final, learning rate ${c.fit.lr_start} to ${c.fit.lr_end}, batch ${c.fit.batch}`,
    `Seed: ${c.seed}`,
  ];
}

// Tools and prompt

export const LAB_TOOL_NAMES = ['join_lab', 'train', 'job_status', 'practice', 'submit'] as const;
export type LabToolName = (typeof LAB_TOOL_NAMES)[number];
export function isLabToolName(name: string): name is LabToolName {
  return (LAB_TOOL_NAMES as readonly string[]).includes(name);
}

const labCode = {
  type: 'string',
  description: 'Your lab code. Optional over MCP once join_lab has been called on this connection.',
};

function configSchema(): Record<string, unknown> {
  const {
    $schema: _s,
    $id: _i,
    title: _t,
    ...rest
  } = schemas.labTrainConfig as Record<string, unknown>;
  return rest;
}

/** Listed to an MCP connection that joined a lab. */
export function labTools(): ToolDefinition[] {
  return [
    {
      name: 'join_lab',
      title: 'Join lab',
      description:
        'Join the lab with the lab code from your prompt. Returns the task, the input groups, the limits, ' +
        'the budget, the public tracks, the reference design and baseline entries, the practice count and ' +
        'your deadline. Calling it again is harmless.',
      inputSchema: {
        type: 'object',
        properties: { lab_code: labCode },
        required: ['lab_code'],
        additionalProperties: false,
      },
    },
    {
      name: 'train',
      title: 'Train',
      description:
        'Start a training job with this configuration. It costs iterations x runs x laps training laps, ' +
        'charged when it starts; a configuration outside the limits is refused, naming the setting, and ' +
        'costs nothing. One job runs at a time; a job that fails is refunded. Returns the job id and the ' +
        'budget left.',
      inputSchema: {
        type: 'object',
        properties: {
          lab_code: labCode,
          config: configSchema(),
          note: { type: 'string', maxLength: LAB_DEFAULTS.note_max },
        },
        required: ['config'],
        additionalProperties: false,
      },
    },
    {
      name: 'job_status',
      title: 'Job status',
      description:
        'A job’s state and progress: per iteration the laps used, the fit’s loss, and how the network’s ' +
        'own rollouts went (runs finished, excursions, time against the teacher). Without job_id, every ' +
        'job of the lab.',
      inputSchema: {
        type: 'object',
        properties: { lab_code: labCode, job_id: { type: 'string' } },
        required: [],
        additionalProperties: false,
      },
    },
    {
      name: 'practice',
      title: 'Practice',
      description:
        'Run a finished job’s network on a public track, in the reference design or a baseline entry: ' +
        'solo (three laps, balanced) or race (five laps from the back of the grid behind the baseline ' +
        'entries). Returns its times, laps, finish, excursions and incidents, and the standard driver’s ' +
        `on the same run. ${LAB_DEFAULTS.practice} practices per lab.`,
      inputSchema: {
        type: 'object',
        properties: {
          lab_code: labCode,
          job_id: { type: 'string' },
          track_id: { type: 'string' },
          design: {
            type: 'string',
            description: '"reference", or the entry id of a baseline entry as join_lab lists them.',
          },
          kind: { type: 'string', enum: ['solo', 'race'] },
        },
        required: ['job_id', 'track_id', 'design', 'kind'],
        additionalProperties: false,
      },
    },
    {
      name: 'submit',
      title: 'Submit',
      description: 'Submit a finished job’s network as your entry. Once only: it closes the lab.',
      inputSchema: {
        type: 'object',
        properties: {
          lab_code: labCode,
          job_id: { type: 'string' },
          note: { type: 'string', maxLength: LAB_DEFAULTS.note_max },
        },
        required: ['job_id'],
        additionalProperties: false,
      },
    },
  ];
}

/**
 * The driver and the lab share the name `practice`. A caller that has not
 * identified itself sees both merged; the call is routed by `lab_code` or `driver_code`.
 */
export function mergedPractice(driver: ToolDefinition): ToolDefinition {
  const lab = labTools().find((t) => t.name === 'practice') as ToolDefinition;
  return {
    ...driver,
    description: `${driver.description} In the driver lab it takes lab_code instead: ${lab.description}`,
    inputSchema: {
      type: 'object',
      properties: { ...driver.inputSchema.properties, ...lab.inputSchema.properties },
      required: [],
      additionalProperties: false,
    },
  };
}

export const LAB_CODE_PLACEHOLDER = '{{LAB_CODE}}';

export interface LabPromptOptions {
  budget_laps: number;
  practice: number;
  deadline_s: number;
}

function minutes(s: number): string {
  const m = Math.round(s / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}

/** Names no other lab and says nothing of the scoring set beyond the kind of runs. */
export function labPrompt(code: string, o: LabPromptOptions): string {
  const groups = LAB_INPUT_GROUPS.map(
    (g) => `     - ${g.group} (${g.units} inputs): ${g.what}`,
  ).join('\n');
  return `You are an engineer in the driver lab of Project: GT3, a racing simulator. Your job is to train the best driver network you can.

The driver is a small neural network, the instinct, that turns what the car sees into steering, throttle and brake at every step of the simulation (240 a second). It learns by imitating the standard driver, the simulator's own hand-written driver, in four manners (push, balanced, save_tires, defend), with DAgger: after the first iteration, which the standard driver drives, the network drives its own runs and the standard driver's answers in the places the network took it to are added to what it learns from. You do not write the network or the trainer. You choose how it is trained: its shape, what it reads, what it trains on, and for how long.

Your network will be judged with balanced held, on legal car designs and tracks it has not trained on, solo (three laps) and in five-lap races from the back of the grid behind three baseline entries, against the standard driver on the same runs: first by how many races it finishes, then by how close its race time comes to the standard driver's (the median gap). Leaving the track, spinning and retiring all cost.

Connect to the Project: GT3 MCP server you have been given (its tools include join_lab), then:

1. Call join_lab with your lab code: ${LAB_CODE_PLACEHOLDER}
   It lists the input groups, the limits, the public tracks, the reference design and the baseline entries.
2. Start training jobs with train(config, note?). A configuration sets:
   - hidden: one or two hidden layers, each 4 to 64 units; at most ${LAB_DEFAULTS.parameters_max.toLocaleString('en-US')} parameters in all.
   - inputs: which input groups the network reads. Its own speed and the command in force are always in.
${groups}
   - iterations (1 to 20), runs per iteration (4 to 64) and laps per run (1 to 3).
   - training_cars: the reference design and the baseline entries, each in or out, and random_designs (0 to 32) legal designs drawn from the job's seed; with redraw true, every run draws a fresh legal design instead.
   - tracks: any of the public tracks, and generated (0 to 6) tracks generated from the job's seed. At least one track in all.
   - race_share (0 to 1): the share of runs that are races, with race_cars min to max (1 to 4) other cars; noise and kicks (on or off) on the teacher's runs.
   - manners: a weight for each of push, balanced, save_tires and defend (how often each is the command in force); at least one above zero.
   - fit: epochs per iteration (1 to 8), final_epochs (1 to 12), lr_start and lr_end (0.00001 to 0.01), batch (32 to 1024).
   - seed: any 32-bit integer.
   A configuration outside these limits is refused with the setting named, and costs nothing.
3. The budget: ${o.budget_laps.toLocaleString('en-US')} training laps. A job costs iterations x runs x laps, charged when it starts. One job runs at a time; a job may wait (queued) until the trainer is free. A job that fails is refunded.
4. Follow a job with job_status: per iteration the laps used, the fit's loss, and how the network's own runs went (finished, excursions, time against the standard driver).
5. Try a finished job's network with practice(job_id, track_id, design, kind): a public track, the reference design or a baseline entry, solo or race. It shows the network's run and the standard driver's on the same run. You have ${o.practice} practices.
6. When you are satisfied, submit(job_id, note?) the network you want judged. You can submit once, and it closes the lab.

Your deadline is ${minutes(o.deadline_s)} after you join. If it passes before you submit, any running job is stopped and the lab closes with no entry. Work only through the Project: GT3 tools.
`.replace(LAB_CODE_PLACEHOLDER, code);
}

// Figures

/** No negative zero: JSON has none, so a record read back would differ. */
const r3 = (x: number): number => {
  const v = Math.round(x * 1000) / 1000;
  return v === 0 ? 0 : v;
};

export function medianOf(values: readonly number[]): number | null {
  const v = [...values].sort((a, b) => a - b);
  const n = v.length;
  if (n === 0) return null;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? (v[mid] as number) : ((v[mid - 1] as number) + (v[mid] as number)) / 2;
}

function countKinds(
  incidents: readonly { type: string; car_id?: string; other_car_id?: string }[],
  carId: string | null,
  retired: boolean,
): TeamDriveCrashes {
  const own =
    carId === null
      ? incidents
      : incidents.filter((x) => x.car_id === carId || x.other_car_id === carId);
  const count = (t: string) => own.filter((x) => x.type === t).length;
  return {
    contact: count('contact'),
    spin: count('spin'),
    off_track: count('off_track'),
    penalty: count('track_limits'),
    retired: retired ? 1 : 0,
  };
}

export function labRunOfTimeTrial(t: Telemetry): LabRun {
  const laps = t.laps.map((l) => l.time_s);
  return {
    status: t.status,
    position: null,
    laps_completed: t.laps_completed,
    total_time_s: t.total_time_s,
    penalty_s: t.penalty_s ?? 0,
    laps_s: laps,
    best_lap_s: t.best_lap_s ?? null,
    crashes: countKinds(t.incidents, null, t.status === 'dnf'),
    replay_hash: t.replay_hash,
  };
}

export function labRunOfRace(result: RaceResult, replay: Replay, carId: string): LabRun {
  const row = result.classification.find((r) => r.car_id === carId);
  if (!row) throw new Error(`the race has no car ${carId}`);
  return {
    status: row.status,
    position: row.position,
    laps_completed: row.laps_completed,
    total_time_s: row.total_time_s,
    penalty_s: row.penalty_s ?? 0,
    laps_s: lapsOf(replay, carId),
    best_lap_s: row.best_lap_s ?? null,
    crashes: countKinds(result.incidents, carId, row.status === 'dnf'),
    replay_hash: result.replay_hash,
  };
}

/**
 * Standard driver's laps minus the network's, or null unless both finished.
 * A lapped car is classified at its next crossing after the leader finishes,
 * so two `finished` cars can cover different distances.
 */
export function labLapDeficit(network: LabRun, standard: LabRun): number | null {
  if (network.status !== 'finished' || standard.status !== 'finished') return null;
  return standard.laps_completed - network.laps_completed;
}

/**
 * Percent, positive is slower. Solo compares best laps, races total time.
 * Null unless both finished, and for a race with a lap deficit: total time
 * over a shorter distance says nothing about pace.
 */
export function labGapPct(kind: 'solo' | 'race', network: LabRun, standard: LabRun): number | null {
  if (network.status !== 'finished' || standard.status !== 'finished') return null;
  if (kind === 'solo') {
    if (network.best_lap_s === null || standard.best_lap_s === null) return null;
    return r3(((network.best_lap_s - standard.best_lap_s) / standard.best_lap_s) * 100);
  }
  if (labLapDeficit(network, standard) !== 0) return null;
  return r3(((network.total_time_s - standard.total_time_s) / standard.total_time_s) * 100);
}

/** lab-session.schema.json `score.figures_version`. */
export const LAB_FIGURES_VERSION = 2 as const;

/** Race pairs of unequal distance have no gap and are counted separately. */
export function labSummary(
  runs: readonly Pick<LabScoredRun, 'kind' | 'network' | 'gap_pct' | 'lap_deficit'>[],
): LabSummary {
  const solo = runs.filter((r) => r.kind === 'solo');
  const races = runs.filter((r) => r.kind === 'race');
  const incidents = { contact: 0, spin: 0, off_track: 0, penalty: 0 };
  for (const r of runs) {
    incidents.contact += r.network.crashes.contact;
    incidents.spin += r.network.crashes.spin;
    incidents.off_track += r.network.crashes.off_track;
    incidents.penalty += r.network.crashes.penalty;
  }
  const offTrack = (xs: typeof runs) => xs.reduce((a, r) => a + r.network.crashes.off_track, 0);
  const gaps = (xs: typeof runs) => xs.flatMap((r) => (r.gap_pct === null ? [] : [r.gap_pct]));
  const med = (xs: number[]) => {
    const m = medianOf(xs);
    return m === null ? null : r3(m);
  };
  const soloGaps = gaps(solo);
  const raceGaps = gaps(races);
  return {
    solo_runs: solo.length,
    solo_finished: solo.filter((r) => r.network.status === 'finished').length,
    races: races.length,
    races_finished: races.filter((r) => r.network.status === 'finished').length,
    retirements: runs.filter((r) => r.network.status !== 'finished').length,
    excursions: incidents.off_track,
    excursions_solo: offTrack(solo),
    excursions_race: offTrack(races),
    incidents,
    median_solo_gap_pct: med(soloGaps),
    solo_gap_count: soloGaps.length,
    median_race_gap_pct: med(raceGaps),
    race_gap_count: raceGaps.length,
    races_unequal_distance: races.filter((r) => r.lap_deficit !== null && r.lap_deficit !== 0)
      .length,
  };
}

export function labPairFigures(
  kind: 'solo' | 'race',
  network: LabRun,
  standard: LabRun,
): Pick<LabScoredRun, 'gap_pct' | 'lap_deficit'> {
  return {
    gap_pct: labGapPct(kind, network, standard),
    lap_deficit: labLapDeficit(network, standard),
  };
}

/**
 * Recomputes every figure of a score from its runs, without simulating.
 * Used by `gt3 lab score --again`.
 */
export function labScoredFigures(
  score: Pick<LabScore, 'scored_at' | 'set' | 'network'> & {
    runs: readonly Omit<LabScoredRun, 'gap_pct' | 'lap_deficit'>[];
  },
): LabScore {
  const runs: LabScoredRun[] = score.runs.map((r) => ({
    set: r.set,
    design_id: r.design_id,
    track_id: r.track_id,
    kind: r.kind,
    seed: r.seed,
    network: r.network,
    standard: r.standard,
    ...labPairFigures(r.kind, r.network, r.standard),
  }));
  const tracks: LabTrackFigures[] = [];
  for (const which of ['scoring', 'public'] as const)
    for (const t of which === 'scoring' ? score.set.tracks : score.set.public_tracks)
      tracks.push({
        set: which,
        track_id: t.track_id,
        summary: labSummary(runs.filter((r) => r.set === which && r.track_id === t.track_id)),
      });
  return {
    scored_at: score.scored_at,
    figures_version: LAB_FIGURES_VERSION,
    set: score.set,
    network: score.network,
    scoring: labSummary(runs.filter((r) => r.set === 'scoring')),
    public: labSummary(runs.filter((r) => r.set === 'public')),
    tracks,
    runs,
  };
}

export function labFiguresCurrent(score: { figures_version?: unknown }): boolean {
  return score.figures_version === LAB_FIGURES_VERSION;
}

/** Equal on every ranking key. */
export function labRowsTie(a: { scoring: LabSummary }, b: { scoring: LabSummary }): boolean {
  return (
    a.scoring.races_finished === b.scoring.races_finished &&
    a.scoring.median_race_gap_pct === b.scoring.median_race_gap_pct
  );
}

/**
 * More races finished first, then the smaller median race gap (none last),
 * then `tie`. `tie` only orders display; such rows share a rank.
 */
export function compareLabRows(
  a: { scoring: LabSummary; tie: string },
  b: { scoring: LabSummary; tie: string },
): number {
  if (a.scoring.races_finished !== b.scoring.races_finished)
    return b.scoring.races_finished - a.scoring.races_finished;
  const ga = a.scoring.median_race_gap_pct;
  const gb = b.scoring.median_race_gap_pct;
  if (ga !== gb) {
    if (ga === null) return 1;
    if (gb === null) return -1;
    return ga - gb;
  }
  return a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0;
}

/**
 * Competition ranking (1, 2, 2, 4) over rows sorted by compareLabRows.
 * Non-entry rows (the reference) get no rank and do not affect others.
 */
export function labRanks(
  rows: readonly { entry: boolean; scoring: LabSummary }[],
): { rank: number | null; tied: boolean }[] {
  const entries = rows.filter((r) => r.entry);
  return rows.map((r) => {
    if (!r.entry) return { rank: null, tied: false };
    const ahead = entries.filter((o) => o !== r && !labRowsTie(o, r) && before(o, r)).length;
    const tied = entries.some((o) => o !== r && labRowsTie(o, r));
    return { rank: ahead + 1, tied };
  });
}

function before(a: { scoring: LabSummary }, b: { scoring: LabSummary }): boolean {
  return compareLabRows({ scoring: a.scoring, tie: '' }, { scoring: b.scoring, tie: '' }) < 0;
}
