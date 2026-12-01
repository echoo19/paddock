/**
 * The lab's scoring (SPEC "The driver lab", Scoring): the scoring set held back from every agent and fixed
 * by the installation, scoring that repeats, the mock lab's figures against values worked out here from the
 * same runs, and the reference row. On the stub simulator with the stand-in trainer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  canonicalJsonText,
  type LabScore,
  type LabScoredRun,
  type RaceResult,
  type Telemetry,
  type WsEvent,
} from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import { callTool } from '../src/tools.js';
import { inProcessLabAgent, labCodeFrom, MOCK_LAB, type LabCallSeen } from '../src/lab-mock.js';
import { referenceScore, scoreLab, scoringSet } from '../src/lab-score.js';
import { openLabGt3, SMALL_SET } from './lab-helpers.js';
import { whereNumber } from './helpers.js';

let p: Gt3;
let cleanup: () => Promise<void>;

const fast = { ...MOCK_LAB, poll_ms: 20 };
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Lab A: played with some refusals and calls after its scoring (what its agent saw is kept). */
let A: { id: string; prompt: string; code: string; seen: LabCallSeen[]; events: WsEvent[] };
/** Lab B: played plainly. Other: created, never joined. */
let B: { id: string };
let other: { id: string; code: string };

// One installation for the file: scoring is the slow part, so each lab is scored once and shared.
beforeAll(async () => {
  ({ p, cleanup } = await openLabGt3('lab-score'));
  const events: WsEvent[] = [];
  const off = p.events.on((e) => events.push(e));
  const o = p.labs.create({ model: 'other', harness: 'other', seed: 9 });
  other = { id: o.lab_id, code: labCodeFrom(o.file.text) };
  const r = p.labs.create({ model: 'mock', harness: 'mock', seed: 3 });
  const a = await inProcessLabAgent(p, r.file.text);
  await a.call('train', { config: { seed: 1 } });
  await a.call('job_status', { job_id: 'job_00000000' });
  await a.call('practice', {
    job_id: 'job_00000000',
    track_id: 'nowhere',
    design: 'x',
    kind: 'solo',
  });
  await a.play(fast, wait);
  await p.settle();
  // After scoring: everything it can still call.
  await a.call('join_lab');
  await a.call('job_status');
  await a.call('submit', { job_id: 'job_00000000' });
  await a.call('get_rules');
  off();
  A = { id: r.lab_id, prompt: r.file.text, code: labCodeFrom(r.file.text), seen: a.seen, events };
  const rb = p.labs.create({ model: 'mock-b', harness: 'mock', seed: 4 });
  const b = await inProcessLabAgent(p, rb.file.text);
  await b.play(fast, wait);
  await p.settle();
  B = { id: rb.lab_id };
}, 300_000);
afterAll(async () => {
  await cleanup();
});

const sansTime = (s: LabScore) => ({ ...s, scored_at: '' });

describe('the scoring set', () => {
  it('is ten legal designs and three generated tracks by default', async () => {
    const o = await openLabGt3('lab-score-default', { lab: {} });
    try {
      const set = scoringSet(o.p);
      expect(set.designs.length).toBe(10);
      expect(set.tracks.length).toBe(3);
      for (const d of set.designs)
        expect(o.p.sim.validateDesign(d.design, o.p.ruleset).valid).toBe(true);
      const publicIds = o.p.tracks.publicTracks().map((t) => t.track.id);
      for (const t of set.tracks) expect(publicIds).not.toContain(t.track.id);
      expect(new Set(set.tracks.map((t) => t.track.id)).size).toBe(3);
      expect(set.public.map((t) => t.track.id)).toEqual(publicIds.sort());
    } finally {
      await o.cleanup();
    }
  });

  it('is the same for every lab of an installation and differs between installations', async () => {
    const sa = p.labs.record(A.id).score as LabScore;
    const sb = p.labs.record(B.id).score as LabScore;
    expect(sa.set).toEqual(sb.set);
    expect(sa.set.designs.length).toBe(SMALL_SET.designs);
    const elsewhere = await openLabGt3('lab-score-other');
    try {
      const mine = scoringSet(p);
      const theirs = scoringSet(elsewhere.p);
      expect(theirs.id).not.toBe(mine.id);
      expect(theirs.seed).not.toBe(mine.seed);
      expect(theirs.designs.map((d) => d.sha256)).not.toEqual(mine.designs.map((d) => d.sha256));
      expect(theirs.tracks.map((t) => t.hash)).not.toEqual(mine.tracks.map((t) => t.hash));
      // The public tracks are the same everywhere.
      expect(theirs.public.map((t) => t.hash)).toEqual(mine.public.map((t) => t.hash));
    } finally {
      await elsewhere.cleanup();
    }
  });
});

describe('no peeking', () => {
  it('gives the agent nothing of the scoring set, another lab or a score, in any result, error, prompt or event', () => {
    const r = { lab_id: A.id, file: { text: A.prompt } };
    const code = A.code;
    const otherCode = other.code;
    const events = A.events;
    const a = { seen: A.seen };
    const rec = p.labs.record(r.lab_id);
    expect(rec.scoring).toBe('scored');
    const set = scoringSet(p);
    const seen = {
      prompt: r.file.text,
      bodies: a.seen.map((s) => s.body),
      events,
      progress: rec.jobs.map((j) => j.progress),
    };
    const text = JSON.stringify(seen);
    for (const t of set.tracks) {
      expect(text).not.toContain(t.track.id);
      expect(text).not.toContain(t.hash);
      expect(text).not.toContain(t.name);
    }
    for (const d of set.designs) {
      expect(text).not.toContain(d.sha256);
      expect(text).not.toContain(canonicalJsonText(d.design));
      expect(text).not.toContain(JSON.stringify(d.design));
    }
    expect(text).not.toContain(set.id);
    expect(whereNumber(seen, set.seed)).toEqual([]);
    expect(text).not.toContain(other.id);
    expect(text).not.toContain(otherCode);
    for (const k of ['median_race_gap_pct', 'races_finished', 'scoring_set', '"score"', 'score-01'])
      expect(text).not.toContain(k);
    // Only the lab's own events, and only of its jobs.
    expect(events.every((e) => e.type === 'lab_job' && e.lab_id === r.lab_id)).toBe(true);
    expect(code).not.toBe(otherCode);
  });
});

describe('scoring', () => {
  it('gives the same figures twice', async () => {
    const id = A.id;
    const first = p.labs.record(id).score as LabScore;
    const again = await scoreLab(p, id, { again: true });
    expect(sansTime(again)).toEqual(sansTime(first));
  });

  it("gives the mock lab's figures as worked out here from the same runs", () => {
    const id = A.id;
    const rec = p.labs.record(id);
    const score = rec.score as LabScore;
    const job = rec.jobs[0];
    if (!job) throw new Error('no job');
    const weights = p.labs.weights(id, job.job_id);
    const set = scoringSet(p);
    const field = [...p.trustedBaselines()]
      .filter(([role]) => ['optimizer_20', 'reference', 'random'].includes(role))
      .sort(
        (x, y) =>
          ['optimizer_20', 'reference', 'random'].indexOf(x[0]) -
          ['optimizer_20', 'reference', 'random'].indexOf(y[0]),
      )
      .map(([, e]) => ({ car_id: e.id, name: e.name, design: e.design }));
    const trackOf = (tid: string) =>
      set.tracks.find((t) => t.track.id === tid)?.track ??
      set.public.find((t) => t.track.id === tid)?.track;
    const pct = (a: number, b: number) => Math.round(((a - b) / b) * 100 * 1000) / 1000;
    const median = (xs: number[]) => {
      const v = [...xs].sort((a, b) => a - b);
      if (!v.length) return null;
      const m = Math.floor(v.length / 2);
      const x = v.length % 2 ? (v[m] as number) : ((v[m - 1] as number) + (v[m] as number)) / 2;
      // To the thousandth with no negative zero, as the record's figures are (JSON has none).
      const r = Math.round(x * 1000) / 1000;
      return r === 0 ? 0 : r;
    };
    expect(score.runs.length).toBe(SMALL_SET.designs * (SMALL_SET.tracks + 3) * 2);
    const worked: {
      set: string;
      kind: string;
      finished: boolean;
      gap: number | null;
      off: number;
      track: string;
    }[] = [];
    for (const run of score.runs) {
      const design = set.designs.find((d) => d.design_id === run.design_id)?.design;
      const track = trackOf(run.track_id);
      if (!design || !track) throw new Error('unknown run');
      if (run.kind === 'solo') {
        const go = (network: boolean): Telemetry =>
          p.sim.runTimeTrial({
            design,
            ruleset: p.ruleset,
            track,
            laps: 3,
            seed: run.seed,
            car_id: 'lab-car',
            name: run.design_id,
            record_replay: false,
            ...(network ? { driver: { kind: 'instinct', radio: [], network: weights } } : {}),
          }).telemetry;
        const net = go(true);
        const std = go(false);
        expect(run.network.total_time_s).toBe(net.total_time_s);
        expect(run.standard.total_time_s).toBe(std.total_time_s);
        const gap =
          net.status === 'finished' && std.status === 'finished' && net.best_lap_s && std.best_lap_s
            ? pct(net.best_lap_s, std.best_lap_s)
            : null;
        expect(run.gap_pct).toBe(gap);
        expect(run.lap_deficit).toBe(
          net.status === 'finished' && std.status === 'finished'
            ? std.laps_completed - net.laps_completed
            : null,
        );
        worked.push({
          set: run.set,
          kind: 'solo',
          finished: net.status === 'finished',
          gap,
          off: net.incidents.filter((x) => x.type === 'off_track').length,
          track: run.track_id,
        });
      } else {
        const go = (network: boolean): RaceResult =>
          p.sim.runRace({
            cars: [
              ...field,
              {
                car_id: 'lab-car',
                name: run.design_id,
                design,
                ...(network ? { driver: { kind: 'instinct', radio: [], network: weights } } : {}),
              },
            ],
            ruleset: p.ruleset,
            track,
            laps: 5,
            seed: run.seed,
            contact: true,
            record_replay: false,
          }).result;
        const net = go(true);
        const std = go(false);
        const row = (r: RaceResult) => r.classification.find((c) => c.car_id === 'lab-car');
        const n = row(net);
        const s = row(std);
        if (!n || !s) throw new Error('no car');
        expect(run.network.position).toBe(n.position);
        expect(run.network.total_time_s).toBe(n.total_time_s);
        // A race is compared only over the same distance: a lapped car can be "finished" too.
        const gap =
          n.status === 'finished' &&
          s.status === 'finished' &&
          n.laps_completed === s.laps_completed
            ? pct(n.total_time_s, s.total_time_s)
            : null;
        expect(run.gap_pct).toBe(gap);
        expect(run.lap_deficit).toBe(
          n.status === 'finished' && s.status === 'finished'
            ? s.laps_completed - n.laps_completed
            : null,
        );
        worked.push({
          set: run.set,
          kind: 'race',
          finished: n.status === 'finished',
          gap,
          off: net.incidents.filter(
            (x) =>
              x.type === 'off_track' && (x.car_id === 'lab-car' || x.other_car_id === 'lab-car'),
          ).length,
          track: run.track_id,
        });
      }
    }
    for (const which of ['scoring', 'public'] as const) {
      const w = worked.filter((x) => x.set === which);
      const sum = which === 'scoring' ? score.scoring : score.public;
      expect(sum.races).toBe(w.filter((x) => x.kind === 'race').length);
      expect(sum.races_finished).toBe(w.filter((x) => x.kind === 'race' && x.finished).length);
      expect(sum.solo_finished).toBe(w.filter((x) => x.kind === 'solo' && x.finished).length);
      expect(sum.retirements).toBe(w.filter((x) => !x.finished).length);
      expect(sum.excursions).toBe(w.reduce((a, x) => a + x.off, 0));
      const off = (kind: string) => w.filter((x) => x.kind === kind).reduce((a, x) => a + x.off, 0);
      expect(sum.excursions_solo).toBe(off('solo'));
      expect(sum.excursions_race).toBe(off('race'));
      expect(sum.race_gap_count).toBe(w.filter((x) => x.kind === 'race' && x.gap !== null).length);
      expect(sum.solo_gap_count).toBe(w.filter((x) => x.kind === 'solo' && x.gap !== null).length);
      expect(sum.median_race_gap_pct).toBe(
        median(w.filter((x) => x.kind === 'race' && x.gap !== null).map((x) => x.gap as number)),
      );
      expect(sum.median_solo_gap_pct).toBe(
        median(w.filter((x) => x.kind === 'solo' && x.gap !== null).map((x) => x.gap as number)),
      );
    }
    for (const t of score.tracks) {
      const w = worked.filter((x) => x.set === t.set && x.track === t.track_id);
      expect(t.summary.races_finished).toBe(
        w.filter((x) => x.kind === 'race' && x.finished).length,
      );
      expect(t.summary.median_race_gap_pct).toBe(
        median(w.filter((x) => x.kind === 'race' && x.gap !== null).map((x) => x.gap as number)),
      );
    }
    // The stub drives a given network at another pace than the committed instinct: the gaps are real.
    expect(score.runs.some((r) => r.gap_pct !== null && r.gap_pct !== 0)).toBe(true);
  });

  it('scores the reference row on the same set, once', async () => {
    const score = p.labs.record(A.id).score as LabScore;
    const ref = await referenceScore(p);
    expect(ref.set).toEqual(score.set);
    expect(ref.runs.map((r) => [r.design_id, r.track_id, r.kind, r.seed])).toEqual(
      score.runs.map((r) => [r.design_id, r.track_id, r.kind, r.seed]),
    );
    // The standard driver's runs are the same runs for both.
    expect(ref.runs.map((r) => r.standard)).toEqual(score.runs.map((r) => r.standard));
    expect(ref.network.hidden).toEqual([64, 32]);
    expect(ref.network.parameters).toBe(7235);
    const again = await referenceScore(p);
    expect(again).toEqual(ref);
  });

  it('works every figure out again from the stored runs, with a lapped race left out of the median', async () => {
    // B's record as an earlier scoring would have left it, with one race the network finished a lap down
    // (classified at its next crossing after the leader finished) and a gap taken over the shorter race.
    const stored = p.labs.load(B.id);
    const score = stored.score as LabScore;
    const races = score.runs.filter(
      (r) => r.set === 'scoring' && r.kind === 'race' && r.standard.status === 'finished',
    );
    const target = races[0];
    if (!target) throw new Error('no finished standard race in the scoring set');
    const laps = target.standard.laps_completed;
    target.network = {
      ...target.network,
      status: 'finished',
      laps_completed: laps - 1,
      total_time_s: Math.round(target.standard.total_time_s * 0.9 * 1000) / 1000,
      laps_s: target.network.laps_s.slice(0, laps - 1),
    };
    const isTarget = (r: Pick<LabScoredRun, 'set' | 'design_id' | 'track_id' | 'kind'>) =>
      r.set === target.set &&
      r.design_id === target.design_id &&
      r.track_id === target.track_id &&
      r.kind === 'race';
    const { figures_version: _v, ...rest } = score;
    const old = {
      ...rest,
      // The old rule's gap over the shorter race: the lapped car "10 % faster".
      runs: score.runs.map(({ lap_deficit: _l, ...r }) =>
        isTarget(r) ? { ...r, gap_pct: -10 } : r,
      ),
    };
    stored.score = old as unknown as LabScore;
    p.labs.save(B.id, stored);

    const again = await scoreLab(p, B.id, { again: true });
    // No simulation: the runs are the stored ones, the time they were scored is kept.
    expect(again.scored_at).toBe(score.scored_at);
    expect(again.runs.map((r) => [r.network, r.standard])).toEqual(
      old.runs.map((r) => [r.network, r.standard]),
    );
    expect(again.figures_version).toBe(2);
    const lapped = again.runs.find(
      (r) =>
        r.set === 'scoring' &&
        r.kind === 'race' &&
        r.design_id === target.design_id &&
        r.track_id === target.track_id,
    );
    expect(lapped).toMatchObject({ gap_pct: null, lap_deficit: 1 });
    expect(again.scoring.races_unequal_distance).toBe(1);
    const fair = again.runs.filter(
      (r) => r.set === 'scoring' && r.kind === 'race' && r.gap_pct !== null,
    );
    expect(fair.every((r) => r.lap_deficit === 0)).toBe(true);
    expect(again.scoring.race_gap_count).toBe(fair.length);
    const v = [...fair.map((r) => r.gap_pct as number)].sort((a, b) => a - b);
    const mid = Math.floor(v.length / 2);
    const want =
      v.length === 0
        ? null
        : v.length % 2
          ? (v[mid] as number)
          : Math.round((((v[mid - 1] as number) + (v[mid] as number)) / 2) * 1000) / 1000;
    expect(again.scoring.median_race_gap_pct).toBe(want);
    // The track of the lapped race counts it apart too; the record holds the figures.
    const t = again.tracks.find((x) => x.set === 'scoring' && x.track_id === target.track_id);
    expect(t?.summary.races_unequal_distance).toBe(1);
    expect(p.labs.record(B.id).score).toEqual(again);
    // A score of earlier rules is worked out again by the plain command too, and again gives the same.
    const plain = p.labs.load(B.id);
    delete (plain.score as { figures_version?: number }).figures_version;
    p.labs.save(B.id, plain);
    expect(await scoreLab(p, B.id)).toEqual(again);
    expect(await scoreLab(p, B.id, { again: true })).toEqual(again);
  });

  it('simulates the runs again on --resimulate, with the same figures', async () => {
    const id = A.id;
    const first = p.labs.record(id).score as LabScore;
    const again = await scoreLab(p, id, { again: true, resimulate: true });
    expect(sansTime(again)).toEqual(sansTime(first));
    expect(again.scored_at >= first.scored_at).toBe(true);
  });

  it('does not score a lab with no submission', async () => {
    const r = p.labs.create({ model: 'quiet', harness: 'mock', seed: 4 });
    const code = labCodeFrom(r.file.text);
    await callTool(p, 'join_lab', { lab_code: code });
    await p.labs.closeByOperator(r.lab_id);
    const rec = p.labs.record(r.lab_id);
    expect(rec.scoring).toBe('not_submitted');
    expect(rec.score).toBeNull();
    await expect(scoreLab(p, r.lab_id)).rejects.toThrow(/no submission/);
  });
});
