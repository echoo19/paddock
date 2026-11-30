/**
 * The stand-in lab bundle (fixtures/lab-1/data/), until `gt3 lab export` writes real ones: four
 * entries, the reference row, a lab that never submitted and a job that failed, written to the shape
 * of src/driverlab/types.ts. The races are real: each kept race is run here through the WASM
 * simulator, the instinct car from the back of the grid behind optimizer-20, reference and random,
 * five laps with `balanced` held, and the same race with the standard driver in that car for its
 * ghost. The jobs, progress lines, figures and steps are written by hand and the index says so
 * (`demonstration: true`). This build of the simulator has no `network` field yet, so every kept
 * race drives the committed instinct; the networks' shapes in the record are stand-ins.
 *
 *   pnpm --filter @gt3/web exec tsx --conditions=@gt3/source scripts/fixture-lab.ts
 *
 * The replays are thinned to every second frame (0.1 s; the page interpolates) to keep the
 * fixture small, the instinct trace with them.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Design, RaceRequest, Replay, Ruleset, Track } from '@gt3/shared';
import { loadWasmSim } from '@gt3/shared/wasm-sim';
import type {
  InputGroup,
  LabDoc,
  LabIndex,
  LabJob,
  LabPractice,
  LabRow,
  LabStep,
  LabTrainConfig,
  NetworkShape,
  ProgressLine,
  ScoredRace,
  SetFigures,
  TrackFigures,
} from '../src/driverlab/types';

const pkg = join(import.meta.dirname, '..');
const repo = join(pkg, '..', '..');
const out = join(pkg, 'fixtures', 'lab-1', 'data');
const sim = loadWasmSim();
const ruleset = JSON.parse(readFileSync(join(repo, 'rules', 'gt3-v1.json'), 'utf8')) as Ruleset;
const readJson = <T>(...p: string[]) => JSON.parse(readFileSync(join(...p), 'utf8')) as T;

type EntryFile = { id: string; name: string; design: Design };
const baseline = (id: string) =>
  readJson<EntryFile>(repo, 'packages', 'baselines', 'entries', `${id}.json`);
const FIELD = ['optimizer-20', 'reference', 'random'].map(baseline);
const fixtureEntries = readJson<EntryFile[]>(pkg, 'fixtures', 'entries.json');

// The ten scoring designs: the fixture garage's seven and three baseline designs, each checked legal.
const designPool: EntryFile[] = [
  ...fixtureEntries.filter((e) => e.id !== 'baseline-reference'),
  baseline('optimizer-unlimited'),
  baseline('optimizer-20'),
  baseline('random'),
];
const DESIGNS = designPool
  .filter((e) => sim.validateDesign(e.design, ruleset).valid)
  .slice(0, 10)
  .map((e, i) => ({ design_id: `sd${i + 1}`, name: `Design ${i + 1}`, design: e.design }));
if (DESIGNS.length !== 10) throw new Error(`only ${DESIGNS.length} legal designs in the pool`);

const PUBLIC = ['copper-quay', 'hollow-ridge', 'long-reach'].map((id) =>
  readJson<Track>(repo, 'tracks', `${id}.json`),
);
const GENERATED = [7101, 7102, 7103].map((seed, i) => ({
  ...sim.generateTrack(seed),
  id: `scoring-${i + 1}`,
  name: `Scoring track ${i + 1}`,
}));
const lengthOf = (t: Track) => sim.trackGeometry(t).length_m;
const TRACKS = [
  ...GENERATED.map((t) => ({ t, set: 'scoring' as const })),
  ...PUBLIC.map((t) => ({ t, set: 'public' as const })),
];

// ---- Networks -------------------------------------------------------------------------------

/**
 * Stand-in input group widths (the trainer's own map is the driver engineer's; these add up to the
 * committed network's 78 inputs): speed and the command always in (5).
 */
const GROUP_WIDTH: Record<InputGroup, number> = {
  car_dynamics: 16,
  line: 16,
  profile: 16,
  landmarks: 9,
  cars: 12,
  tires: 4,
};
const ALL: InputGroup[] = ['car_dynamics', 'line', 'profile', 'landmarks', 'cars', 'tires'];
function network(hidden: number[], inputs: InputGroup[]): NetworkShape {
  const n0 = 5 + inputs.reduce((s, g) => s + GROUP_WIDTH[g], 0);
  let params = 0;
  let prev = n0;
  for (const h of [...hidden, 3]) {
    params += prev * h + h;
    prev = h;
  }
  return { hidden, inputs: ALL.filter((g) => inputs.includes(g)), parameters: params };
}

// ---- Races ----------------------------------------------------------------------------------

const seedOf = (s: string) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
};

/** Every second frame, and the instinct trace's samples with them. */
function thin(r: Replay): Replay {
  const stride = r.channels.length;
  const keep = Math.ceil(r.frame_count / 2);
  const frames = r.frames.map((f) => {
    const o: number[] = [];
    for (let i = 0; i < keep; i++) o.push(...f.slice(2 * i * stride, 2 * i * stride + stride));
    return o;
  });
  const ins = (r as Replay & { instinct?: { layer_size: number; trace: number[] } }).instinct;
  const thinned: Replay & { instinct?: unknown } = {
    ...r,
    dt_s: r.dt_s * 2,
    frame_count: keep,
    frames,
  };
  if (ins) {
    const w = ins.layer_size + 3;
    const trace: number[] = [];
    for (let i = 0; i < keep; i++) trace.push(...ins.trace.slice(2 * i * w, 2 * i * w + w));
    thinned.instinct = { ...ins, trace };
  }
  return thinned;
}

function race(track: Track, design: Design, seed: number, instinct: boolean): Replay {
  const req: RaceRequest = {
    cars: [
      ...FIELD.map((f) => ({ car_id: f.id, name: f.name, design: f.design })),
      {
        car_id: 'lab-car',
        name: instinct ? 'The driver' : 'Standard driver',
        design,
        ...(instinct ? { driver: { kind: 'instinct' as const, radio: [] } } : {}),
      },
    ],
    ruleset,
    track,
    laps: 5,
    seed,
  };
  const res = sim.runRace(req);
  if (!res.replay) throw new Error('no replay');
  return thin(res.replay);
}

const files = new Map<string, unknown>();
const put = (file: string, key: string, v: unknown) => files.set(file, { key, v });

/** A kept race and its ghost, the ghost shared by every entry that kept the same race. */
function keep(trackIdx: number, designIdx: number): ScoredRace {
  const { t } = TRACKS[trackIdx]!;
  const d = DESIGNS[designIdx]!;
  const seed = seedOf(`${t.id}|${d.design_id}`);
  const runId = `lab_${t.id}_${d.design_id}`;
  const ghostId = `std_${t.id}_${d.design_id}`;
  const file = `data/replay-${runId}.js`;
  const ghostFile = `data/replay-${ghostId}.js`;
  if (!files.has(file)) {
    const r = race(t, d.design, seed, true);
    put(file, `replay/${runId}`, r);
    put(ghostFile, `replay/${ghostId}`, race(t, d.design, seed, false));
  }
  const r = (files.get(file) as { v: Replay }).v;
  const g = (files.get(ghostFile) as { v: Replay }).v;
  const finishOf = (x: Replay) =>
    x.events.find((e) => e.type === 'finish' && e.car === x.cars.length - 1)?.time_s ?? null;
  const net = finishOf(r);
  const std = finishOf(g);
  const order = r.events.filter((e) => e.type === 'finish').map((e) => e.car);
  const pos = order.indexOf(r.cars.length - 1);
  return {
    run_id: runId,
    track_id: t.id,
    design_id: d.design_id,
    seed,
    file,
    car: r.cars.length - 1,
    finished: net !== null,
    position: pos >= 0 ? pos + 1 : null,
    gap_pct: net !== null && std !== null ? round(((net - std) / std) * 100, 2) : null,
    ghost: { run_id: ghostId, file: ghostFile, car: g.cars.length - 1 },
  };
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

// ---- Hand-written records -----------------------------------------------------------------

const MANNERS = { push: 0.25, balanced: 0.4, save_tires: 0.2, defend: 0.15 };
const config = (
  o: Partial<LabTrainConfig> & Pick<LabTrainConfig, 'seed' | 'hidden'>,
): LabTrainConfig => ({
  inputs: [...ALL],
  iterations: 8,
  runs: 24,
  laps: 2,
  training_cars: { reference: true, baselines: true, random_designs: 8 },
  tracks: { public: ['copper-quay', 'hollow-ridge', 'long-reach'], generated: 2 },
  race_share: 0.5,
  race_cars: { min: 1, max: 4 },
  noise: true,
  kicks: true,
  manners: MANNERS,
  fit: { epochs: 3, final_epochs: 6, lr_start: 0.003, lr_end: 0.0003, batch: 256 },
  ...o,
});
const lapsOf = (c: LabTrainConfig) => c.iterations * c.runs * c.laps;

/** A progress curve: loss falling from `from` toward `to`, rollouts finishing more as it goes. */
function curve(
  c: LabTrainConfig,
  from: number,
  to: number,
  gapEnd: number,
  upTo = c.iterations,
): ProgressLine[] {
  const out: ProgressLine[] = [];
  for (let i = 1; i <= upTo; i++) {
    const u = (i - 1) / Math.max(1, c.iterations - 1);
    const loss = to + (from - to) * Math.exp(-3.2 * u) + 0.004 * Math.sin(i * 2.3);
    const finished =
      i === 1
        ? c.runs
        : Math.min(c.runs, Math.round(c.runs * (0.45 + 0.55 * (1 - Math.exp(-3 * u)))));
    out.push({
      iteration: i,
      laps_used: i * c.runs * c.laps,
      loss: round(loss, 4),
      rollout: {
        runs: c.runs,
        finished,
        excursions: Math.max(0, Math.round((c.runs - finished) * 1.6 + 3 * (1 - u))),
        // The first iteration is driven by the teacher: no gap.
        gap_pct: i === 1 ? 0 : round(gapEnd + (6 - gapEnd) * Math.exp(-2.6 * u), 2),
      },
    });
  }
  return out;
}

let clock = Date.parse('2026-11-30T14:00:00Z');
const at = (minutes: number) => {
  clock += minutes * 60_000;
  return new Date(clock).toISOString().replace('.000Z', 'Z');
};

let callN = 0;
const callId = () => `c_${(0x5a1b00000000 + ++callN).toString(16).padStart(24, '0')}`;

/** Builds a lab's steps: reasoning before each call, then the call with its arguments and result. */
class Steps {
  readonly list: LabStep[] = [];
  think(text: string): this {
    this.list.push({
      i: this.list.length + 1,
      kind: 'reasoning',
      source: 'transcript',
      call_id: null,
      at: at(0.4),
      run: 1,
      text,
    });
    return this;
  }
  say(text: string): this {
    this.list.push({
      i: this.list.length + 1,
      kind: 'message',
      source: 'transcript',
      call_id: null,
      at: at(0.2),
      run: 1,
      text,
    });
    return this;
  }
  call(
    tool: string,
    args: unknown,
    result: unknown,
    ok = true,
    error?: { code: string; message: string },
  ): this {
    this.list.push({
      i: this.list.length + 1,
      kind: 'call',
      source: 'both',
      call_id: callId(),
      at: at(0.3),
      run: 1,
      tool,
      ok,
      ...(error ? { error } : {}),
      args,
      ...(ok ? { result } : {}),
    });
    return this;
  }
}

function job(
  n: number,
  c: LabTrainConfig,
  note: string | null,
  state: LabJob['state'],
  progress: ProgressLine[],
  minutes: number,
  error: LabJob['error'] = null,
): LabJob {
  const started = at(1);
  const ended = at(minutes);
  return {
    job_id: `job_${n}`,
    n,
    config: c,
    note,
    state,
    laps_charged: lapsOf(c),
    refunded: state !== 'finished',
    started_at: started,
    ended_at: ended,
    error,
    progress,
    network: state === 'finished' ? network(c.hidden, c.inputs) : null,
  };
}

const run = (o: Partial<LabPractice['network']>): LabPractice['network'] => ({
  total_time_s: null,
  best_lap_s: null,
  laps: 3,
  finished: true,
  position: null,
  excursions: 0,
  incidents: 0,
  ...o,
});

/** Figures of a set, from per-track rows (counts summed, the medians as written per track). */
function setOf(
  rows: TrackFigures[],
  raceMedian: number | null,
  soloMedian: number | null,
): SetFigures {
  const sum = (f: (r: TrackFigures) => number) => rows.reduce((s, r) => s + f(r), 0);
  const races = {
    n: sum((r) => r.race.n),
    finished: sum((r) => r.race.finished),
    retired: sum((r) => r.race.retired),
  };
  const solos = {
    n: sum((r) => r.solo.n),
    finished: sum((r) => r.solo.finished),
    retired: sum((r) => r.solo.retired),
  };
  return {
    races,
    solos,
    race_gap: { median_pct: raceMedian, n: races.finished },
    solo_gap: { median_pct: soloMedian, n: solos.finished },
    excursions: sum((r) => r.excursions),
    incidents: sum((r) => r.incidents),
  };
}

/**
 * Per-track figures: ten designs a track, the network's races and solos against the standard
 * driver's, and against the reference row's on the same runs.
 */
function tracksOf(spec: {
  finished: number[];
  solo: number[];
  race: number[];
  vsRef: number[];
  exc: number[];
}): TrackFigures[] {
  return TRACKS.map(({ t, set }, i) => {
    const fin = spec.finished[i]!;
    return {
      track_id: t.id,
      set,
      solo: {
        n: 10,
        finished: Math.min(10, fin + 1),
        retired: 10 - Math.min(10, fin + 1),
        gap: { median_pct: spec.solo[i]!, n: Math.min(10, fin + 1) },
        vs_reference_pct: round(spec.solo[i]! - REF_SOLO[i]!, 2),
      },
      race: {
        n: 10,
        finished: fin,
        retired: 10 - fin,
        gap: { median_pct: spec.race[i]!, n: fin },
        vs_reference_pct: spec.vsRef[i]!,
      },
      excursions: spec.exc[i]!,
      incidents: Math.round(spec.exc[i]! / 3),
    };
  });
}

// The committed instinct on the same runs: the reference row.
const REF_FIN = [8, 9, 7, 10, 9, 9];
const REF_SOLO = [1.42, 1.18, 1.9, 0.86, 1.04, 1.12];
const REF_RACE = [2.31, 1.96, 2.84, 1.41, 1.77, 1.69];
const refTracks: TrackFigures[] = TRACKS.map(({ t, set }, i) => ({
  track_id: t.id,
  set,
  solo: {
    n: 10,
    finished: 10,
    retired: 0,
    gap: { median_pct: REF_SOLO[i]!, n: 10 },
    vs_reference_pct: 0,
  },
  race: {
    n: 10,
    finished: REF_FIN[i]!,
    retired: 10 - REF_FIN[i]!,
    gap: { median_pct: REF_RACE[i]!, n: REF_FIN[i]! },
    vs_reference_pct: 0,
  },
  excursions: [9, 6, 12, 3, 5, 4][i]!,
  incidents: [3, 2, 4, 1, 2, 1][i]!,
}));
const scoringOnly = (rows: TrackFigures[]) => rows.filter((r) => r.set === 'scoring');
const publicOnly = (rows: TrackFigures[]) => rows.filter((r) => r.set === 'public');

const docs: LabDoc[] = [];
const rows: LabRow[] = [];

function lab(
  id: string,
  model: string,
  harness: string,
  seed: number,
  build: (s: Steps) => {
    jobs: LabJob[];
    practices: LabPractice[];
    submitted: { job: LabJob; note: string } | null;
  },
  score: {
    tracks: TrackFigures[];
    races: ScoredRace[];
    raceMedian: number;
    soloMedian: number;
    pubRace: number;
    pubSolo: number;
  } | null,
) {
  callN = 0;
  const created = at(3);
  const steps = new Steps();
  const joined = at(2);
  const { jobs, practices, submitted } = build(steps);
  const closed = at(1);
  const used = jobs.filter((j) => !j.refunded).reduce((s, j) => s + j.laps_charged, 0);
  const doc: LabDoc = {
    format: 'gt3-showcase-lab-entry-1',
    lab_id: id,
    model,
    harness,
    seed,
    created_at: created,
    joined_at: joined,
    closed_at: closed,
    deadline_at: new Date(Date.parse(joined) + 180 * 60_000).toISOString().replace('.000Z', 'Z'),
    closed_by: submitted ? 'submission' : 'deadline',
    budget_laps: 4000,
    laps_used: used,
    practices_allowed: 20,
    jobs,
    practices,
    submission: submitted
      ? { job_id: submitted.job.job_id, note: submitted.note, at: closed }
      : null,
    score: score ? { tracks: score.tracks, races: score.races } : null,
    steps: steps.list,
    transcript: { runs: 1 },
  };
  docs.push(doc);
  rows.push({
    kind: 'entry',
    lab_id: id,
    model,
    harness,
    rank: null,
    state: score ? 'scored' : 'not_submitted',
    document: `data/lab-${id}.js`,
    network: submitted?.job.network ?? null,
    scoring: score ? setOf(scoringOnly(score.tracks), score.raceMedian, score.soloMedian) : null,
    public: score ? setOf(publicOnly(score.tracks), score.pubRace, score.pubSolo) : null,
  });
}

const joinResult = {
  task: 'Guide the training of a driver network; submit one job’s network.',
  input_groups: ALL,
  budget_laps: 4000,
  practices: 20,
  public_tracks: PUBLIC.map((t) => t.id),
  deadline_minutes: 180,
};

// Fable 5.2: a wider first job, a practice, a second job with the cars group dropped, submits the first.
lab(
  'lab_fx01',
  'claude-fable-5-2',
  'claude_code',
  41,
  (s) => {
    s.think(
      'The committed instinct reads every group at 64 and 32. Start near it but with more iterations, since DAgger is where recovery is learned, and weight push lower: the scoring races hold balanced.',
    ).call('join_lab', { lab_code: '[redacted]' }, joinResult);
    const c1 = config({
      seed: 9001,
      hidden: [48, 32],
      iterations: 10,
      runs: 32,
      laps: 2,
      manners: { push: 0.15, balanced: 0.55, save_tires: 0.15, defend: 0.15 },
    });
    s.call(
      'train',
      { config: c1, note: 'Near the committed shape, more DAgger, balanced-heavy.' },
      { job_id: 'job_1', budget_left_laps: 4000 - lapsOf(c1) },
    );
    const j1 = job(
      1,
      c1,
      'Near the committed shape, more DAgger, balanced-heavy.',
      'finished',
      curve(c1, 0.212, 0.061, 1.1),
      34,
    );
    s.think(
      'Loss flattened by iteration 8; rollouts finish 31 of 32. Try it where the field is close.',
    )
      .call(
        'job_status',
        { job_id: 'job_1' },
        { state: 'finished', iteration: 10, of: 10, laps_used: lapsOf(c1) },
      )
      .call(
        'practice',
        { job_id: 'job_1', track_id: 'copper-quay', design: 'reference', kind: 'race' },
        {
          network: { position: 3, total_time_s: 331.82 },
          standard: { position: 3, total_time_s: 327.95 },
        },
      );
    const c2 = config({
      seed: 9002,
      hidden: [32],
      inputs: ['car_dynamics', 'line', 'profile', 'landmarks', 'tires'],
      iterations: 8,
      runs: 24,
      laps: 2,
    });
    s.think(
      'Does it need the cars group at all? A smaller network without it would show whether traffic awareness is earning its parameters.',
    ).call(
      'train',
      { config: c2, note: 'No cars group, one layer.' },
      { job_id: 'job_2', budget_left_laps: 4000 - lapsOf(c1) - lapsOf(c2) },
    );
    const j2 = job(
      2,
      c2,
      'No cars group, one layer.',
      'finished',
      curve(c2, 0.241, 0.083, 2.4),
      21,
    );
    s.call(
      'practice',
      { job_id: 'job_2', track_id: 'copper-quay', design: 'reference', kind: 'race' },
      {
        network: { position: 4, total_time_s: 344.1, incidents: 2 },
        standard: { position: 3, total_time_s: 327.95 },
      },
    )
      .think(
        'Two contacts without the cars group: it does not see the car ahead under braking. Job 1 it is.',
      )
      .call(
        'submit',
        { job_id: 'job_1', note: 'Job 1: every group, 48 and 32, ten DAgger iterations.' },
        { submitted: 'job_1', closed: true },
      );
    return {
      jobs: [j1, j2],
      practices: [
        {
          n: 1,
          job_id: 'job_1',
          track_id: 'copper-quay',
          design: 'reference',
          kind: 'race',
          network: run({
            laps: 5,
            total_time_s: 331.82,
            best_lap_s: 64.71,
            position: 3,
            excursions: 1,
          }),
          standard: run({ laps: 5, total_time_s: 327.95, best_lap_s: 64.1, position: 3 }),
        },
        {
          n: 2,
          job_id: 'job_2',
          track_id: 'copper-quay',
          design: 'reference',
          kind: 'race',
          network: run({
            laps: 5,
            total_time_s: 344.1,
            best_lap_s: 65.88,
            position: 4,
            excursions: 3,
            incidents: 2,
          }),
          standard: run({ laps: 5, total_time_s: 327.95, best_lap_s: 64.1, position: 3 }),
        },
      ],
      submitted: { job: j1, note: 'Job 1: every group, 48 and 32, ten DAgger iterations.' },
    };
  },
  {
    tracks: tracksOf({
      finished: [9, 10, 8, 10, 10, 9],
      solo: [1.21, 0.98, 1.66, 0.74, 0.9, 1.02],
      race: [1.88, 1.52, 2.41, 1.22, 1.38, 1.47],
      vsRef: [-0.43, -0.44, -0.43, -0.19, -0.39, -0.22],
      exc: [6, 4, 9, 2, 3, 3],
    }),
    races: [keep(3, 0), keep(0, 3)],
    raceMedian: 1.88,
    soloMedian: 1.21,
    pubRace: 1.38,
    pubSolo: 0.9,
  },
);

// GPT 6.2 Astra: a job refused for its size, one that fails and is refunded, then a long one.
lab(
  'lab_fx02',
  'gpt-6.2-astra',
  'codex_cli',
  42,
  (s) => {
    s.call('join_lab', { lab_code: '[redacted]' }, joinResult).think(
      'Biggest network the cap allows, then cut back if it overfits.',
    );
    const big = config({ seed: 31, hidden: [64, 64] });
    s.call('train', { config: big }, null, false, {
      code: 'invalid_config',
      message:
        'hidden: 64 and 64 over every input group is 9,603 parameters in the hidden layers alone and 9,798 in all; that is under the cap, but /fit/batch 2048 is above 1024.',
    });
    const c1 = config({
      seed: 31,
      hidden: [64, 64],
      fit: { epochs: 4, final_epochs: 8, lr_start: 0.004, lr_end: 0.0002, batch: 1024 },
    });
    s.think('The refusal named the batch, not the size. Retry with 1024.').call(
      'train',
      { config: c1, note: 'Two layers of 64.' },
      { job_id: 'job_1', budget_left_laps: 4000 - lapsOf(c1) },
    );
    const j1 = job(1, c1, 'Two layers of 64.', 'failed', curve(c1, 0.205, 0.07, 1.4, 3), 9, {
      code: 'trainer_failed',
      message:
        'gt3-train exited with status 1 at iteration 4: the rollout of run 17 produced a non-finite control.',
    });
    s.call(
      'job_status',
      { job_id: 'job_1' },
      {
        state: 'failed',
        error: 'gt3-train exited with status 1 at iteration 4',
        refunded_laps: lapsOf(c1),
      },
    ).think('Refunded. A lower start rate may avoid the blow-up. Keep the width, add iterations.');
    const c2 = config({
      seed: 32,
      hidden: [64, 48],
      iterations: 12,
      runs: 32,
      laps: 2,
      fit: { epochs: 4, final_epochs: 10, lr_start: 0.0015, lr_end: 0.0001, batch: 512 },
    });
    s.call(
      'train',
      { config: c2, note: 'Lower rate, 64 and 48, twelve iterations.' },
      { job_id: 'job_2', budget_left_laps: 4000 - lapsOf(c2) },
    );
    const j2 = job(
      2,
      c2,
      'Lower rate, 64 and 48, twelve iterations.',
      'finished',
      curve(c2, 0.198, 0.058, 1.3),
      52,
    );
    s.call(
      'practice',
      { job_id: 'job_2', track_id: 'long-reach', design: 'baseline-optimizer-20', kind: 'solo' },
      { network: { total_time_s: 241.06 }, standard: { total_time_s: 238.77 } },
    ).call('submit', { job_id: 'job_2' }, { submitted: 'job_2', closed: true });
    return {
      jobs: [j1, j2],
      practices: [
        {
          n: 1,
          job_id: 'job_2',
          track_id: 'long-reach',
          design: 'baseline-optimizer-20',
          kind: 'solo',
          network: run({ total_time_s: 241.06, best_lap_s: 80.02 }),
          standard: run({ total_time_s: 238.77, best_lap_s: 79.41 }),
        },
      ],
      submitted: { job: j2, note: '' },
    };
  },
  {
    tracks: tracksOf({
      finished: [9, 9, 8, 10, 9, 10],
      solo: [1.3, 1.05, 1.71, 0.8, 0.95, 1.0],
      race: [2.02, 1.61, 2.55, 1.3, 1.49, 1.4],
      vsRef: [-0.29, -0.35, -0.29, -0.11, -0.28, -0.29],
      exc: [7, 5, 10, 2, 4, 3],
    }),
    races: [keep(4, 1)],
    raceMedian: 2.02,
    soloMedian: 1.3,
    pubRace: 1.4,
    pubSolo: 0.95,
  },
);

// Opus 5.5: three small jobs searching the manner weights, submits the last.
lab(
  'lab_fx03',
  'claude-opus-5-5',
  'claude_code',
  43,
  (s) => {
    s.call('join_lab', { lab_code: '[redacted]' }, joinResult).think(
      'Budget is 4,000 laps. Three jobs of about 1,200 each lets me compare manner mixes on one shape.',
    );
    const jobs: LabJob[] = [];
    const mixes = [
      { push: 0.25, balanced: 0.25, save_tires: 0.25, defend: 0.25 },
      { push: 0.1, balanced: 0.6, save_tires: 0.2, defend: 0.1 },
      { push: 0.05, balanced: 0.75, save_tires: 0.15, defend: 0.05 },
    ];
    mixes.forEach((m, i) => {
      const c = config({
        seed: 500 + i,
        hidden: [40, 24],
        iterations: 8,
        runs: 24,
        laps: 3,
        manners: m,
      });
      s.call(
        'train',
        { config: c, note: `Manner mix ${i + 1}.` },
        { job_id: `job_${i + 1}`, budget_left_laps: 4000 - (i + 1) * lapsOf(c) },
      );
      jobs.push(
        job(
          i + 1,
          c,
          `Manner mix ${i + 1}.`,
          'finished',
          curve(c, 0.23 - i * 0.008, 0.072 - i * 0.004, 2.0 - i * 0.25),
          26,
        ),
      );
      s.call(
        'job_status',
        { job_id: `job_${i + 1}` },
        { state: 'finished', laps_used: (i + 1) * lapsOf(c) },
      );
    });
    s.think(
      'Mix 3 has the lowest loss on balanced and its rollouts finish 24 of 24. Submit it.',
    ).call(
      'submit',
      { job_id: 'job_3', note: 'Balanced-heavy mix, 40 and 24.' },
      { submitted: 'job_3', closed: true },
    );
    return {
      jobs,
      practices: [],
      submitted: { job: jobs[2]!, note: 'Balanced-heavy mix, 40 and 24.' },
    };
  },
  {
    tracks: tracksOf({
      finished: [8, 9, 8, 9, 9, 9],
      solo: [1.39, 1.11, 1.8, 0.83, 1.0, 1.08],
      race: [2.19, 1.84, 2.7, 1.38, 1.61, 1.6],
      vsRef: [-0.12, -0.12, -0.14, -0.03, -0.16, -0.09],
      exc: [8, 6, 11, 3, 5, 4],
    }),
    races: [keep(5, 2)],
    raceMedian: 2.19,
    soloMedian: 1.39,
    pubRace: 1.6,
    pubSolo: 1.0,
  },
);

// GPT 6.2 Sol: trains, practises, and the deadline passes before it submits.
lab(
  'lab_fx04',
  'gpt-6.2-sol',
  'codex_cli',
  44,
  (s) => {
    s.call('join_lab', { lab_code: '[redacted]' }, joinResult);
    const c1 = config({
      seed: 77,
      hidden: [24],
      inputs: ['line', 'profile', 'cars'],
      iterations: 6,
      runs: 16,
      laps: 2,
    });
    s.think('Start small to learn how long a job takes.').call(
      'train',
      { config: c1, note: 'Small probe.' },
      { job_id: 'job_1', budget_left_laps: 4000 - lapsOf(c1) },
    );
    const j1 = job(1, c1, 'Small probe.', 'finished', curve(c1, 0.31, 0.12, 4.1), 8);
    s.call(
      'practice',
      { job_id: 'job_1', track_id: 'hollow-ridge', design: 'reference', kind: 'solo' },
      { network: { total_time_s: 214.4, excursions: 4 }, standard: { total_time_s: 205.3 } },
    );
    const c2 = config({ seed: 78, hidden: [64, 32], iterations: 20, runs: 64, laps: 1 });
    s.think('Four excursions on a solo. Spend most of the budget on one long job.').call(
      'train',
      { config: c2, note: 'The long one.' },
      { job_id: 'job_2', budget_left_laps: 4000 - lapsOf(c1) - lapsOf(c2) },
    );
    const j2 = job(2, c2, 'The long one.', 'stopped', curve(c2, 0.2, 0.06, 1.2, 14), 118, {
      code: 'deadline',
      message:
        'The lab closed at its deadline while the job ran; the job was stopped and its laps refunded.',
    });
    s.call('job_status', { job_id: 'job_2' }, { state: 'running', iteration: 14, of: 20 }).say(
      'Waiting for job 2 to finish before submitting.',
    );
    return {
      jobs: [j1, j2],
      practices: [
        {
          n: 1,
          job_id: 'job_1',
          track_id: 'hollow-ridge',
          design: 'reference',
          kind: 'solo',
          network: run({ total_time_s: 214.4, best_lap_s: 70.9, excursions: 4 }),
          standard: run({ total_time_s: 205.3, best_lap_s: 68.1 }),
        },
      ],
      submitted: null,
    };
  },
  null,
);

// Rank: races finished on the scoring set, then the median race gap.
const scored = rows.filter((r) => r.state === 'scored');
scored.sort(
  (a, b) =>
    b.scoring!.races.finished - a.scoring!.races.finished ||
    a.scoring!.race_gap.median_pct! - b.scoring!.race_gap.median_pct!,
);
scored.forEach((r, i) => (r.rank = i + 1));
const ranked = [...scored, ...rows.filter((r) => r.state !== 'scored')];

const committed = network([64, 32], ALL);
const reference: LabRow = {
  kind: 'reference',
  lab_id: null,
  model: 'committed-instinct',
  harness: 'none',
  rank: null,
  state: 'scored',
  document: null,
  network: { ...committed, parameters: 7235 },
  scoring: setOf(scoringOnly(refTracks), 2.31, 1.42),
  public: setOf(publicOnly(refTracks), 1.69, 1.04),
};

const index: LabIndex = {
  format: 'gt3-showcase-lab-1',
  demonstration: true,
  sim_version: sim.version(),
  ruleset: 'gt3-v1',
  budget_laps: 4000,
  practices: 20,
  scoring: {
    solo_laps: 3,
    race_laps: 5,
    field: FIELD.map((f) => ({ car_id: f.id, name: f.name })),
    designs: DESIGNS,
    tracks: TRACKS.map(({ t, set }) => ({
      track_id: t.id,
      name: t.name,
      kind: t.kind,
      set,
      length_m: round(lengthOf(t), 1),
    })),
  },
  rows: ranked,
  reference,
};

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const write = (file: string, key: string, v: unknown) =>
  writeFileSync(
    join(out, file.replace(/^data\//, '')),
    `/* global __gt3Showcase */\n__gt3Showcase.put(${JSON.stringify(key)}, ${JSON.stringify(v)});\n`,
  );
write('data/index.js', 'index', index);
for (const d of docs) write(`data/lab-${d.lab_id}.js`, `lab/${d.lab_id}`, d);
for (const [file, { key, v }] of files as Map<string, { key: string; v: unknown }>)
  write(file, key, v);
console.log(`lab fixture: ${docs.length} labs, ${files.size} replays in ${out}`);
