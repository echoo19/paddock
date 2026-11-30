/**
 * The lab bundle (SPEC "The driver lab", The lab bundle) and the lab transcript: the leaderboard with the
 * reference row and a lab with no submission, each document with its jobs (a failed one as it happened),
 * steps and replays, every file it names, and its size. On the stub simulator with the stand-in trainer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  compareLabRows,
  validate,
  type Replay,
  type ShowcaseLab,
  type ShowcaseLabEntry,
} from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import { buildLabBundle, type LabBundle } from '../src/lab-bundle.js';
import { inProcessLabAgent, labCodeFrom, MOCK_LAB } from '../src/lab-mock.js';
import { referenceScore, scoringSet } from '../src/lab-score.js';
import { importLabTranscript } from '../src/lab-transcripts.js';
import { callTool } from '../src/tools.js';
import { openLabGt3, smallConfig, standInTrainer } from './lab-helpers.js';
import { labTranscript } from './lab-transcript.js';

let p: Gt3;
let cleanup: () => Promise<void>;
let A: { id: string; code: string };
let B: { id: string; code: string };
let C: { id: string; code: string };
let D: { id: string };
let bundle: LabBundle;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

beforeAll(async () => {
  ({ p, cleanup } = await openLabGt3('lab-bundle'));
  // A: the mock lab, submitted and scored.
  const ra = p.labs.create({ model: 'model-a', harness: 'claude_code', seed: 1 });
  A = { id: ra.lab_id, code: labCodeFrom(ra.file.text) };
  const a = await inProcessLabAgent(p, ra.file.text);
  await a.play({ ...MOCK_LAB, poll_ms: 20 }, wait);
  await p.settle();
  // B: a failed job, then the deadline with no submission.
  let now = Date.now();
  const rb = p.labs.create({
    model: 'model-b',
    harness: 'codex_cli',
    seed: 2,
    deadline_minutes: 5,
  });
  B = { id: rb.lab_id, code: labCodeFrom(rb.file.text) };
  p.labs.clock = () => now;
  await callTool(p, 'join_lab', { lab_code: B.code });
  p.labs.trainer = standInTrainer({ GT3_STAND_IN_FAIL_AT: '1' });
  await callTool(p, 'train', { lab_code: B.code, config: smallConfig(), note: 'will fail' });
  await p.labs.jobsIdle(B.id);
  now += 6 * 60 * 1000;
  p.labs.applyDeadline(B.id);
  p.labs.clock = () => Date.now();
  p.labs.trainer = standInTrainer();
  // C: open.
  const rc = p.labs.create({ model: 'model-c', harness: 'claude_code', seed: 3 });
  C = { id: rc.lab_id, code: labCodeFrom(rc.file.text) };
  await callTool(p, 'join_lab', { lab_code: C.code });
  // A's transcript, with the ids its results carried.
  const calls = p.labs.calls(A.id).map((c) => ({
    tool: c.tool,
    args: { ...c.args, lab_code: A.code },
    call_id: c.call_id,
  }));
  importLabTranscript(p, A.id, labTranscript(A.code, calls), 'lab-a.jsonl');
  // D: the mock lab again, with a larger budget: the same network as A's, so the same figures.
  const rd = p.labs.create({
    model: 'model-d',
    harness: 'claude_code',
    seed: 4,
    budget_laps: 5000,
  });
  const d = await inProcessLabAgent(p, rd.file.text);
  await d.play({ ...MOCK_LAB, poll_ms: 20 }, wait);
  await p.settle();
  D = { id: rd.lab_id };
  bundle = await buildLabBundle(p, [A.id, B.id]);
}, 300_000);
afterAll(async () => {
  await cleanup();
});

const file = (path: string) => bundle.files.find((f) => f.path === path);

describe('the lab bundle', () => {
  it('has an index of its schema: the leaderboard, the reference row, the scoring set revealed', () => {
    const index = file('data/lab-index.js')?.value as ShowcaseLab;
    const v = validate.showcaseLab(index);
    expect(v.ok, JSON.stringify(v.ok ? [] : v.errors.slice(0, 5))).toBe(true);
    const rows = index.leaderboard;
    expect(rows.length).toBe(3);
    // The scored rows ranked by races finished then median race gap, the reference row among them; the lab
    // with no submission last.
    const scored = rows.filter((r) => r.scoring !== null);
    for (let i = 1; i < scored.length; i++) {
      const x = scored[i - 1] as (typeof scored)[number];
      const y = scored[i] as (typeof scored)[number];
      expect(
        compareLabRows(
          { scoring: x.scoring!, tie: x.lab_id ?? '~reference' },
          { scoring: y.scoring!, tie: y.lab_id ?? '~reference' },
        ),
      ).toBeLessThan(0);
    }
    const ref = rows.find((r) => r.kind === 'reference');
    expect(ref).toMatchObject({ rank: null, lab_id: null, submitted: true });
    expect(rows.find((r) => r.lab_id === A.id)).toMatchObject({
      rank: 1,
      tied: false,
      submitted: true,
      model: 'model-a',
    });
    expect(rows[2]).toMatchObject({
      lab_id: B.id,
      rank: null,
      submitted: false,
      scoring: null,
      jobs: 1,
    });
    const set = scoringSet(p);
    expect(index.scoring_set.id).toBe(set.id);
    expect(index.scoring_set.designs.map((d) => d.design)).toEqual(
      set.designs.map((d) => d.design),
    );
    expect(index.scoring_set.tracks.map((t) => t.track_id)).toEqual(
      set.tracks.map((t) => t.track.id),
    );
    expect(index.field.map((f) => f.baseline)).toEqual(['optimizer_20', 'reference', 'random']);
  });

  it("has every row's document, and every file the bundle names", () => {
    const index = file('data/lab-index.js')?.value as ShowcaseLab;
    const paths = new Set(bundle.files.map((f) => f.path));
    for (const row of index.leaderboard) {
      expect(paths.has(row.document)).toBe(true);
      const doc = file(row.document)?.value as ShowcaseLabEntry;
      const v = validate.showcaseLabEntry(doc);
      expect(v.ok, JSON.stringify(v.ok ? [] : v.errors.slice(0, 5))).toBe(true);
      for (const r of doc.replays) {
        expect(paths.has(r.file)).toBe(true);
        expect(paths.has(r.ghost_file)).toBe(true);
      }
    }
    for (const t of index.tracks) expect(paths.has(t.geometry)).toBe(true);
    // Every data file is one the export may write.
    for (const f of bundle.files)
      expect(f.path).toMatch(
        /^data\/(lab-index|lab-[a-z0-9_]+|replay-[A-Za-z0-9_-]+|track-[A-Za-z0-9_-]+)\.js$/,
      );
  });

  it("shows an entry's jobs, network, per-track figures, steps with reasoning, and its races with a ghost", async () => {
    const doc = file(`data/lab-${A.id}.js`)?.value as ShowcaseLabEntry;
    expect(doc.kind).toBe('entry');
    expect(doc.lab?.calls).toEqual([]);
    expect(doc.lab?.transcripts).toEqual([]);
    expect(doc.jobs.length).toBe(1);
    expect(doc.jobs[0]?.config_words[0]).toMatch(/^Network: 16 x 8 hidden units/);
    expect(doc.jobs[0]?.job.progress.length).toBe(2);
    expect(doc.network?.hidden).toEqual([16, 8]);
    expect(doc.layers.map((l) => [l.kind, l.units])).toEqual([
      ['input', 51],
      ['hidden', 16],
      ['hidden', 8],
      ['output', 3],
    ]);
    const ref = await referenceScore(p);
    expect(doc.tracks.length).toBe(ref.tracks.length);
    for (const t of doc.tracks) {
      const r = ref.tracks.find((x) => x.set === t.set && x.track_id === t.track_id);
      expect(t.reference).toEqual(r?.summary);
    }
    const agent = doc.agent;
    expect(agent?.agent).toBe('lab');
    expect(agent?.transcript?.has_reasoning).toBe(true);
    const steps = agent?.steps ?? [];
    expect(steps.filter((s) => s.kind === 'call').map((s) => s.tool)).toEqual(
      p.labs.calls(A.id).map((c) => c.tool),
    );
    expect(steps.filter((s) => s.kind === 'call').every((s) => s.source === 'both')).toBe(true);
    expect(steps.some((s) => s.kind === 'reasoning' && /join_lab/.test(s.text ?? ''))).toBe(true);
    expect(JSON.stringify(doc)).not.toContain(A.code);
    // Its races: the network with its trace, the standard driver as the ghost.
    expect(doc.replays.length).toBeGreaterThanOrEqual(1);
    expect(doc.replays.length).toBeLessThanOrEqual(scoringSet(p).tracks.length);
    for (const r of doc.replays) {
      const net = file(r.file)?.value as Replay;
      const ghost = file(r.ghost_file)?.value as Replay;
      expect(net.instinct).toBeDefined();
      expect(ghost.instinct).toBeUndefined();
      expect(net.cars.map((c) => c.car_id)).toContain(r.car_id);
      expect(ghost.cars.map((c) => c.car_id)).toContain(r.ghost_car_id);
    }
  });

  it('shows a lab with no submission and a failed job as they happened', () => {
    const doc = file(`data/lab-${B.id}.js`)?.value as ShowcaseLabEntry;
    expect(doc.lab).toMatchObject({
      state: 'closed',
      closed_by: 'deadline',
      scoring: 'not_submitted',
      score: null,
    });
    expect(doc.network).toBeNull();
    expect(doc.replays).toEqual([]);
    expect(doc.jobs[0]?.job).toMatchObject({ state: 'failed', refunded: true, note: 'will fail' });
    expect(doc.jobs[0]?.job.error).toMatch(/stand-in failure/);
  });

  it("counts the runs each row's median gaps are taken over, and names the laps of a scored run", async () => {
    const index = file('data/lab-index.js')?.value as ShowcaseLab;
    expect(index.solo_laps).toBe(3);
    expect(index.race_laps).toBe(5);
    expect(index.demonstration).toBe(false);
    const a = index.leaderboard.find((r) => r.lab_id === A.id)!;
    const score = p.labs.record(A.id).score!;
    const n = (set: string, kind: string) =>
      score.runs.filter(
        (r) =>
          r.set === set &&
          r.kind === kind &&
          r.gap_pct !== null &&
          (kind === 'solo' || r.lap_deficit === 0),
      ).length;
    expect(a.gap_counts).toEqual({
      scoring: { solo: n('scoring', 'solo'), race: n('scoring', 'race') },
      public: { solo: n('public', 'solo'), race: n('public', 'race') },
    });
    // A median with no run under it is null, and one with runs is not.
    expect(a.scoring!.median_race_gap_pct === null).toBe(a.gap_counts!.scoring.race === 0);
    expect(a.scoring!.median_solo_gap_pct === null).toBe(a.gap_counts!.scoring.solo === 0);
    const ref = index.leaderboard.find((r) => r.kind === 'reference')!;
    const refScore = await referenceScore(p);
    expect(ref.gap_counts!.scoring.race).toBe(
      refScore.runs.filter((r) => r.set === 'scoring' && r.kind === 'race' && r.gap_pct !== null)
        .length,
    );
    expect(index.leaderboard.find((r) => r.lab_id === B.id)!.gap_counts).toBeNull();
  });

  it("names each kept race's ghost by its run, the replay the ghost's file puts", () => {
    const docs = [A.id, 'reference'].map(
      (id) => file(`data/lab-${id}.js`)?.value as ShowcaseLabEntry,
    );
    for (const doc of docs)
      for (const r of doc.replays) {
        const ghost = bundle.files.find((f) => f.path === r.ghost_file);
        expect(ghost?.key).toBe(`replay/${r.ghost_run_id}`);
        expect(file(r.file)?.key).toBe(`replay/${r.run_id}`);
      }
    // Every row's race on a track is run against the one standard race of that track.
    const ghosts = new Set(docs.flatMap((d) => d.replays.map((r) => r.ghost_run_id)));
    expect(ghosts.size).toBe(docs[0]!.replays.length);
  });

  it('says what the opening copy may: the labs, those submitted, the shared budget, the set’s size', () => {
    const index = file('data/lab-index.js')?.value as ShowcaseLab;
    expect(index.labs).toEqual({ total: 2, submitted: 1 });
    expect(index).toMatchObject({ budgets_equal: true, budget_laps: 4000, practice_budget: 20 });
    const set = scoringSet(p);
    expect(index.scoring_set.size).toEqual({
      designs: set.designs.length,
      tracks: set.tracks.length,
      solo_runs: set.designs.length * set.tracks.length,
      races: set.designs.length * set.tracks.length,
    });
    const score = p.labs.record(A.id).score!;
    expect(score.runs.filter((r) => r.set === 'scoring' && r.kind === 'race').length).toBe(
      index.scoring_set.size.races,
    );
    expect(index.leaderboard.map((r) => [r.kind, r.budget_laps])).toEqual([
      ...index.leaderboard.map((r) => [r.kind, r.kind === 'reference' ? null : 4000]),
    ]);
  });

  it('shares a rank between tied entries, says they are tied, and claims no shared budget that was not', async () => {
    const a = p.labs.record(A.id).score!;
    const d = p.labs.record(D.id).score!;
    // The same mock network on the same runs: equal on every ranking key.
    expect(d.scoring).toEqual(a.scoring);
    const tied = await buildLabBundle(p, [D.id, A.id, B.id]);
    const index = tied.files.find((f) => f.path === 'data/lab-index.js')?.value as ShowcaseLab;
    expect(validate.showcaseLab(index).ok).toBe(true);
    const rowA = index.leaderboard.find((r) => r.lab_id === A.id)!;
    const rowD = index.leaderboard.find((r) => r.lab_id === D.id)!;
    expect(rowA).toMatchObject({ rank: 1, tied: true });
    expect(rowD).toMatchObject({ rank: 1, tied: true });
    // Shown by lab id; the reference row unranked and not tied; the lab with no submission last.
    const entries = index.leaderboard.filter((r) => r.kind === 'entry' && r.submitted);
    expect(entries.map((r) => r.lab_id)).toEqual([A.id, D.id].sort());
    expect(index.leaderboard.find((r) => r.kind === 'reference')).toMatchObject({
      rank: null,
      tied: false,
    });
    expect(index.leaderboard[index.leaderboard.length - 1]).toMatchObject({
      lab_id: B.id,
      rank: null,
      tied: false,
    });
    // D had 5,000 training laps, A and B 4,000: no shared budget, each row its own.
    expect(index).toMatchObject({ budgets_equal: false, budget_laps: null, practice_budget: 20 });
    expect(rowD.budget_laps).toBe(5000);
    expect(rowA.budget_laps).toBe(4000);
    expect(index.labs).toEqual({ total: 3, submitted: 2 });
  });

  it('splits excursions into solo and race, and gives each per-track median its own count', () => {
    const index = file('data/lab-index.js')?.value as ShowcaseLab;
    const doc = file(`data/lab-${A.id}.js`)?.value as ShowcaseLabEntry;
    const score = p.labs.record(A.id).score!;
    for (const row of index.leaderboard.filter((r) => r.scoring !== null))
      for (const sum of [row.scoring!, row.public!])
        expect(sum.excursions).toBe(sum.excursions_solo + sum.excursions_race);
    for (const t of doc.tracks) {
      const runs = score.runs.filter((r) => r.set === t.set && r.track_id === t.track_id);
      const off = (kind: string) =>
        runs.filter((r) => r.kind === kind).reduce((a, r) => a + r.network.crashes.off_track, 0);
      expect(t.network.excursions_solo).toBe(off('solo'));
      expect(t.network.excursions_race).toBe(off('race'));
      const n = (kind: string) => runs.filter((r) => r.kind === kind && r.gap_pct !== null).length;
      expect(t.network.solo_gap_count).toBe(n('solo'));
      expect(t.network.race_gap_count).toBe(n('race'));
      // The reference row's figures on the same track, with their own counts.
      expect(t.reference).not.toBeNull();
      expect(typeof t.reference!.race_gap_count).toBe('number');
      expect(typeof t.reference!.solo_gap_count).toBe('number');
    }
    // Each kept race carries its pair's gap and lap deficit, as the score has them.
    for (const r of doc.replays) {
      const run = score.runs.find(
        (x) =>
          x.set === r.set &&
          x.kind === 'race' &&
          x.design_id === r.design_id &&
          x.track_id === r.track_id,
      )!;
      expect([r.gap_pct, r.lap_deficit]).toEqual([run.gap_pct, run.lap_deficit]);
    }
  });

  it('says it is a demonstration when exported as one', async () => {
    const demo = await buildLabBundle(p, [A.id, B.id], { demonstration: true });
    const index = demo.files.find((f) => f.path === 'data/lab-index.js')?.value as ShowcaseLab;
    expect(index.demonstration).toBe(true);
    expect(validate.showcaseLab(index).ok).toBe(true);
  });

  it('says what its replays cost', () => {
    const total = bundle.files.reduce((a, f) => a + JSON.stringify(f.value).length, 0);
    expect(bundle.replay_bytes).toBeGreaterThan(0);
    expect(bundle.replay_bytes).toBeLessThan(total);
    expect(bundle.thinned).toMatch(/score-01/);
  });

  it('refuses a lab that is still open', async () => {
    await expect(buildLabBundle(p, [C.id])).rejects.toThrow(/still open/);
  });
});

describe('the lab transcript', () => {
  it('is imported once the lab has closed, once, and only its own', () => {
    expect(() => importLabTranscript(p, C.id, labTranscript(C.code, []), 'c.jsonl')).toThrow(
      /still open/,
    );
    const calls = p.labs
      .calls(A.id)
      .map((c) => ({ tool: c.tool, args: { ...c.args, lab_code: A.code }, call_id: c.call_id }));
    expect(() => importLabTranscript(p, A.id, labTranscript(A.code, calls), 'again.jsonl')).toThrow(
      /already attached/,
    );
    expect(() => importLabTranscript(p, B.id, labTranscript(A.code, []), 'a-as-b.jsonl')).toThrow(
      /another agent/,
    );
    const rec = p.labs.record(A.id);
    expect(rec.transcripts.length).toBe(1);
    expect(JSON.stringify(rec.transcripts)).not.toContain(A.code);
    const v = validate.labSession(rec);
    expect(v.ok, JSON.stringify(v.ok ? [] : v.errors.slice(0, 5))).toBe(true);
  });
});
