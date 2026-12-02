/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool results are read as untyped JSON on purpose */
// A lab's agent never learns the scoring set, its seeds, another lab or a score before it submits;
// the scoring set is shared within an installation and differs between installations.
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openEvents } from '../support/product.js';
import {
  agentFor,
  createLab,
  readLabBundle,
  smallConfig,
  startLabServer,
  strings,
  untilJobEnds,
  untilScored,
  type Agent,
  type Json,
  type LabServer,
} from './support-lab.js';

const SIZE = { designs: 2, tracks: 2 };
const P_MODEL = 'qa11-model-other-lab-PZQ';

let a: LabServer;
let b: LabServer;
let pRecord: Json;
let qRecord: Json;
let q: Agent;
let qPrompt: string;
let events: Json[] = [];
let scoringDesigns: Json[] = [];

/** A lab played to its submission by a short script. */
async function play(agent: Agent, seed: number): Promise<string> {
  await agent.must('join_lab');
  const t = await agent.must('train', { config: smallConfig({ seed }), note: 'qa11 isolation' });
  await untilJobEnds(agent, t.job_id);
  return t.job_id;
}

function deepContains(haystack: Json, needle: Json): boolean {
  if (JSON.stringify(haystack) === JSON.stringify(needle)) return true;
  if (Array.isArray(haystack)) return haystack.some((h) => deepContains(h, needle));
  if (haystack && typeof haystack === 'object')
    return Object.values(haystack).some((h) => deepContains(h, needle));
  return false;
}

function canonical(v: Json): Json {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, canonical(v[k])]),
    );
  return v;
}

function numbersIn(v: Json, out: number[] = []): number[] {
  if (typeof v === 'number') out.push(v);
  else if (Array.isArray(v)) for (const x of v) numbersIn(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) numbersIn(x, out);
  return out;
}

beforeAll(async () => {
  a = await startLabServer('gate11-iso-a', { scoringSize: SIZE, holdClock: false });
  b = await startLabServer('gate11-iso-b', { scoringSize: SIZE, holdClock: false });

  const pLab = await createLab(a, { seed: 201, model: P_MODEL });
  const p = agentFor(a, pLab);
  const pJob = await play(p, 21);
  await p.must('submit', { job_id: pJob });
  pRecord = await untilScored(a, pLab.id);
  pRecord.code = pLab.code;
  if (pRecord.scoring !== 'scored') throw new Error(`P was not scored: ${pRecord.scoring_error}`);
  const scoringTrack = pRecord.score.set.tracks[0].track_id;
  const scoringDesign = pRecord.score.set.designs[0].design_id;

  // P is scored first so the scoring set and P's ids exist to search Q's traffic for.
  const stream = await openEvents(a as any);
  const qLab = await createLab(a, { seed: 202, model: 'qa11-model-q' });
  qPrompt = qLab.prompt;
  q = agentFor(a, qLab);
  const joined = await q.must('join_lab');
  const baseline = joined.baseline_entries[0].entry_id;
  await q.call('train', { config: smallConfig({ hidden: [3] }) });
  await q.call('train', {
    config: smallConfig({ tracks: { public: [scoringTrack], generated: 0 } }),
  });
  await q.call('train', {
    config: smallConfig({ tracks: { public: ['qa-no-such-track'], generated: 0 } }),
  });
  const t = await q.must('train', {
    config: smallConfig({
      seed: 22,
      tracks: { public: ['copper-quay'], generated: 2 },
      training_cars: { reference: true, baselines: true, random_designs: 2 },
    }),
  });
  await q.call('job_status');
  await untilJobEnds(q, t.job_id);
  await q.call('job_status');
  await q.call('practice', {
    job_id: t.job_id,
    track_id: 'copper-quay',
    design: 'reference',
    kind: 'solo',
  });
  await q.call('practice', {
    job_id: t.job_id,
    track_id: 'long-reach',
    design: baseline,
    kind: 'race',
  });
  // A refusal for a scoring track must match one for a track that does not exist.
  await q.call('practice', {
    job_id: t.job_id,
    track_id: scoringTrack,
    design: 'reference',
    kind: 'solo',
  });
  await q.call('practice', {
    job_id: t.job_id,
    track_id: 'qa-no-such-track',
    design: 'reference',
    kind: 'solo',
  });
  await q.call('practice', {
    job_id: t.job_id,
    track_id: 'copper-quay',
    design: scoringDesign,
    kind: 'solo',
  });
  await q.call('practice', {
    job_id: t.job_id,
    track_id: 'copper-quay',
    design: 'qa-no-such-design',
    kind: 'solo',
  });
  await q.call('job_status', { job_id: pRecord.jobs[0].job_id });
  await q.call('job_status', { job_id: 'job_0badf00d' });
  await q.call('practice', {
    job_id: pRecord.jobs[0].job_id,
    track_id: 'copper-quay',
    design: 'reference',
    kind: 'solo',
  });
  await q.call('submit', { job_id: pRecord.jobs[0].job_id });
  await q.must('submit', { job_id: t.job_id, note: 'qa11 isolation' });
  await q.call('job_status');
  await q.call('job_status', { job_id: t.job_id });
  await q.call('join_lab');
  qRecord = await untilScored(a, qLab.id);
  await q.call('job_status');
  await stream.close();
  events = stream.events;

  const out = join(a.dir, 'bundle');
  const ex = await a.cli(
    ['lab', 'export', '--labs', `${pLab.id},${qLab.id}`, '--out', out],
    600_000,
  );
  if (ex.code !== 0) throw new Error(`lab export failed:\n${ex.stdout}\n${ex.stderr}`);
  scoringDesigns = readLabBundle(out)
    .get('lab-index')
    .scoring_set.designs.map((d: Json) => d.design);
}, 1_500_000);

afterAll(async () => {
  await Promise.all([a?.stop(), b?.stop()]);
});

// A token the call itself sent does not count: a refusal may echo back the id it was given.
function leaksOf(tokens: string[]): string[] {
  const out: string[] = [];
  for (const tok of tokens) {
    if (qPrompt.includes(tok)) out.push(`prompt: ${tok}`);
    for (const s of q.seen)
      if (JSON.stringify(s.result.body).includes(tok) && !JSON.stringify(s.args).includes(tok))
        out.push(`${s.tool}: ${tok}`);
  }
  return out;
}

describe('gate 11, what a lab agent sees', () => {
  const received = () => [qPrompt, ...q.seen.map((s) => JSON.stringify(s.result.body))].join('\n');

  it('Q was scored on the same scoring set as P, and both scores exist', () => {
    expect(qRecord.scoring).toBe('scored');
    expect(qRecord.score.set).toEqual(pRecord.score.set);
    expect(qRecord.score.set.designs).toHaveLength(SIZE.designs);
    expect(qRecord.score.set.tracks).toHaveLength(SIZE.tracks);
    expect(scoringDesigns).toHaveLength(SIZE.designs);
  });

  it('nothing of the scoring set reaches the agent: ids, hashes, track seeds, run seeds, designs', () => {
    const text = received();
    const set = qRecord.score.set;
    const tokens: string[] = [set.id];
    for (const d of set.designs) tokens.push(d.design_sha256, d.design_id);
    for (const t of set.tracks) {
      tokens.push(t.track_id, t.track_hash);
      for (const n of t.track_id.match(/\d{4,}/g) ?? []) tokens.push(n);
    }
    expect(leaksOf(tokens)).toEqual([]);
    expect(text.length).toBeGreaterThan(1000);
    const seeds = new Set(qRecord.score.runs.map((r: Json) => r.seed));
    const numbers = q.seen.flatMap((s) => numbersIn(s.result.body));
    expect(numbers.filter((n) => seeds.has(n))).toEqual([]);
    expect([...seeds].filter((s) => qPrompt.includes(String(s)))).toEqual([]);
    for (const d of scoringDesigns)
      for (const s of q.seen)
        expect(
          deepContains(canonical(s.result.body), canonical(d)),
          `${s.tool} returned a scoring design`,
        ).toBe(false);
  });

  it('nothing of the other lab reaches the agent', () => {
    const text = received();
    const tokens = [
      pRecord.lab_id,
      pRecord.code,
      P_MODEL,
      ...pRecord.jobs.map((j: Json) => j.job_id),
    ];
    expect(leaksOf(tokens)).toEqual([]);
    expect(text.includes(pRecord.lab_id)).toBe(false);
    const list = q.seen.filter((s) => s.tool === 'job_status' && s.args.job_id === undefined);
    for (const s of list.filter((x) => x.result.ok))
      for (const j of s.result.body.jobs)
        expect(qRecord.jobs.map((x: Json) => x.job_id)).toContain(j.job_id);
  });

  it("no score reaches the agent: neither the other lab's nor its own, even after its submission", () => {
    const text = received();
    const hashes = [...pRecord.score.runs, ...qRecord.score.runs].flatMap((r: Json) => [
      r.network.replay_hash,
      r.standard.replay_hash,
    ]);
    expect(hashes.filter((h: string) => text.includes(h))).toEqual([]);
    const words = /\b(median_race_gap_pct|median_solo_gap_pct|races_finished|scoring_set|score)\b/;
    for (const s of q.seen) {
      const keys = strings(s.result.body).filter((k) => /^[a-z_]+$/.test(k));
      expect(
        keys.filter((k) => words.test(k)),
        `${s.tool} carries a score field`,
      ).toEqual([]);
    }
  });

  it('a refusal for a scoring track or design is the refusal for one that does not exist', () => {
    const practices = q.seen.filter((s) => s.tool === 'practice' && !s.result.ok);
    const byArg = (key: string, value: string) =>
      practices.find((s) => s.args[key] === value)!.result;
    const scoringTrack = pRecord.score.set.tracks[0].track_id;
    const scoringDesign = pRecord.score.set.designs[0].design_id;
    const t1 = byArg('track_id', scoringTrack);
    const t2 = byArg('track_id', 'qa-no-such-track');
    expect(t1.code).toBe(t2.code);
    expect(String(t1.message).replaceAll(scoringTrack, 'X')).toBe(
      String(t2.message).replaceAll('qa-no-such-track', 'X'),
    );
    const d1 = byArg('design', scoringDesign);
    const d2 = byArg('design', 'qa-no-such-design');
    expect(d1.code).toBe(d2.code);
    expect(String(d1.message).replaceAll(scoringDesign, 'X')).toBe(
      String(d2.message).replaceAll('qa-no-such-design', 'X'),
    );
    const trains = q.seen.filter((s) => s.tool === 'train' && !s.result.ok);
    const tr1 = trains.find((s) => JSON.stringify(s.args).includes(scoringTrack))!.result;
    const tr2 = trains.find((s) => JSON.stringify(s.args).includes('qa-no-such-track'))!.result;
    expect(tr1.code).toBe(tr2.code);
    expect(String(tr1.message).replaceAll(scoringTrack, 'X')).toBe(
      String(tr2.message).replaceAll('qa-no-such-track', 'X'),
    );
    const jobs = q.seen.filter((s) => s.tool === 'job_status' && s.args.job_id && !s.result.ok);
    const j1 = jobs.find((s) => s.args.job_id === pRecord.jobs[0].job_id)!.result;
    const j2 = jobs.find((s) => s.args.job_id === 'job_0badf00d')!.result;
    expect(j1.code).toBe(j2.code);
    expect(String(j1.message).replaceAll(pRecord.jobs[0].job_id, 'X')).toBe(
      String(j2.message).replaceAll('job_0badf00d', 'X'),
    );
  });

  it('the prompt is the same for every lab but its code, and names no lab and nothing of the set', () => {
    const other = pRecord.code as string;
    expect(qPrompt).not.toContain(other);
    expect(qPrompt).not.toMatch(/lab_[0-9a-f]{12}/);
    expect(qPrompt).not.toMatch(/score-\d/);
    expect(qPrompt).not.toMatch(/gen-\d/);
  });

  it('no live event carries the scoring set, a score or the other lab to anyone', () => {
    const text = JSON.stringify(events);
    const set = qRecord.score.set;
    const tokens = [
      set.id,
      ...set.designs.map((d: Json) => d.design_sha256),
      ...set.tracks.flatMap((t: Json) => [t.track_id, t.track_hash]),
      ...qRecord.score.runs.map((r: Json) => r.network.replay_hash),
    ];
    expect(tokens.filter((t) => text.includes(t))).toEqual([]);
    const lab = events.filter((e) => JSON.stringify(e).includes(q.lab.id));
    expect(lab.length).toBeGreaterThan(0);
    for (const e of lab) expect(JSON.stringify(e)).not.toContain(pRecord.lab_id);
  });
});

describe('gate 11, the scoring set belongs to the installation', () => {
  it('another installation scores on a set of its own', async () => {
    const lab = await createLab(b, { seed: 201 });
    const agent = agentFor(b, lab);
    const job = await play(agent, 21);
    await agent.must('submit', { job_id: job });
    const r = await untilScored(b, lab.id);
    expect(r.scoring).toBe('scored');
    const mine = r.score.set;
    const theirs = qRecord.score.set;
    expect(mine.designs).toHaveLength(SIZE.designs);
    expect(mine.tracks).toHaveLength(SIZE.tracks);
    expect(mine.id).not.toBe(theirs.id);
    const hashes = new Set(theirs.designs.map((d: Json) => d.design_sha256));
    expect(mine.designs.filter((d: Json) => hashes.has(d.design_sha256))).toEqual([]);
    const tracks = new Set(theirs.tracks.map((t: Json) => t.track_hash));
    expect(mine.tracks.filter((t: Json) => tracks.has(t.track_hash))).toEqual([]);
    // The public tracks are the same everywhere and reported apart.
    expect(mine.public_tracks).toEqual(theirs.public_tracks);
  }, 900_000);

  it('a second start of an installation keeps its scoring set', async () => {
    const dataDir = a.dataDir;
    const before = qRecord.score.set;
    await a.stop();
    a = await startLabServer('gate11-iso-a2', { scoringSize: SIZE, dataDir, holdClock: false });
    const lab = await createLab(a, { seed: 203 });
    const agent = agentFor(a, lab);
    const job = await play(agent, 23);
    await agent.must('submit', { job_id: job });
    const r = await untilScored(a, lab.id);
    expect(r.score.set).toEqual(before);
  }, 900_000);
});
