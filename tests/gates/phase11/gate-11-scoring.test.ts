/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- records and bundles are read as untyped JSON on purpose */
/**
 * BUILD "Phase 11", item 4: "Scoring a network twice gives the same figures; the figures of a
 * scripted lab (a mock agent that trains and submits) match values worked out in the test from the
 * same runs; the committed instinct's reference row is scored on the same set; a lab with no
 * submission is shown as not submitted." And the data half of item 5: the lab bundle as
 * `gt3 lab export` writes it (the browser half is tests/e2e/gate-11-lab-bundle.spec.ts).
 *
 * One installation, scored on a scoring set of 2 designs and 1 generated track (and the public
 * tracks, reported apart; the full size is measured in gate-11-full-scoring.serial.ts):
 *
 * - E: a lab this file's scripted agent plays: a refused configuration, a job of 128 training laps,
 *   two practices, the submission.
 * - M: a lab `gt3 lab play-mock` plays (the product's scripted mock lab agent).
 * - X, T1, T2: labs that run one job each and submit it (MORE).
 * - N: a lab that is joined and closed by the operator with no submission.
 *
 * Every scored pair of the five entries is re-simulated here on the WASM build, the network's run
 * with the job's weights file and the standard driver's on the same run, and the committed
 * instinct's on the same run for the reference row; every run's figures, every gap and lap deficit, every summary (per
 * set and per track), the reference row's figures, the differences against it, and the leaderboard's
 * order and ranks are worked out here (support-figures.ts) and compared with the record and the bundle.
 *
 * The installation's secret is pinned (SECRET), so the scoring set is the same on every run. It is
 * one under which, with E's network (its job is deterministic), E finishes public races a lap or more
 * down: review 33's must-fix 1, a race pair both cars finished over different numbers of laps, which
 * docs/API.md (Scoring) says has no gap and is counted apart (`races_unequal_distance`). Three more
 * entries (MORE: X, T1, T2) give the leaderboard shared ranks that skip: 1, 2, 2, 4, 4.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schemaErrors } from '../support/product.js';
import { WasmPool } from '../support/wasm-pool.mjs';
import {
  agentFor,
  createLab,
  filesUnder,
  readLabBundle,
  record,
  repoRoot,
  sha256,
  smallConfig,
  startLabServer,
  untilJobEnds,
  untilScored,
  weightsOf,
  type Json,
  type LabServer,
} from './support-lab.js';
import {
  compareKeys,
  expectClose,
  gapOf,
  keyOf,
  lapDeficitOf,
  ranksOf,
  simulate,
  specsOf,
  summaryOf,
  type RunSpec,
} from './support-figures.js';

const SIZE = { designs: 2, tracks: 1 };
/** The installation's secret: a set under which E finishes races lapped (see the header). */
const SECRET = 'f9e9031aa6fd5ce886bb6a1e6e09b0c86888b835cbcdfcbd0c0faef52e1f0468';

let server: LabServer;
let pool: WasmPool;
let e: Json;
let m: Json;
let n: Json;
let eAgain: Json;
let bundleDir: string;
let bundle: Map<string, Json>;
let index: Json;
let specs: Map<string, RunSpec>;
const ids: Record<string, string> = {};
const codes: Record<string, string> = {};
/** Re-simulated runs: by spec key, the standard driver's and the committed instinct's. */
const standard = new Map<string, Json>();
const reference = new Map<string, Json>();
/** E's pairs as re-simulated here (checkRuns). */
let ePairs: Json[] = [];
/** The records of X, T1 and T2. */
const more: Record<string, Json> = {};

const E_CONFIG = smallConfig({
  seed: 314,
  hidden: [32, 16],
  inputs: ['car_dynamics', 'line', 'profile', 'landmarks', 'tires'],
  iterations: 4,
  runs: 16,
  laps: 2,
  training_cars: { reference: true, baselines: true, random_designs: 8, redraw: true },
  tracks: { public: ['copper-quay', 'hollow-ridge', 'long-reach'], generated: 1 },
  race_share: 0.3,
  fit: { epochs: 3, final_epochs: 5, lr_start: 0.003, lr_end: 0.0003, batch: 256 },
});

/**
 * Three more entries, each a job and a submission, chosen (by trying configurations against SECRET's
 * set beforehand) so that the leaderboard has every kind of rank: X finishes both races of the scoring
 * set; T1 and T2, different networks, each finish one race of it, a lap or more down, so each has no
 * median race gap and they tie (under the old rule each would have had a gap from its shorter total
 * time, and they would not have tied); E and M finish none. Ranks 1, 2, 2, 4, 4.
 */
const MORE: Record<'x' | 't1' | 't2', { lab: number; config: Json }> = {
  x: { lab: 311, config: { ...E_CONFIG, seed: 401, iterations: 8 } },
  t1: { lab: 312, config: { ...E_CONFIG, seed: 402, iterations: 8 } },
  t2: { lab: 313, config: { ...E_CONFIG, seed: 317 } },
};

beforeAll(async () => {
  const dataDir = join(repoRoot, '.tmp', 'qa', `gate11-scoring-${randomBytes(4).toString('hex')}`);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    join(dataDir, 'team-secret'),
    `${SECRET}
`,
    { mode: 0o600 },
  );
  server = await startLabServer('gate11-scoring', {
    scoringSize: SIZE,
    holdClock: false,
    threads: 4,
    dataDir,
  });
  expect(readFileSync(join(server.dataDir, 'team-secret'), 'utf8').trim()).toBe(SECRET);
  pool = new WasmPool(2);

  // E, by this file's script.
  const eLab = await createLab(server, { seed: 301, model: 'qa11-model-e', harness: 'codex_cli' });
  ids.e = eLab.id;
  codes.e = eLab.code;
  const ea = agentFor(server, eLab);
  const joined = await ea.must('join_lab');
  await ea.call('train', { config: smallConfig({ iterations: 0 }) });
  const t = await ea.must('train', { config: E_CONFIG, note: 'qa11 scoring' });
  const job = await untilJobEnds(ea, t.job_id, 1_200_000);
  if (job.state !== 'done') throw new Error(`E's job ended ${job.state}: ${job.error}`);
  await ea.must('practice', {
    job_id: t.job_id,
    track_id: 'copper-quay',
    design: 'reference',
    kind: 'solo',
  });
  await ea.must('practice', {
    job_id: t.job_id,
    track_id: 'hollow-ridge',
    design: joined.baseline_entries[0].entry_id,
    kind: 'race',
  });
  await ea.must('submit', { job_id: t.job_id, note: 'qa11 scoring' });

  // M, by the product's mock lab agent.
  const mLab = await createLab(server, { seed: 302, model: 'qa11-model-m' });
  ids.m = mLab.id;
  codes.m = mLab.code;
  const pm = await server.cli(['lab', 'play-mock', mLab.id, '--from', mLab.folder], 1_200_000);
  if (pm.code !== 0) throw new Error(`play-mock failed:\n${pm.stdout}\n${pm.stderr}`);

  // X, T1 and T2: a job each, submitted.
  for (const [k, { lab: seed, config }] of Object.entries(MORE)) {
    const lab = await createLab(server, { seed, model: `qa11-model-${k}` });
    ids[k] = lab.id;
    codes[k] = lab.code;
    const a = agentFor(server, lab);
    await a.must('join_lab');
    const tj = await a.must('train', { config, note: `qa11 ${k}` });
    const j = await untilJobEnds(a, tj.job_id, 1_200_000);
    if (j.state !== 'done') throw new Error(`${k}'s job ended ${j.state}: ${j.error}`);
    await a.must('submit', { job_id: tj.job_id });
  }

  // N, closed with no submission.
  const nLab = await createLab(server, { seed: 303, model: 'qa11-model-n' });
  ids.n = nLab.id;
  codes.n = nLab.code;
  const na = agentFor(server, nLab);
  await na.must('join_lab');
  const nt = await na.must('train', { config: smallConfig({ seed: 33 }) });
  await untilJobEnds(na, nt.job_id);
  const closed = await server.cli(['lab', 'close', nLab.id]);
  if (closed.code !== 0) throw new Error(`lab close failed: ${closed.stderr}`);

  e = await untilScored(server, ids.e);
  m = await untilScored(server, ids.m);
  for (const k of Object.keys(MORE)) more[k] = await untilScored(server, ids[k]!);
  n = await record(server, ids.n);

  // Scored again, afresh.
  const again = await server.cli(['lab', 'score', ids.e, '--again'], 1_500_000);
  if (again.code !== 0)
    throw new Error(`lab score --again failed:\n${again.stdout}\n${again.stderr}`);
  eAgain = await untilScored(server, ids.e);

  bundleDir = join(server.dir, 'bundle');
  const ex = await server.cli(
    ['lab', 'export', '--labs', Object.values(ids).join(','), '--out', bundleDir],
    900_000,
  );
  if (ex.code !== 0) throw new Error(`lab export failed:\n${ex.stdout}\n${ex.stderr}`);
  bundle = readLabBundle(bundleDir);
  index = bundle.get('lab-index');
  specs = await specsOf(pool, e.score, index);
}, 2_400_000);

afterAll(async () => {
  await pool?.close();
  await server?.stop();
});

/** Re-simulates a lab's scored pairs and compares every run and gap; returns the pairs as computed. */
async function checkRuns(rec: Json): Promise<Json[]> {
  const weights = weightsOf(server, rec.lab_id, rec.submission.job_id);
  expect(sha256(weights)).toBe(rec.score.network.weights_sha256);
  const pairs: Json[] = [];
  for (const r of rec.score.runs) {
    const key = keyOf(r);
    const spec = specs.get(key)!;
    expect(spec, key).toBeDefined();
    expect(r.seed).toBe(spec.seed);
    const net = (await simulate(pool, spec, index.field, weights)).run;
    if (!standard.has(key))
      standard.set(key, (await simulate(pool, spec, index.field, undefined)).run);
    const std = standard.get(key)!;
    expectClose(r.network, net, `${rec.lab_id} ${key} network`);
    expectClose(r.standard, std, `${rec.lab_id} ${key} standard`);
    const gap = gapOf(r.kind, net, std);
    if (gap === null) expect(r.gap_pct, `${key} gap`).toBeNull();
    else expectClose(r.gap_pct, gap, `${key} gap`);
    expect(r.lap_deficit, `${key} lap deficit`).toBe(lapDeficitOf(net, std));
    pairs.push({ ...r, network: net, standard: std, gap_pct: gap });
  }
  return pairs;
}

function checkSummaries(score: Json, pairs: Json[], what: string): void {
  expectClose(
    score.scoring,
    summaryOf(pairs.filter((p) => p.set === 'scoring')),
    `${what} scoring`,
  );
  expectClose(score.public, summaryOf(pairs.filter((p) => p.set === 'public')), `${what} public`);
  const tracks = [...new Set(pairs.map((p) => `${p.set}/${p.track_id}`))];
  expect(score.tracks.map((t: Json) => `${t.set}/${t.track_id}`).sort()).toEqual(tracks.sort());
  for (const t of score.tracks)
    expectClose(
      t.summary,
      summaryOf(pairs.filter((p) => p.set === t.set && p.track_id === t.track_id)),
      `${what} ${t.set}/${t.track_id}`,
    );
}

describe('gate 11, scoring', () => {
  it('the scoring set has the size asked for, the same for every lab, and every pair is scored', () => {
    expect(e.scoring).toBe('scored');
    expect(m.scoring).toBe('scored');
    expect(e.score.set).toEqual(m.score.set);
    expect(e.score.set.designs).toHaveLength(SIZE.designs);
    expect(e.score.set.tracks).toHaveLength(SIZE.tracks);
    const publicIds = e.score.set.public_tracks.map((t: Json) => t.track_id).sort();
    expect(publicIds).toEqual(['copper-quay', 'hollow-ridge', 'long-reach']);
    // Every design on every track, solo and race: the scoring tracks, then the public ones apart.
    const want: string[] = [];
    for (const d of e.score.set.designs)
      for (const [set, ts] of [
        ['scoring', e.score.set.tracks],
        ['public', e.score.set.public_tracks],
      ] as const)
        for (const t of ts)
          for (const kind of ['solo', 'race'])
            want.push(`${set}/${d.design_id}/${t.track_id}/${kind}`);
    expect(e.score.runs.map(keyOf).sort()).toEqual(want.sort());
    expect(m.score.runs.map(keyOf).sort()).toEqual(want.sort());
  });

  it('scoring a network twice gives the same figures', () => {
    const strip = (s: Json) => ({ ...s, scored_at: null });
    expect(strip(eAgain.score)).toEqual(strip(e.score));
  });

  it('the score says it is worked out by the current rules (figures_version 2)', () => {
    expect(e.score.figures_version).toBe(2);
    expect(m.score.figures_version).toBe(2);
    expect(eAgain.score.figures_version).toBe(2);
  });

  it("the scripted lab's runs and gaps are the runs re-simulated here", async () => {
    const pairs = await checkRuns(e);
    ePairs = pairs;
    checkSummaries(e.score, pairs, 'E');
    // The same runs give the network's figures in the bundle's leaderboard row.
    const row = index.leaderboard.find((r: Json) => r.lab_id === ids.e);
    expect(row.scoring).toEqual(e.score.scoring);
    expect(row.public).toEqual(e.score.public);
    expect(row.network).toEqual(e.score.network);
    expect(row.gap_counts).toEqual({
      scoring: { solo: e.score.scoring.solo_gap_count, race: e.score.scoring.race_gap_count },
      public: { solo: e.score.public.solo_gap_count, race: e.score.public.race_gap_count },
    });
  }, 1_200_000);

  it('a race both cars finished over different numbers of laps has no gap, keeps its lap deficit, and is counted apart', () => {
    // docs/API.md, Scoring: "A race gap is ... null unless both finished over the same number of
    // laps ... the races both finished over different distances (`races_unequal_distance`), left out
    // of both [the median race gap and its count]". From E's runs as re-simulated here.
    expect(ePairs.length, "E's pairs were re-simulated").toBe(e.score.runs.length);
    const races = ePairs.filter((p) => p.kind === 'race');
    const bothFinished = (p: Json) =>
      p.network.status === 'finished' && p.standard.status === 'finished';
    const unequal = races.filter(
      (p) => bothFinished(p) && p.network.laps_completed !== p.standard.laps_completed,
    );
    expect(
      unequal.length,
      'under SECRET, E finishes a race over fewer laps than the standard driver',
    ).toBeGreaterThan(0);
    for (const p of unequal) {
      const r = e.score.runs.find((x: Json) => keyOf(x) === keyOf(p));
      expect(r.network.status).toBe('finished');
      expect(r.standard.status).toBe('finished');
      expect(r.gap_pct, `${keyOf(p)}: no gap over unequal distance`).toBeNull();
      expect(r.lap_deficit).toBe(p.standard.laps_completed - p.network.laps_completed);
      expect(r.lap_deficit).not.toBe(0);
      const naive =
        ((p.network.total_time_s - p.standard.total_time_s) / p.standard.total_time_s) * 100;
      console.log(
        `${keyOf(p)}: network ${p.network.laps_completed} laps in ${p.network.total_time_s} s, ` +
          `standard ${p.standard.laps_completed} in ${p.standard.total_time_s} s; lap deficit ` +
          `${r.lap_deficit}; the total times alone would read ${naive.toFixed(3)}%`,
      );
    }
    // The network was the car lapped: it covered less distance.
    expect(unequal.some((p) => p.standard.laps_completed - p.network.laps_completed > 0)).toBe(
      true,
    );
    // Counted apart in every summary that holds such a race, and left out of the race median's count.
    const groups: [string, Json, Json[]][] = [
      ['scoring', e.score.scoring, races.filter((p) => p.set === 'scoring')],
      ['public', e.score.public, races.filter((p) => p.set === 'public')],
      ...e.score.tracks.map((t: Json): [string, Json, Json[]] => [
        `${t.set}/${t.track_id}`,
        t.summary,
        races.filter((p) => p.set === t.set && p.track_id === t.track_id),
      ]),
    ];
    for (const [what, summary, rs] of groups) {
      const apart = rs.filter((p) => unequal.includes(p)).length;
      const measured = rs.filter(
        (p) => bothFinished(p) && p.network.laps_completed === p.standard.laps_completed,
      ).length;
      expect(summary.races_unequal_distance, `${what}: races of unequal distance`).toBe(apart);
      expect(summary.race_gap_count, `${what}: races the median is over`).toBe(measured);
      expect(summary.race_gap_count + summary.races_unequal_distance, what).toBe(
        rs.filter(bothFinished).length,
      );
      if (measured === 0) expect(summary.median_race_gap_pct, what).toBeNull();
    }
  });

  it("the mock lab's runs and gaps are the runs re-simulated here", async () => {
    const pairs = await checkRuns(m);
    checkSummaries(m.score, pairs, 'M');
    // Its standard-driver runs are the same runs as E's.
    for (const r of m.score.runs) {
      const other = e.score.runs.find((x: Json) => keyOf(x) === keyOf(r));
      expect(r.standard).toEqual(other.standard);
    }
  }, 1_200_000);

  it("X's, T1's and T2's runs and gaps are the runs re-simulated here", async () => {
    for (const k of Object.keys(MORE)) {
      expect(more[k].scoring, k).toBe('scored');
      expect(more[k].score.set).toEqual(e.score.set);
      checkSummaries(more[k].score, await checkRuns(more[k]), k.toUpperCase());
    }
  }, 1_200_000);

  it('the reference row is the committed instinct, scored on the same set and runs', async () => {
    const row = index.leaderboard.find((r: Json) => r.kind === 'reference');
    expect(row).toBeDefined();
    expect(row.rank).toBeNull();
    expect(row.lab_id).toBeNull();
    expect(row.submitted).toBe(true);
    expect(row.network.hidden).toEqual([64, 32]);
    expect(row.network.parameters).toBe(7235);
    const pairs: Json[] = [];
    for (const r of e.score.runs) {
      const key = keyOf(r);
      const spec = specs.get(key)!;
      const ref = (await simulate(pool, spec, index.field, null)).run;
      reference.set(key, ref);
      const std = standard.get(key) ?? (await simulate(pool, spec, index.field, undefined)).run;
      pairs.push({ ...r, network: ref, standard: std, gap_pct: gapOf(r.kind, ref, std) });
    }
    expectClose(
      row.scoring,
      summaryOf(pairs.filter((p) => p.set === 'scoring')),
      'reference scoring',
    );
    expectClose(row.public, summaryOf(pairs.filter((p) => p.set === 'public')), 'reference public');
    // The reference row's document, and the differences against it in E's.
    const refDoc = bundle.get('lab/reference');
    expect(refDoc.kind).toBe('reference');
    expect(refDoc.lab).toBeNull();
    expect(refDoc.agent).toBeNull();
    const eDoc = bundle.get(`lab/${ids.e}`);
    for (const t of eDoc.tracks) {
      const mine = summaryOf(
        e.score.runs.filter((p: Json) => p.set === t.set && p.track_id === t.track_id),
      );
      expectClose(t.network, mine, `E ${t.set}/${t.track_id}`);
      const theirs = summaryOf(pairs.filter((p) => p.set === t.set && p.track_id === t.track_id));
      expectClose(t.reference, theirs, `reference ${t.set}/${t.track_id}`);
      const diff = (a: number | null, b: number | null) =>
        a === null || b === null ? null : a - b;
      const want = {
        solo_gap_pts: diff(mine.median_solo_gap_pct, theirs.median_solo_gap_pct),
        race_gap_pts: diff(mine.median_race_gap_pct, theirs.median_race_gap_pct),
      };
      if (t.vs_reference === null) expect(want).toEqual({ solo_gap_pts: null, race_gap_pts: null });
      else expectClose(t.vs_reference, want, `E vs reference ${t.set}/${t.track_id}`, 0.0011);
    }
  }, 1_200_000);

  it('the leaderboard ranks by races finished, then the median race gap; equal entries share a rank; a lab with no submission comes last, unranked', () => {
    const rows = index.leaderboard;
    expect(rows.map((r: Json) => r.lab_id ?? 'reference').sort()).toEqual(
      [...Object.values(ids), 'reference'].sort(),
    );
    for (const r of rows)
      console.log(
        `${r.rank ?? '-'}${r.tied ? ' (tied)' : ''} ${r.lab_id ?? 'reference'}: scoring ${JSON.stringify(r.scoring)} public ${JSON.stringify(r.public)}`,
      );
    const scored = rows.filter((r: Json) => r.submitted);
    expect(rows.slice(0, scored.length)).toEqual(scored);
    // In the order of the keys: races finished on the scoring set (more first), then the median race
    // gap there (smaller first, none last). Rows equal on both are shown by lab id, the reference
    // row after the entries it ties (showcase-lab.schema.json, `leaderboard`).
    for (let i = 1; i < scored.length; i++) {
      const [a, b] = [scored[i - 1], scored[i]];
      const what = `${a.lab_id ?? 'reference'} before ${b.lab_id ?? 'reference'}`;
      const c = compareKeys(a, b);
      expect(c, what).toBeLessThanOrEqual(0);
      if (c === 0 && a.kind === 'entry' && b.kind === 'entry')
        expect(a.lab_id < b.lab_id, `${what}: tied entries by lab id`).toBe(true);
      if (c === 0) expect(a.kind === 'reference' && b.kind === 'entry', what).toBe(false);
    }
    // Ranks among the entries only: one more than the entries strictly ahead (1, 2, 2, 4), `tied`
    // when another entry shares it; the reference row takes none and counts for no one's.
    const entries = scored.filter((r: Json) => r.kind === 'entry');
    expect(entries.map((r: Json) => ({ rank: r.rank, tied: r.tied }))).toEqual(ranksOf(entries));
    const ref = rows.find((r: Json) => r.kind === 'reference');
    expect({ rank: ref.rank, tied: ref.tied }).toEqual({ rank: null, tied: false });
    // Every row's gap counts are its summaries'.
    for (const r of scored)
      expect(r.gap_counts, r.lab_id ?? 'reference').toEqual({
        scoring: { solo: r.scoring.solo_gap_count, race: r.scoring.race_gap_count },
        public: { solo: r.public.solo_gap_count, race: r.public.race_gap_count },
      });
    // Under SECRET (see MORE): X first alone; T1 and T2 share 2nd, each over one race of the scoring
    // set finished a lap or more down, so with no median race gap; the next rank skips to 4, shared
    // by E and M, which finished none.
    const byId = (k: string) => rows.find((r: Json) => r.lab_id === ids[k]);
    const got = Object.fromEntries(
      ['x', 't1', 't2', 'e', 'm'].map((k) => [k, { rank: byId(k).rank, tied: byId(k).tied }]),
    );
    expect(got).toEqual({
      x: { rank: 1, tied: false },
      t1: { rank: 2, tied: true },
      t2: { rank: 2, tied: true },
      e: { rank: 4, tied: true },
      m: { rank: 4, tied: true },
    });
    for (const k of ['t1', 't2']) {
      expect(byId(k).scoring, k).toMatchObject({
        races_finished: 1,
        median_race_gap_pct: null,
        race_gap_count: 0,
        races_unequal_distance: 1,
      });
    }
    expect(byId('x').scoring.races_finished).toBe(2);
    // N: shown, not submitted, after every scored row, with nothing scored.
    const last = rows[rows.length - 1];
    expect(last.lab_id).toBe(ids.n);
    expect(last).toMatchObject({
      kind: 'entry',
      rank: null,
      tied: false,
      submitted: false,
      network: null,
      scoring: null,
      public: null,
    });
    expect(last.jobs).toBe(1);
    expect(last.model).toBe('qa11-model-n');
    expect(n.scoring).toBe('not_submitted');
    expect(n.submission).toBeNull();
    expect(n.score).toBeNull();
    expect(n.closed_by).toBe('operator');
    // The entries carry their labels.
    const eRow = rows.find((r: Json) => r.lab_id === ids.e);
    expect(eRow).toMatchObject({
      model: 'qa11-model-e',
      harness: 'codex_cli',
      jobs: 1,
      budget_used: 128,
    });
  });
});

describe('gate 11, the lab bundle as written', () => {
  it('every document matches its schema', () => {
    expect(schemaErrors('showcase-lab.schema.json', index)).toEqual([]);
    for (const [key, doc] of bundle)
      if (key.startsWith('lab/'))
        expect(schemaErrors('showcase-lab-entry.schema.json', doc), key).toEqual([]);
      else if (key.startsWith('replay/'))
        expect(schemaErrors('replay.schema.json', doc), key).toEqual([]);
      else if (key.startsWith('track/'))
        expect(schemaErrors('track-geometry.schema.json', doc), key).toEqual([]);
    for (const rec of [e, m, n])
      expect(schemaErrors('lab-session.schema.json', rec), rec.lab_id).toEqual([]);
  });

  it('it reveals the scoring set and the field, and every row has its document', () => {
    expect(index.scoring_set.id).toBe(e.score.set.id);
    // What the opening copy may say (review 33, must-fix 5): the labs and how many submitted, the
    // shared budget only when every lab had the same one, and the runs every network drove.
    const recs = [e, m, ...Object.values(more), n];
    expect(index.labs).toEqual({ total: recs.length, submitted: recs.length - 1 });
    const budgets = new Set(recs.map((r) => r.budget.laps));
    expect(budgets.size).toBe(1);
    expect(index.budgets_equal).toBe(true);
    expect(index.budget_laps).toBe(e.budget.laps);
    expect(index.practice_budget).toBe(e.practice_budget);
    for (const r of index.leaderboard)
      if (r.kind === 'entry') expect(r.budget_laps, r.lab_id).toBe(e.budget.laps);
    expect(index.scoring_set.size).toEqual({
      designs: SIZE.designs,
      tracks: SIZE.tracks,
      solo_runs: SIZE.designs * SIZE.tracks,
      races: SIZE.designs * SIZE.tracks,
    });
    expect(index.scoring_set.designs.map((d: Json) => d.design_id)).toEqual(
      e.score.set.designs.map((d: Json) => d.design_id),
    );
    expect(index.scoring_set.tracks.map((t: Json) => t.track_id)).toEqual(
      e.score.set.tracks.map((t: Json) => t.track_id),
    );
    expect(index.field.map((f: Json) => f.car_id)).toEqual([
      'baseline-optimizer-20',
      'baseline-reference',
      'baseline-random',
    ]);
    const files = new Set(filesUnder(bundleDir));
    for (const row of index.leaderboard) {
      expect(files.has(row.document.path ?? row.document), JSON.stringify(row.document)).toBe(true);
    }
    for (const t of index.tracks) expect(files.has(t.geometry.path ?? t.geometry)).toBe(true);
  });

  it("an entry's document: its jobs with their configuration, its network's layers, its steps", () => {
    const doc = bundle.get(`lab/${ids.e}`);
    expect(doc.kind).toBe('entry');
    expect(doc.lab.lab_id).toBe(ids.e);
    expect(doc.lab.jobs).toEqual([]);
    expect(doc.lab.calls).toEqual([]);
    expect(doc.jobs.map((j: Json) => j.job.job_id)).toEqual(e.jobs.map((j: Json) => j.job_id));
    expect(doc.jobs[0].job.config).toEqual(E_CONFIG);
    expect(doc.jobs[0].job.progress).toHaveLength(E_CONFIG.iterations);
    expect(doc.jobs[0].config_words.length).toBeGreaterThan(5);
    // Layers, input to output; the input layer's groups include the two always read.
    expect(doc.layers.map((l: Json) => l.kind)).toEqual(['input', 'hidden', 'hidden', 'output']);
    expect(doc.layers.map((l: Json) => l.units)).toEqual([51, 32, 16, 3]);
    const groups = Object.fromEntries(doc.layers[0].groups.map((g: Json) => [g.group, g.units]));
    expect(groups).toEqual({
      speed: 1,
      command: 4,
      car_dynamics: 18,
      line: 8,
      profile: 8,
      landmarks: 10,
      tires: 2,
    });
    expect(doc.network).toEqual(e.score.network);
    expect(doc.network.parameters).toBe(51 * 32 + 32 + 32 * 16 + 16 + 16 * 3 + 3);
    // The steps: every call in order, the refused one included.
    const steps = JSON.stringify(doc.agent);
    for (const c of e.calls) expect(steps).toContain(c.call_id);
    expect(e.calls.map((c: Json) => c.tool)).toEqual([
      'join_lab',
      'train',
      'train',
      ...e.calls.slice(3).map((c: Json) => c.tool),
    ]);
    expect(e.calls[1].ok).toBe(false);
    // No lab code is in any file of the bundle.
    for (const f of filesUnder(bundleDir)) {
      const text = readFileSync(join(bundleDir, f), 'latin1');
      for (const code of Object.values(codes))
        expect(text.includes(code), `${f} holds a lab code`).toBe(false);
    }
  });

  it('a kept race: the network replay with its trace, and the standard driver of the same race as the ghost', () => {
    const doc = bundle.get(`lab/${ids.e}`);
    expect(doc.replays.length).toBeGreaterThan(0);
    for (const r of doc.replays) {
      const scored = e.score.runs.find(
        (x: Json) =>
          x.set === r.set &&
          x.design_id === r.design_id &&
          x.track_id === r.track_id &&
          x.kind === 'race',
      );
      expect(scored).toBeDefined();
      const net = bundle.get(`replay/${r.run_id}`) ?? bundle.get(keyOfFile(r.file));
      const ghost = bundle.get(keyOfFile(r.ghost_file));
      expect(net, 'the network race').toBeDefined();
      expect(ghost, 'the ghost race').toBeDefined();
      expect(net.hash).toBe(scored.network.replay_hash);
      expect(ghost.hash).toBe(scored.standard.replay_hash);
      expect(net.instinct).toBeDefined();
      expect(net.cars[net.instinct.car].car_id).toBe(r.car_id);
      expect(ghost.instinct ?? null).toBeNull();
      expect(ghost.cars.map((c: Json) => c.car_id)).toContain(r.ghost_car_id);
      expect(r.network).toEqual(scored.network);
      expect(r.standard).toEqual(scored.standard);
      expect(r.gap_pct).toEqual(scored.gap_pct);
      expect(r.lap_deficit).toEqual(scored.lap_deficit);
      // The same field and seed.
      expect(ghost.seed).toBe(net.seed);
      expect(ghost.cars.map((c: Json) => c.car_id)).toEqual(net.cars.map((c: Json) => c.car_id));
    }
  });
});

/** The data key of a bundle file (`data/replay-x.js` holds `replay/x`), read from the file itself. */
function keyOfFile(file: Json): string {
  const path: string = file.path ?? file;
  for (const [key] of bundle) {
    const name = key.replace('/', '-');
    if (path === `data/${name}.js` || path.endsWith(`/${name}.js`)) return key;
  }
  return path;
}
