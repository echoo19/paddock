/**
 * The driver lab (SPEC "The driver lab"): creation and the prompt, the tools, the limits, the budget, one
 * job at a time, practice, one submission, the deadline, and the record. On the stub simulator with the
 * stand-in trainer.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LAB_DEFAULTS, labCost, validate, type LabSession } from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import { callTool } from '../src/tools.js';
import { labCodeFrom } from '../src/lab-mock.js';
import { openLabGt3, smallConfig, standInTrainer } from './lab-helpers.js';

let p: Gt3;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  ({ p, cleanup } = await openLabGt3('lab'));
});
afterEach(async () => {
  await cleanup();
});

function newLab(over: Partial<Parameters<Gt3['labs']['create']>[0]> = {}) {
  const r = p.labs.create({ model: 'test-model', harness: 'claude_code', seed: 1, ...over });
  return { id: r.lab_id, code: labCodeFrom(r.file.text), prompt: r.file.text };
}

async function call(name: string, args: Record<string, unknown>) {
  return callTool(p, name, args);
}

async function ok(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await call(name, args);
  if (!r.ok) throw new Error(`${name} refused: ${JSON.stringify(r.error)}`);
  return r.result as Record<string, unknown>;
}

async function waitJob(code: string, jobId: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < 400; i++) {
    const s = await ok('job_status', { lab_code: code, job_id: jobId });
    const job = s.job as Record<string, unknown>;
    if (job.state !== 'running') return job;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('job never ended');
}

describe('creating a lab', () => {
  it('writes a prompt with the task, tools, limits, budget, practices, deadline and code', () => {
    const { prompt, code, id } = newLab({ budget_laps: 1234, deadline_minutes: 90 });
    for (const tool of ['join_lab', 'train', 'job_status', 'practice', 'submit'])
      expect(prompt).toContain(tool);
    expect(prompt).toContain('1,234 training laps');
    expect(prompt).toContain('90 minutes');
    expect(prompt).toContain(`${LAB_DEFAULTS.practice} practices`);
    expect(prompt).toContain('10,000 parameters');
    expect(prompt).toContain(code);
    expect(prompt).not.toContain(id);
  });

  it('starts waiting, with the budget unspent', () => {
    const { id } = newLab();
    const rec = p.labs.record(id);
    expect(rec.state).toBe('waiting');
    expect(rec.budget).toEqual({
      laps: LAB_DEFAULTS.budget_laps,
      used: 0,
      left: LAB_DEFAULTS.budget_laps,
    });
    expect(validate.labSession(rec).ok).toBe(true);
  });
});

describe('the tools', () => {
  it('refuses a call without a known lab code, and needs a join first', async () => {
    const r = await call('train', { config: smallConfig() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('unknown_session');
    const { code } = newLab();
    const t = await call('train', { lab_code: code, config: smallConfig() });
    expect(t.ok).toBe(false);
    if (!t.ok) expect(t.error.message).toMatch(/join_lab/);
  });

  it('join_lab lists the groups, limits, budget, tracks, designs, practices and deadline', async () => {
    const { code, id } = newLab();
    const j = await ok('join_lab', { lab_code: code });
    expect(j.lab_state).toBe('open');
    expect((j.input_groups as unknown[]).length).toBe(8);
    expect((j.public_tracks as { id: string }[]).map((t) => t.id)).toEqual([
      'copper-quay',
      'hollow-ridge',
      'long-reach',
    ]);
    expect(j.reference_design).not.toBeNull();
    expect((j.baseline_entries as unknown[]).length).toBe(4);
    expect(j.practice).toMatchObject({ budget: 20, used: 0 });
    expect(typeof j.deadline_at).toBe('string');
    expect(p.labs.record(id).joined_at).not.toBeNull();
    // Calling it again is harmless.
    const again = await ok('join_lab', { lab_code: code });
    expect(again.deadline_at).toBe(j.deadline_at);
  });

  it('refuses a configuration outside the limits, naming the setting, and charges nothing', async () => {
    const { code, id } = newLab();
    await ok('join_lab', { lab_code: code });
    const cases: [Record<string, unknown>, string][] = [
      [{ hidden: [3] }, '/hidden/0'],
      [{ hidden: [65] }, '/hidden/0'],
      [{ hidden: [8, 8, 8] }, '/hidden'],
      [{ iterations: 0 }, '/iterations'],
      [{ iterations: 21 }, '/iterations'],
      [{ runs: 3 }, '/runs'],
      [{ runs: 65 }, '/runs'],
      [{ laps: 0 }, '/laps'],
      [{ laps: 4 }, '/laps'],
      [{ race_share: -0.1 }, '/race_share'],
      [{ race_share: 1.1 }, '/race_share'],
      [{ race_cars: { min: 0, max: 2 } }, '/race_cars/min'],
      [{ race_cars: { min: 1, max: 5 } }, '/race_cars/max'],
      [{ race_cars: { min: 3, max: 2 } }, '/race_cars/min'],
      [{ tracks: { public: ['nowhere'], generated: 0 } }, '/tracks/public/0'],
      [{ tracks: { public: [], generated: 7 } }, '/tracks/generated'],
      [{ tracks: { public: [], generated: 0 } }, '/tracks'],
      [
        { training_cars: { reference: false, baselines: false, random_designs: 33 } },
        '/training_cars/random_designs',
      ],
      [{ manners: { push: 0, balanced: 0, save_tires: 0, defend: 0 } }, '/manners'],
      [{ manners: { push: 1.5, balanced: 0, save_tires: 0, defend: 0 } }, '/manners/push'],
      [{ seed: -1 }, '/seed'],
      [{ seed: 4294967296 }, '/seed'],
      [{ inputs: ['eyes'] }, '/inputs/0'],
    ];
    for (const [over, setting] of cases) {
      const r = await call('train', { lab_code: code, config: { ...smallConfig(), ...over } });
      expect(r.ok, JSON.stringify(over)).toBe(false);
      if (!r.ok) {
        expect(r.error.code).toBe('invalid_arguments');
        expect((r.error.details as { setting: string }).setting, JSON.stringify(over)).toBe(
          setting,
        );
        expect(r.error.message).toMatch(/nothing was charged/);
      }
    }
    const fit = smallConfig().fit;
    for (const [k, bad] of [
      ['epochs', 0],
      ['epochs', 9],
      ['final_epochs', 0],
      ['final_epochs', 13],
      ['lr_start', 0.000001],
      ['lr_end', 0.02],
      ['batch', 31],
      ['batch', 1025],
    ] as const) {
      const r = await call('train', {
        lab_code: code,
        config: { ...smallConfig(), fit: { ...fit, [k]: bad } },
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect((r.error.details as { setting: string }).setting).toBe(`/fit/${k}`);
    }
    const rec = p.labs.record(id);
    expect(rec.budget.used).toBe(0);
    expect(rec.jobs).toEqual([]);
    // Every refused call is in the record, with its id.
    expect(rec.calls.filter((c) => c.tool === 'train' && !c.ok).length).toBe(cases.length + 8);
  });

  it('accepts the limits at both ends', async () => {
    const { code } = newLab({ budget_laps: 100_000 });
    await ok('join_lab', { lab_code: code });
    const ends = [
      smallConfig({ hidden: [4], iterations: 1, runs: 4, laps: 1, seed: 0, race_share: 0 }),
      smallConfig({
        hidden: [64, 64],
        inputs: ['car_dynamics', 'line', 'profile', 'landmarks', 'cars', 'tires'],
        iterations: 1,
        runs: 64,
        laps: 3,
        seed: 4294967295,
        race_share: 1,
        race_cars: { min: 4, max: 4 },
        training_cars: { reference: false, baselines: false, random_designs: 32 },
        tracks: { public: [], generated: 6 },
        fit: { epochs: 8, final_epochs: 12, lr_start: 0.01, lr_end: 0.00001, batch: 1024 },
      }),
    ];
    for (const c of ends) {
      const t = await ok('train', { lab_code: code, config: c });
      expect(t.laps_charged).toBe(labCost(c));
      await waitJob(code, t.job_id as string);
    }
  });

  it('charges a job when it starts, runs one at a time, and refunds a failed one', async () => {
    const { code, id } = newLab({ budget_laps: 100 });
    await ok('join_lab', { lab_code: code });
    p.labs.trainer = standInTrainer({ GT3_STAND_IN_STEP_MS: '150' });
    const c = smallConfig({ iterations: 3, runs: 4, laps: 2 });
    const t = await ok('train', { lab_code: code, config: c });
    expect(t.budget).toEqual({ laps: 100, used: 24, left: 76 });
    const second = await call('train', { lab_code: code, config: c });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.code).toBe('conflict');
    expect(p.labs.record(id).budget.used).toBe(24);
    const done = await waitJob(code, t.job_id as string);
    expect(done.state).toBe('done');
    expect((done.progress as unknown[]).length).toBe(3);
    // A failing job is refunded and its error kept.
    p.labs.trainer = standInTrainer({ GT3_STAND_IN_FAIL_AT: '1' });
    const f = await ok('train', { lab_code: code, config: c });
    expect((f.budget as { used: number }).used).toBe(48);
    const failed = await waitJob(code, f.job_id as string);
    expect(failed.state).toBe('failed');
    expect(failed.refunded).toBe(true);
    expect(failed.error).toMatch(/stand-in failure/);
    // A crash too.
    p.labs.trainer = standInTrainer({ GT3_STAND_IN_CRASH_AT: '1' });
    const x = await ok('train', { lab_code: code, config: c });
    const crashed = await waitJob(code, x.job_id as string);
    expect(crashed.state).toBe('failed');
    expect(crashed.error).toMatch(/exit status 3/);
    const rec = p.labs.record(id);
    expect(rec.budget).toEqual({ laps: 100, used: 24, left: 76 });
    // A job over the budget left is refused and costs nothing.
    const big = await call('train', {
      lab_code: code,
      config: smallConfig({ iterations: 10, runs: 4, laps: 2 }),
    });
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.error.code).toBe('budget_exhausted');
    expect(p.labs.record(id).budget.used).toBe(24);
  });

  it('passes on only the progress format, never other lines the trainer prints', async () => {
    const { code, id } = newLab();
    await ok('join_lab', { lab_code: code });
    p.labs.trainer = standInTrainer({ GT3_STAND_IN_NOISE: '1' });
    const t = await ok('train', { lab_code: code, config: smallConfig() });
    const job = await waitJob(code, t.job_id as string);
    const text = JSON.stringify(job) + JSON.stringify(p.labs.record(id));
    expect(text).not.toContain('nothing to see');
    expect(text).not.toContain('must not pass on');
    expect((job.progress as unknown[]).length).toBe(2);
  });

  it('practises a finished job twenty times, beside the standard driver', async () => {
    const { code, id } = newLab();
    await ok('join_lab', { lab_code: code });
    const t = await ok('train', { lab_code: code, config: smallConfig() });
    const notYet = await call('practice', {
      lab_code: code,
      job_id: t.job_id,
      track_id: 'copper-quay',
      design: 'reference',
      kind: 'solo',
    });
    expect(notYet.ok).toBe(false);
    await waitJob(code, t.job_id as string);
    const solo = await ok('practice', {
      lab_code: code,
      job_id: t.job_id,
      track_id: 'copper-quay',
      design: 'reference',
      kind: 'solo',
    });
    expect(solo.network).toMatchObject({ status: expect.any(String), position: null });
    expect((solo.network as { laps_s: number[] }).laps_s.length).toBe(3);
    expect(solo.standard).toBeDefined();
    const race = await ok('practice', {
      lab_code: code,
      job_id: t.job_id,
      track_id: 'long-reach',
      design: 'baseline-random',
      kind: 'race',
    });
    expect((race.network as { position: number }).position).toBeGreaterThanOrEqual(1);
    for (let i = 3; i <= 20; i++)
      await ok('practice', {
        lab_code: code,
        job_id: t.job_id,
        track_id: 'copper-quay',
        design: 'reference',
        kind: 'solo',
      });
    const over = await call('practice', {
      lab_code: code,
      job_id: t.job_id,
      track_id: 'copper-quay',
      design: 'reference',
      kind: 'solo',
    });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error.code).toBe('budget_exhausted');
    expect(p.labs.record(id).practices.length).toBe(20);
  });

  it('takes one submission, which closes the lab', async () => {
    const { code, id } = newLab();
    await ok('join_lab', { lab_code: code });
    const t = await ok('train', { lab_code: code, config: smallConfig() });
    await waitJob(code, t.job_id as string);
    const s = await ok('submit', { lab_code: code, job_id: t.job_id, note: 'mine' });
    expect(s).toMatchObject({ submitted: true, lab_state: 'closed' });
    const again = await call('submit', { lab_code: code, job_id: t.job_id });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.code).toBe('session_closed');
    const train = await call('train', { lab_code: code, config: smallConfig() });
    expect(train.ok).toBe(false);
    // job_status is the agent's own record and keeps answering once the lab has closed.
    const status = await call('job_status', { lab_code: code, job_id: t.job_id });
    expect(status.ok).toBe(true);
    if (status.ok)
      expect(status.result).toMatchObject({
        lab_state: 'closed',
        job: { job_id: t.job_id, state: 'done' },
      });
    const all = await call('job_status', { lab_code: code });
    expect(all.ok).toBe(true);
    if (all.ok) expect((all.result as { jobs: unknown[] }).jobs.length).toBe(1);
    await p.settle();
    const rec = p.labs.record(id);
    expect(rec.closed_by).toBe('submission');
    expect(rec.submission?.note).toBe('mine');
    expect(rec.scoring).toBe('scored');
    expect(validate.labSession(rec).ok).toBe(true);
  });

  it('closes at the deadline, stopping and refunding a running job', async () => {
    let now = Date.parse('2026-11-30T10:00:00Z');
    p.labs.clock = () => now;
    const { code, id } = newLab({ deadline_minutes: 10 });
    await ok('join_lab', { lab_code: code });
    p.labs.trainer = standInTrainer({ GT3_STAND_IN_STEP_MS: '5000' });
    const t = await ok('train', { lab_code: code, config: smallConfig() });
    now += 10 * 60 * 1000;
    const after = await call('job_status', { lab_code: code, job_id: t.job_id });
    expect(after.ok).toBe(true);
    if (after.ok) expect((after.result as { lab_state: string }).lab_state).toBe('closed');
    const r = await call('train', { lab_code: code, config: smallConfig() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/deadline/);
    const rec = p.labs.record(id);
    expect(rec.closed_by).toBe('deadline');
    expect(rec.scoring).toBe('not_submitted');
    expect(rec.jobs[0]?.state).toBe('stopped');
    expect(rec.budget.used).toBe(0);
    await p.labs.jobsIdle(id);
  });

  it("trains one job at a time on the server: a second lab's job waits, saying nothing of the first", async () => {
    const one = newLab();
    const two = newLab();
    await ok('join_lab', { lab_code: one.code });
    await ok('join_lab', { lab_code: two.code });
    p.labs.trainer = standInTrainer({ GT3_STAND_IN_STEP_MS: '300' });
    const a = await ok('train', { lab_code: one.code, config: smallConfig() });
    expect(a.state).toBe('running');
    const b = await ok('train', { lab_code: two.code, config: smallConfig() });
    expect(b.state).toBe('queued');
    expect(b.budget).toMatchObject({ used: 8 });
    const waiting = await ok('job_status', { lab_code: two.code, job_id: b.job_id });
    expect((waiting.job as { state: string }).state).toBe('queued');
    expect(JSON.stringify(waiting)).not.toContain(one.id);
    expect(JSON.stringify(waiting)).not.toContain(a.job_id as string);
    // A second job of the waiting lab is refused while its first waits.
    const again = await call('train', { lab_code: two.code, config: smallConfig() });
    expect(again.ok).toBe(false);
    const doneA = await waitJob(one.code, a.job_id as string);
    expect(doneA.state).toBe('done');
    const doneB = await waitJob(two.code, b.job_id as string);
    expect(doneB.state).toBe('done');
    // A queued job of a lab that closes is stopped and refunded.
    const three = newLab();
    await ok('join_lab', { lab_code: three.code });
    const c = await ok('train', { lab_code: one.code, config: smallConfig() });
    const d = await ok('train', { lab_code: three.code, config: smallConfig() });
    expect(d.state).toBe('queued');
    await p.labs.closeByOperator(three.id);
    const rec = p.labs.record(three.id);
    expect(rec.jobs[0]).toMatchObject({ state: 'stopped', refunded: true });
    expect(rec.budget.used).toBe(0);
    // Closed by the operator: job_status still answers, the rest are refused.
    const status = await ok('job_status', { lab_code: three.code, job_id: d.job_id });
    expect(status).toMatchObject({
      lab_state: 'closed',
      job: { state: 'stopped', refunded: true },
    });
    const practice = await call('practice', {
      lab_code: three.code,
      job_id: d.job_id,
      track_id: 'copper-quay',
      design: 'reference',
      kind: 'solo',
    });
    expect(practice.ok).toBe(false);
    if (!practice.ok) expect(practice.error.code).toBe('session_closed');
    await waitJob(one.code, c.job_id as string);
  });

  it("holds the trainer for a dequeued job whose lab is busy: a third lab's job waits behind it", async () => {
    const one = newLab();
    const two = newLab();
    const three = newLab();
    for (const l of [one, two, three]) await ok('join_lab', { lab_code: l.code });
    p.labs.trainer = standInTrainer({ GT3_STAND_IN_STEP_MS: '300' });
    const a = await ok('train', { lab_code: one.code, config: smallConfig() });
    expect(a.state).toBe('running');
    const b = await ok('train', { lab_code: two.code, config: smallConfig() });
    expect(b.state).toBe('queued');
    // Lab two's calls are busy (as in a long practice), so its job, once dequeued, cannot start yet.
    let release: () => void = () => undefined;
    const held = p.serial(p.labs.key(two.id), () => new Promise<void>((r) => (release = r)));
    await p.labs.closeByOperator(one.id);
    await new Promise((r) => setTimeout(r, 50));
    const c = await ok('train', { lab_code: three.code, config: smallConfig() });
    expect(c.state).toBe('queued');
    release();
    await held;
    await new Promise((r) => setTimeout(r, 50));
    const states = () =>
      [two, three].map((l) => p.labs.record(l.id).jobs[0]?.state as string | undefined);
    expect(states()).toEqual(['running', 'queued']);
    await p.labs.jobsIdle(two.id);
    await p.labs.jobsIdle(three.id);
    expect(states()).toEqual(['done', 'done']);
  });

  it('stores job and submission notes with the lab code redacted, in any form it is written', async () => {
    const { code, id } = newLab();
    await ok('join_lab', { lab_code: code });
    const forms = [code, code.toUpperCase(), code.replace(/-/g, ' '), code.replace(/-/g, '_')];
    const t = await ok('train', {
      lab_code: code,
      config: smallConfig(),
      note: `code: ${forms.join(' / ')}`,
    });
    await waitJob(code, t.job_id as string);
    await ok('submit', { lab_code: code, job_id: t.job_id, note: `from ${code}.` });
    await p.settle();
    const rec = p.labs.record(id);
    expect(rec.jobs[0]?.note).toBe(`code: ${forms.map(() => '(redacted)').join(' / ')}`);
    expect(rec.submission?.note).toBe('from (redacted).');
    const view = JSON.stringify(rec).toLowerCase().replace(/[. _]/g, '-');
    expect(view).not.toContain(code);
  });

  it('logs every call with its id and contexts, the code removed', async () => {
    const { code, id } = newLab();
    await ok('join_lab', { lab_code: code });
    await call('job_status', { lab_code: code, job_id: 'job_nope' });
    await call('join_team', { lab_code: code });
    const rec: LabSession = p.labs.record(id);
    expect(rec.calls.map((c) => c.tool)).toEqual(['join_lab', 'job_status', 'join_team']);
    expect(rec.calls.map((c) => c.ok)).toEqual([true, false, false]);
    expect(rec.calls[0]?.received).toEqual({ state: 'waiting', job: null });
    expect(rec.calls[0]?.returned).toEqual({ state: 'open', job: null });
    expect(JSON.stringify(rec)).not.toContain(code);
    for (const c of rec.calls) expect(c.call_id).toMatch(/^c_[0-9a-f]{24}$/);
  });
});
