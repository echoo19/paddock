/**
 * The lab's scoring (SPEC "The driver lab", Scoring): the scoring set, held back from every agent, and the
 * figures of a network on it and on the public tracks, against the standard driver on the same runs.
 *
 * - **The scoring set.** Ten legal designs and three generated tracks, drawn from a seed that is an
 *   HMAC of the installation's secret (`<data>/team-secret`): the same for every lab of an installation,
 *   different between installations, and never derived from anything a lab's agent sent. It is built only
 *   here, and read only by scoring and by the bundle.
 * - **Runs.** For each design and track, `balanced` held: a solo run of three laps and a five-lap race from
 *   the back of the grid behind the baseline entries `optimizer-20`, `reference` and `random` (standard
 *   driver). The seed of a run is of the set, the design, the track and the kind, so the standard driver's
 *   runs are computed once per installation (lab_cache) and every network meets the same races.
 * - **The reference row** is the committed instinct of "The driver" (no network given), scored the same way
 *   once per installation and cached.
 */
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomDesigns } from '@gt3/baselines';
import {
  LAB_INPUT_GROUPS,
  labFiguresCurrent,
  labParameters,
  labScoredFigures,
  type Design,
  type LabNetwork,
  type LabRun,
  type LabScore,
  type LabScoredRun,
  type LabTrainConfig,
  type Track,
  type TrackGeometry,
} from '@gt3/shared';
import { repoRoot } from './config.js';
import { ToolFailure } from './errors.js';
import type { Gt3 } from './gt3.js';
import { LAB_CAR_ID, runOne, type PairArgs } from './lab.js';
import type { LoadedTrack } from './tracks.js';
import { canonicalJson, errorMessage, hashU32, sha256Hex } from './util.js';

/** SPEC's scoring set: ten designs and three generated tracks (LabOptions.scoringSize). */
export const SCORING_DESIGNS = 10;
export const SCORING_TRACKS = 3;

export interface ScoringTrack {
  track: Track;
  geometry: TrackGeometry;
  hash: string;
  name: string;
}

export interface ScoringSet {
  /** First 16 hex of the sha256 of the set's canonical JSON. */
  id: string;
  seed: number;
  designs: { design_id: string; design: Design; sha256: string }[];
  tracks: ScoringTrack[];
  public: LoadedTrack[];
}

const sets = new WeakMap<Gt3, ScoringSet>();

/** The seed of the installation's scoring set: an HMAC of its secret. */
function scoringSeed(p: Gt3): number {
  return createHmac('sha256', p.teams.installationSecret())
    .update('paddock-lab-scoring-set')
    .digest()
    .readUInt32BE(0);
}

/** The installation's scoring set (built once per process). */
export function scoringSet(p: Gt3): ScoringSet {
  const cached = sets.get(p);
  if (cached) return cached;
  const seed = scoringSeed(p);
  const size = p.labs.scoringSize;
  const designs = randomDesigns(
    hashU32(`gt3-lab-set:${seed}:designs`),
    size.designs,
    p.ruleset,
  ).map((design, i) => {
    const v = p.sim.validateDesign(design, p.ruleset);
    if (!v.valid)
      throw new ToolFailure('internal', `Scoring design ${i + 1} is not legal under this ruleset.`);
    return {
      design_id: `score-${String(i + 1).padStart(2, '0')}`,
      design,
      sha256: sha256Hex(canonicalJson(design)),
    };
  });
  const tracks: ScoringTrack[] = [];
  const taken = new Set(p.tracks.publicTracks().map((t) => t.track.id));
  for (let k = 0; tracks.length < size.tracks; k++) {
    if (k > size.tracks * 10 + 10)
      throw new ToolFailure('internal', 'The scoring set’s tracks could not be generated.');
    let track: Track;
    try {
      track = p.sim.generateTrack(hashU32(`gt3-lab-set:${seed}:track:${k}`));
    } catch (err) {
      p.log(`lab scoring set: track ${k} could not be generated: ${errorMessage(err)}`);
      continue;
    }
    if (taken.has(track.id)) continue;
    taken.add(track.id);
    tracks.push({
      track,
      geometry: p.sim.trackGeometry(track),
      hash: sha256Hex(canonicalJson(track)),
      name: track.name,
    });
  }
  const publicTracks = [...p.tracks.publicTracks()].sort((a, b) =>
    a.track.id < b.track.id ? -1 : a.track.id > b.track.id ? 1 : 0,
  );
  const id = sha256Hex(
    canonicalJson({
      designs: designs.map((d) => d.sha256),
      tracks: tracks.map((t) => t.hash),
      public: publicTracks.map((t) => t.hash),
    }),
  ).slice(0, 16);
  const set: ScoringSet = { id, seed, designs, tracks, public: publicTracks };
  sets.set(p, set);
  return set;
}

/** The set as the record keeps it: ids and hashes. */
export function setRecord(set: ScoringSet): LabScore['set'] {
  return {
    id: set.id,
    designs: set.designs.map((d) => ({ design_id: d.design_id, design_sha256: d.sha256 })),
    tracks: set.tracks.map((t) => ({ track_id: t.track.id, track_hash: t.hash })),
    public_tracks: set.public.map((t) => ({ track_id: t.track.id, track_hash: t.hash })),
  };
}

export interface RunSpec {
  set: 'scoring' | 'public';
  design_id: string;
  design: Design;
  track: Pick<LoadedTrack, 'track'>;
  track_id: string;
  kind: 'solo' | 'race';
  seed: number;
}

/** Every pair of runs of a score, in order: the scoring set's tracks, then the public ones. */
export function runSpecs(set: ScoringSet): RunSpec[] {
  const out: RunSpec[] = [];
  const add = (which: 'scoring' | 'public', tracks: { track: Track }[]): void => {
    for (const t of tracks)
      for (const d of set.designs)
        for (const kind of ['solo', 'race'] as const)
          out.push({
            set: which,
            design_id: d.design_id,
            design: d.design,
            track: t,
            track_id: t.track.id,
            kind,
            seed: hashU32(`gt3-lab-run:${set.seed}:${d.design_id}:${t.track.id}:${kind}`),
          });
  };
  add('scoring', set.tracks);
  add('public', set.public);
  return out;
}

const runKey = (r: Pick<RunSpec, 'design_id' | 'track_id' | 'kind'>): string =>
  `${r.design_id}/${r.track_id}/${r.kind}`;

function cacheGet<T>(p: Gt3, key: string): T | undefined {
  const row = p.db.prepare('SELECT value_json FROM lab_cache WHERE key = ?').get(key) as
    { value_json: string } | undefined;
  return row ? (JSON.parse(row.value_json) as T) : undefined;
}

function cachePut(p: Gt3, key: string, value: unknown): void {
  p.db
    .prepare('INSERT OR REPLACE INTO lab_cache (key, value_json) VALUES (?, ?)')
    .run(key, JSON.stringify(value));
}

/** What the cache keys of an installation's scoring depend on. */
function cacheScope(p: Gt3, set: ScoringSet): string {
  return `${set.id}:${p.simVersion}:${p.rulesetHash}`;
}

/** Where a scored race's replays are kept, by who drove it. */
export function scoreReplayDir(
  p: Gt3,
  owner: { lab: string } | 'reference' | 'standard',
  set: ScoringSet,
  spec: Pick<RunSpec, 'design_id' | 'track_id'>,
): string {
  const base =
    owner === 'reference' || owner === 'standard'
      ? join(p.dataDir, 'labs', owner, set.id)
      : join(p.dataDir, 'labs', owner.lab, 'score');
  return join(base, `${spec.design_id}--${spec.track_id}`);
}

/** The field every scored race is run behind. */
function fieldOf(p: Gt3): PairArgs['field'] {
  return p.labs.field().map((f) => ({ car_id: f.car_id, name: f.name, design: f.design }));
}

/** The standard driver's run of every pair, computed once per installation. */
export async function standardRuns(p: Gt3, set: ScoringSet): Promise<Map<string, LabRun>> {
  const key = `standard:${cacheScope(p, set)}`;
  const cached = cacheGet<Record<string, LabRun>>(p, key);
  const specs = runSpecs(set);
  if (
    cached &&
    specs.every(
      (s) =>
        cached[runKey(s)] !== undefined &&
        (s.kind === 'solo' ||
          existsSync(join(scoreReplayDir(p, 'standard', set, s), 'standard.json.gz'))),
    )
  )
    return new Map(Object.entries(cached));
  const field = fieldOf(p);
  const runs = await Promise.all(
    specs.map((s) =>
      runOne(
        p,
        {
          kind: s.kind,
          design: s.design,
          name: s.design_id,
          track: s.track,
          seed: s.seed,
          network: null,
          field: s.kind === 'race' ? field : [],
          replayDir: scoreReplayDir(p, 'standard', set, s),
          priority: 'background',
        },
        'standard',
      ),
    ),
  );
  const out: Record<string, LabRun> = {};
  specs.forEach((s, i) => (out[runKey(s)] = runs[i] as LabRun));
  cachePut(p, key, out);
  return new Map(Object.entries(out));
}

/** The committed instinct as a network of the lab: every group, 64 and 32 units. */
export function committedNetwork(): LabNetwork {
  const path = join(repoRoot(), 'crates', 'sim-core', 'src', 'driver', 'instinct', 'weights.txt');
  const inputs = LAB_INPUT_GROUPS.map((g) => g.group);
  return {
    hidden: [64, 32],
    inputs,
    parameters: labParameters([64, 32], inputs),
    weights_sha256: existsSync(path) ? sha256Hex(readFileSync(path, 'utf8')) : '0'.repeat(64),
  };
}

/**
 * The committed instinct's training configuration (schemas/examples/lab-train-config.committed.json, whose
 * training through gt3-train reproduces the committed weights), or null when the file is missing.
 */
export function committedConfig(): LabTrainConfig | null {
  const path = join(repoRoot(), 'schemas', 'examples', 'lab-train-config.committed.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as LabTrainConfig) : null;
}

/** The figures over scored runs: each pair's, the two sets', and each track's of each. */
export function scoreOf(
  set: ScoringSet,
  network: LabNetwork,
  runs: Omit<LabScoredRun, 'gap_pct' | 'lap_deficit'>[],
  at: string,
): LabScore {
  return labScoredFigures({ scored_at: at, set: setRecord(set), network, runs });
}

/**
 * Whether a stored score's runs are every run of this scoring set, so that its figures can be worked out
 * again from them with no simulation.
 */
function runsComplete(set: ScoringSet, score: LabScore): boolean {
  if (score.set.id !== set.id) return false;
  const have = new Set(score.runs.map((r) => `${r.set}/${runKey(r)}`));
  const specs = runSpecs(set);
  return have.size === specs.length && specs.every((s) => have.has(`${s.set}/${runKey(s)}`));
}

/**
 * Scores a network on the installation's scoring set and the public tracks: `weights` null for the committed
 * instinct. The network's race replays go to `owner`'s folder.
 */
export async function scoreNetwork(
  p: Gt3,
  weights: string | null,
  network: LabNetwork,
  owner: { lab: string } | 'reference',
): Promise<LabScore> {
  const set = scoringSet(p);
  const standard = await standardRuns(p, set);
  const field = fieldOf(p);
  const specs = runSpecs(set);
  const runs = await Promise.all(
    specs.map(async (s): Promise<Omit<LabScoredRun, 'gap_pct' | 'lap_deficit'>> => {
      const std = standard.get(runKey(s));
      if (!std)
        throw new ToolFailure('internal', 'A standard driver run of the scoring is missing.');
      const net = await runOne(
        p,
        {
          kind: s.kind,
          design: s.design,
          name: s.design_id,
          track: s.track,
          seed: s.seed,
          network: weights,
          field: s.kind === 'race' ? field : [],
          replayDir: scoreReplayDir(p, owner, set, s),
          priority: 'background',
        },
        'network',
      );
      return {
        set: s.set,
        design_id: s.design_id,
        track_id: s.track_id,
        kind: s.kind,
        seed: s.seed,
        network: net,
        standard: std,
      };
    }),
  );
  return scoreOf(set, network, runs, new Date().toISOString());
}

/**
 * The reference row: the committed instinct scored the same way, once per installation. A cached score of
 * earlier rules has its figures worked out again from its runs (no simulation), and is cached so.
 */
export async function referenceScore(p: Gt3): Promise<LabScore> {
  const set = scoringSet(p);
  const key = `reference:${cacheScope(p, set)}`;
  const cached = cacheGet<LabScore>(p, key);
  if (
    cached &&
    runsComplete(set, cached) &&
    runSpecs(set).every(
      (s) =>
        s.kind === 'solo' ||
        existsSync(join(scoreReplayDir(p, 'reference', set, s), 'network.json.gz')),
    )
  ) {
    if (labFiguresCurrent(cached)) return cached;
    const refigured = labScoredFigures(cached);
    cachePut(p, key, refigured);
    return refigured;
  }
  const score = await scoreNetwork(p, null, committedNetwork(), 'reference');
  cachePut(p, key, score);
  return score;
}

/** The car id of the scored car in every scored replay. */
export const SCORED_CAR_ID = LAB_CAR_ID;

export interface ScoreLabOptions {
  /**
   * Work every figure out afresh from the stored runs by the current rules (`gt3 lab score --again`). The
   * runs are simulated again only when they cannot be used: a score on another scoring set, or one missing
   * runs.
   */
  again?: boolean;
  /** Simulate every run again, then work the figures out (`gt3 lab score --again --resimulate`). */
  resimulate?: boolean;
}

/**
 * Scores a closed lab's submission (in the background after `submit`, or `gt3 lab score`). A lab already
 * scored keeps its score, unless its figures are of earlier rules (they are worked out again from its stored
 * runs), `again` (the same, whatever the rules), or `resimulate` (its runs simulated afresh).
 */
export async function scoreLab(p: Gt3, id: string, opts: ScoreLabOptions = {}): Promise<LabScore> {
  return p.serial(`lab-score:${id}`, async () => {
    const s = p.labs.load(id);
    if (s.state !== 'closed')
      throw new ToolFailure(
        'conflict',
        `Lab ${id} is still open: it is scored after its submission.`,
      );
    if (!s.submission)
      throw new ToolFailure(
        'conflict',
        `Lab ${id} closed with no submission: there is nothing to score.`,
      );
    if (s.scoring === 'scored' && s.score && !opts.resimulate) {
      if (!opts.again && labFiguresCurrent(s.score)) return s.score;
      if (runsComplete(scoringSet(p), s.score)) {
        const score = labScoredFigures(s.score);
        s.score = score;
        p.labs.save(id, s);
        return score;
      }
      // Scored on another scoring set: kept as it is unless asked (the bundle refuses it, naming --again).
      if (!opts.again) return s.score;
    }
    const job = s.jobs.find((j) => j.job_id === s.submission?.job_id);
    if (!job?.result)
      throw new ToolFailure('internal', `Lab ${id}: the submitted job has no network.`);
    s.scoring = 'pending';
    delete s.scoring_error;
    p.labs.save(id, s);
    try {
      const score = await scoreNetwork(p, p.labs.weights(id, job.job_id), job.result.network, {
        lab: id,
      });
      const after = p.labs.load(id);
      after.score = score;
      after.scoring = 'scored';
      delete after.scoring_error;
      p.labs.save(id, after);
      return score;
    } catch (err) {
      if (!p.isClosed) {
        const after = p.labs.load(id);
        after.scoring = 'failed';
        after.scoring_error = errorMessage(err);
        p.labs.save(id, after);
      }
      throw err;
    }
  });
}
