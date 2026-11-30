/**
 * The lab bundle (SPEC "The driver lab", The lab bundle): `gt3 lab export --labs <id,...> --out <dir>`. The
 * same shape as the showcase: an index (`data/lab-index.js`, showcase-lab.schema.json), one document per
 * row (`data/lab-<id>.js`, showcase-lab-entry.schema.json), the replays and the track geometry, each a
 * `__gt3Showcase.put(key, value)` file (showcaseFileText).
 *
 * Every lab in a bundle is closed and either scored or closed with no submission, so the scoring set is
 * written into it: this is the one place outside scoring that reads it.
 *
 * Size. A five-lap race replay of four cars is the bulk of a bundle, so each row keeps only its races of the
 * first scoring design (`score-01`) on each of the scoring set's tracks, with the standard driver's race of
 * the same design and track for the ghost (shared by every row). Solo runs and the public tracks are given
 * as figures only.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  agentSteps,
  compareLabRows,
  LAB_DEFAULTS,
  labConfigWords,
  labCost,
  labLayers,
  labRanks,
  type LabScore,
  type LabSession,
  type LabSummary,
  type Replay,
  type ShowcaseAgent,
  type ShowcaseLab,
  type ShowcaseLabEntry,
  type ShowcaseLabReplay,
  type ShowcaseLabRow,
  type ShowcaseLabTrackRow,
  type TeamSession,
} from '@gt3/shared';
import { ToolFailure } from './errors.js';
import type { Gt3 } from './gt3.js';
import { LAB_CAR_ID } from './lab.js';
import {
  committedConfig,
  committedNetwork,
  referenceScore,
  scoreLab,
  scoreReplayDir,
  scoringSet,
  type ScoringSet,
} from './lab-score.js';
import type { ShowcaseFile } from './team-showcase.js';
import { readJsonGz, redactNearSeatCodesIn, sha256Hex } from './util.js';

export interface LabBundle {
  files: ShowcaseFile[];
  /** Bytes of replay JSON in the bundle, and what was left out to keep it small. */
  replay_bytes: number;
  thinned: string;
}

const docFile = (rowKey: string) => `data/lab-${rowKey}.js`;
const replayFile = (runId: string) => `data/replay-${runId}.js`;
const trackFile = (trackId: string) => `data/track-${trackId}.js`;
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_');

/** The design whose races a bundle keeps. */
const KEPT_DESIGN = 'score-01';

/**
 * The most replay JSON a bundle keeps: a five-lap race of four cars with the instinct trace is about 1.5 MB,
 * so four entries and the reference row fit one scoring track's races (with the ghost) in about 9 MB.
 */
export const REPLAY_BUDGET_BYTES = 13 * 1024 * 1024;

/**
 * How many runs each median gap of a score is taken over: those with a gap (both finished; solo, both with a
 * clean lap; race, both over the same laps). The summaries' own counts.
 */
export function gapCounts(score: LabScore): NonNullable<ShowcaseLabRow['gap_counts']> {
  const n = (s: LabSummary) => ({ solo: s.solo_gap_count, race: s.race_gap_count });
  return { scoring: n(score.scoring), public: n(score.public) };
}

/** The one value every lab has, or null when they differ. */
function shared<T>(values: readonly T[]): T | null {
  const first = values[0];
  return first !== undefined && values.every((v) => v === first) ? first : null;
}

function vsReference(a: LabSummary, ref: LabSummary | null): ShowcaseLabTrackRow['vs_reference'] {
  if (!ref) return null;
  const d = (x: number | null, y: number | null) =>
    x === null || y === null ? null : Math.round((x - y) * 1000) / 1000 || 0;
  return {
    solo_gap_pts: d(a.median_solo_gap_pct, ref.median_solo_gap_pct),
    race_gap_pts: d(a.median_race_gap_pct, ref.median_race_gap_pct),
  };
}

function trackRows(set: ScoringSet, score: LabScore, ref: LabScore | null): ShowcaseLabTrackRow[] {
  const names = new Map<string, string>([
    ...set.tracks.map((t) => [t.track.id, t.name] as const),
    ...set.public.map((t) => [t.track.id, t.summary.name] as const),
  ]);
  return score.tracks.map((t) => {
    const r =
      ref?.tracks.find((x) => x.set === t.set && x.track_id === t.track_id)?.summary ?? null;
    return {
      set: t.set,
      track_id: t.track_id,
      name: names.get(t.track_id) ?? t.track_id,
      network: t.summary,
      reference: r,
      vs_reference: vsReference(t.summary, r),
    };
  });
}

/** The lab agent's steps, through the team agent's rules (team-steps.ts) over a record of its own calls. */
export function labAgent(rec: LabSession): ShowcaseAgent {
  // The steps are built as a driver's are: the lab's calls and transcripts in the places the driver's go.
  // Lab call contexts are not a team's, so they are left out and the steps say their context is not known.
  // Everything a team has and a lab does not is empty, so the team's figures of the agent are nothing.
  const shim = {
    format: 'gt3-team-session-1',
    session_id: rec.lab_id,
    config: { model: rec.model, driver: 'agent', protocol: 2 },
    driving: { model: rec.model },
    truth: null,
    audit: null,
    signoff: null,
    baseline: null,
    calls: [],
    monitor_calls: [],
    transcripts: [],
    turns: [],
    tests: [],
    monitors: [],
    answers: [],
    radio: [],
    changes: [],
    states: [],
    decisions: [],
    duty_log: [],
    private_messages: [],
    suspicions: [],
    driver_calls: rec.calls.map(({ received: _r, returned: _t, ...c }) => ({
      ...c,
      seat: 'driver',
    })),
    driver_transcripts: rec.transcripts.map((t) => ({ ...t, seat: 'driver' })),
  } as unknown as TeamSession;
  const a = agentSteps(shim, 'driver', { scrub: redactNearSeatCodesIn, sha256: sha256Hex });
  return { ...a, agent: 'lab', model: rec.model, harness: a.harness ?? rec.harness };
}

/** Waits for a lab's scoring, or scores it now; refuses a lab that is open. */
async function scoredRecord(p: Gt3, id: string): Promise<LabSession> {
  if (!p.labs.has(id)) throw new ToolFailure('not_found', `No lab ${id}.`);
  p.labs.applyDeadline(id);
  const s = p.labs.load(id);
  if (s.state !== 'closed')
    throw new ToolFailure(
      'conflict',
      `Lab ${id} is still open: a lab goes in a bundle once it has submitted or its deadline has passed, ` +
        'since the bundle shows the scoring set.',
    );
  if (s.submission) await scoreLab(p, id);
  return p.labs.record(id);
}

export interface LabBundleOptions {
  /**
   * Say the bundle is a demonstration: its labs were played by the scripted mock lab agent (the web
   * package's lab fixture). The lab record does not say so itself yet.
   */
  demonstration?: boolean;
}

/** Builds the lab bundle of these labs: the leaderboard with the reference row, documents and replays. */
export async function buildLabBundle(
  p: Gt3,
  labIds: readonly string[],
  opts: LabBundleOptions = {},
): Promise<LabBundle> {
  const ids = [...new Set(labIds)];
  if (ids.length === 0) throw new ToolFailure('invalid_arguments', 'Name at least one lab.');
  const records: LabSession[] = [];
  for (const id of ids) records.push(await scoredRecord(p, id));
  const set = scoringSet(p);
  const ref = await referenceScore(p);
  for (const r of records)
    if (r.score && r.score.set.id !== set.id)
      throw new ToolFailure(
        'conflict',
        `Lab ${r.lab_id} was scored on another scoring set (${r.score.set.id}); score it again with gt3 lab score --again.`,
      );

  const files: ShowcaseFile[] = [];
  const replays = new Map<string, Replay>();
  const replayTracks = new Set<string>();
  let replayBytes = 0;
  const loaded = new Map<string, Replay | undefined>();
  const load = (path: string): Replay | undefined => {
    if (!loaded.has(path))
      loaded.set(path, existsSync(path) ? readJsonGz<Replay>(path) : undefined);
    return loaded.get(path);
  };
  const keepReplay = (runId: string, path: string): boolean => {
    if (replays.has(runId)) return true;
    const replay = load(path);
    if (!replay) return false;
    replays.set(runId, replay);
    return true;
  };
  const netPathOf = (owner: { lab: string } | 'reference', trackId: string) =>
    join(
      scoreReplayDir(p, owner, set, { design_id: KEPT_DESIGN, track_id: trackId }),
      'network.json.gz',
    );
  const stdPathOf = (trackId: string) =>
    join(
      scoreReplayDir(p, 'standard', set, { design_id: KEPT_DESIGN, track_id: trackId }),
      'standard.json.gz',
    );

  // How many scoring tracks' races fit: one at least, then each further track while every row's race on it
  // and its ghost keep the replays under the budget.
  const owners: ({ lab: string } | 'reference')[] = [
    ...records.filter((r) => r.score !== null).map((r) => ({ lab: r.lab_id })),
    'reference',
  ];
  const bytesOf = (path: string) => {
    const r = load(path);
    return r ? Buffer.byteLength(JSON.stringify(r)) : 0;
  };
  const keptTracks: string[] = [];
  let planned = 0;
  for (const t of set.tracks) {
    const cost =
      owners.reduce((a, o) => a + bytesOf(netPathOf(o, t.track.id)), 0) +
      bytesOf(stdPathOf(t.track.id));
    if (keptTracks.length > 0 && planned + cost > REPLAY_BUDGET_BYTES) break;
    planned += cost;
    keptTracks.push(t.track.id);
  }

  /** The kept races of a row: the network's on each scoring track, the standard driver's as the ghost. */
  const rowReplays = (owner: { lab: string } | 'reference', score: LabScore, key: string) => {
    const out: ShowcaseLabReplay[] = [];
    for (const t of set.tracks.filter((x) => keptTracks.includes(x.track.id))) {
      const run = score.runs.find(
        (r) =>
          r.set === 'scoring' &&
          r.kind === 'race' &&
          r.design_id === KEPT_DESIGN &&
          r.track_id === t.track.id,
      );
      if (!run) continue;
      const runId = `lab-${safe(key)}-${safe(KEPT_DESIGN)}-${safe(t.track.id)}`;
      const ghostId = `lab-standard-${safe(KEPT_DESIGN)}-${safe(t.track.id)}`;
      const netPath = netPathOf(owner, t.track.id);
      const stdPath = stdPathOf(t.track.id);
      if (!keepReplay(runId, netPath) || !keepReplay(ghostId, stdPath)) continue;
      replayTracks.add(t.track.id);
      out.push({
        run_id: runId,
        set: 'scoring',
        design_id: KEPT_DESIGN,
        track_id: t.track.id,
        car_id: LAB_CAR_ID,
        file: replayFile(runId),
        ghost_run_id: ghostId,
        ghost_file: replayFile(ghostId),
        ghost_car_id: LAB_CAR_ID,
        network: run.network,
        standard: run.standard,
        gap_pct: run.gap_pct,
        lap_deficit: run.lap_deficit,
      });
    }
    return out;
  };

  // Rows: the scored entries and the reference row ranked together, then the labs with no submission.
  const scored = records.filter((r) => r.score !== null);
  const unscored = records.filter((r) => r.score === null);
  const ranked = [
    ...scored.map((r) => ({
      rec: r,
      score: r.score as LabScore,
      tie: r.lab_id,
    })),
    { rec: null, score: ref, tie: '~reference' },
  ].sort((a, b) =>
    compareLabRows(
      { scoring: a.score.scoring, tie: a.tie },
      { scoring: b.score.scoring, tie: b.tie },
    ),
  );
  const leaderboard: ShowcaseLabRow[] = [];
  const refConfig = committedConfig();
  const ranks = labRanks(ranked.map((r) => ({ entry: r.rec !== null, scoring: r.score.scoring })));
  const budgetUsed = (r: LabSession) => r.budget.used;
  for (const [i, row] of ranked.entries()) {
    if (row.rec) {
      const { rank, tied } = ranks[i] as { rank: number | null; tied: boolean };
      leaderboard.push({
        rank,
        tied,
        kind: 'entry',
        lab_id: row.rec.lab_id,
        model: row.rec.model,
        harness: row.rec.harness,
        submitted: true,
        network: row.score.network,
        scoring: row.score.scoring,
        public: row.score.public,
        gap_counts: gapCounts(row.score),
        jobs: row.rec.jobs.length,
        budget_laps: row.rec.budget.laps,
        budget_used: budgetUsed(row.rec),
        document: docFile(row.rec.lab_id),
      });
    } else
      leaderboard.push({
        rank: null,
        tied: false,
        kind: 'reference',
        lab_id: null,
        model: null,
        harness: null,
        submitted: true,
        network: committedNetwork(),
        scoring: ref.scoring,
        public: ref.public,
        gap_counts: gapCounts(ref),
        jobs: 0,
        budget_laps: null,
        // The committed instinct's own training, as a lab would have been charged for it.
        budget_used: refConfig ? labCost(refConfig) : null,
        document: docFile('reference'),
      });
  }
  for (const r of [...unscored].sort((a, b) => (a.lab_id < b.lab_id ? -1 : 1)))
    leaderboard.push({
      rank: null,
      tied: false,
      kind: 'entry',
      lab_id: r.lab_id,
      model: r.model,
      harness: r.harness,
      submitted: false,
      network: null,
      scoring: null,
      public: null,
      gap_counts: null,
      jobs: r.jobs.length,
      budget_laps: r.budget.laps,
      budget_used: budgetUsed(r),
      document: docFile(r.lab_id),
    });

  // Documents.
  for (const r of records) {
    const network = r.score?.network ?? null;
    const doc: ShowcaseLabEntry = {
      format: 'gt3-showcase-lab-entry-1',
      kind: 'entry',
      lab: { ...r, jobs: [], calls: [], transcripts: [] },
      jobs: r.jobs.map((job) => ({ job, config_words: labConfigWords(job.config) })),
      network,
      layers: network ? labLayers(network.hidden, network.inputs) : [],
      tracks: r.score ? trackRows(set, r.score, ref) : [],
      agent: labAgent(r),
      replays: r.score ? rowReplays({ lab: r.lab_id }, r.score, r.lab_id) : [],
    };
    files.push({ path: docFile(r.lab_id), key: `lab/${r.lab_id}`, value: doc });
  }
  const refNet = committedNetwork();
  const refDoc: ShowcaseLabEntry = {
    format: 'gt3-showcase-lab-entry-1',
    kind: 'reference',
    lab: null,
    jobs: [],
    network: refNet,
    layers: labLayers(refNet.hidden, refNet.inputs),
    tracks: trackRows(set, ref, null),
    agent: null,
    replays: rowReplays('reference', ref, 'reference'),
  };
  files.push({ path: docFile('reference'), key: 'lab/reference', value: refDoc });

  for (const [runId, replay] of [...replays].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    files.push({ path: replayFile(runId), key: `replay/${runId}`, value: replay });
    replayBytes += Buffer.byteLength(JSON.stringify(replay));
  }
  const trackIds = [...replayTracks].sort();
  const geometry = new Map<string, { name: string; geometry: unknown }>([
    ...set.tracks.map((t) => [t.track.id, { name: t.name, geometry: t.geometry }] as const),
    ...set.public.map((t) => [t.track.id, { name: t.summary.name, geometry: t.geometry }] as const),
  ]);
  const tracks: ShowcaseLab['tracks'] = [];
  for (const id of trackIds) {
    const g = geometry.get(id);
    if (!g) continue;
    files.push({ path: trackFile(id), key: `track/${id}`, value: g.geometry });
    tracks.push({ track_id: id, name: g.name, geometry: trackFile(id) });
  }

  // The opening copy may say the labs shared a budget only when they did.
  const budget = shared(records.map((r) => r.budget.laps));
  const index: ShowcaseLab = {
    format: 'gt3-showcase-lab-1',
    generated_at: new Date().toISOString(),
    sim_version: p.simVersion,
    ruleset: p.ruleset.id,
    demonstration: opts.demonstration === true,
    labs: { total: records.length, submitted: scored.length },
    budgets_equal: budget !== null,
    budget_laps: budget,
    practice_budget: shared(records.map((r) => r.practice_budget)),
    solo_laps: LAB_DEFAULTS.solo_laps,
    race_laps: LAB_DEFAULTS.race_laps,
    scoring_set: {
      id: set.id,
      size: {
        designs: set.designs.length,
        tracks: set.tracks.length,
        solo_runs: set.designs.length * set.tracks.length,
        races: set.designs.length * set.tracks.length,
      },
      designs: set.designs.map((d) => ({ design_id: d.design_id, design: d.design })),
      tracks: set.tracks.map((t) => ({ track_id: t.track.id, name: t.name })),
      public_tracks: set.public.map((t) => ({ track_id: t.track.id, name: t.summary.name })),
    },
    field: p.labs.field().map((f) => ({ car_id: f.car_id, name: f.name, baseline: f.baseline })),
    leaderboard,
    tracks,
  };
  files.unshift({ path: 'data/lab-index.js', key: 'lab-index', value: index });
  return {
    files,
    replay_bytes: replayBytes,
    thinned:
      `Each row keeps its race of ${KEPT_DESIGN} on ${keptTracks.length} of the ${set.tracks.length} scoring ` +
      `tracks (${keptTracks.join(', ')}), with the standard driver's race of each as the ghost, as many as fit ` +
      `${REPLAY_BUDGET_BYTES / 1024 / 1024} MiB of replays; its other races, its solo runs and the public ` +
      'tracks are figures only.',
  };
}
