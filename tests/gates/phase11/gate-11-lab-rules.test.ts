/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- tool results are read as untyped JSON on purpose */
/**
 * BUILD "Phase 11", item 2: "Every limit of SPEC's table is enforced, at both ends, with the setting
 * named; a refused configuration costs nothing; the budget is charged when a job starts and refunded
 * when it fails; one job at a time; twenty practices; one submission; the deadline closes the lab."
 *
 * Played through the lab's own tools with the lab code `gt3 lab create` wrote into `lab.txt`, on a
 * server in this process whose lab clock the test holds (support-lab.ts). The real `gt3-train` trains
 * the jobs that must finish. Two stand-ins take its place where a test needs a job that fails (to
 * see the refund: failing-trainer.mjs) or one that never ends (to see one job at a time and the
 * deadline stop a job: hanging-trainer.mjs); each speaks gt3-train's documented output.
 *
 * SPEC "The driver lab": the limits (What the agent controls), "A configuration outside the limits is
 * refused with the setting named, and costs nothing"; The budget: "a job costs iterations times runs
 * times laps, charged when it starts ... One job runs at a time per lab. A job that fails is refunded
 * and its error is recorded"; Practice: "Twenty practices per lab"; Tools: `submit` "Once only;
 * closes the lab"; A lab: "open until the agent submits or its deadline passes (default 180 minutes
 * after the join); a lab with no submission is scored as not submitted".
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AT_LIMITS, OUTSIDE } from './limits.js';
import {
  agentFor,
  createLab,
  laps,
  record,
  smallConfig,
  startLabServer,
  untilJobEnds,
  type Agent,
  type LabServer,
} from './support-lab.js';

const HERE = import.meta.dirname;
const BUDGET = 4000;

/** The setting a refusal names: in `details.setting`, or as a JSON pointer in its message. */
function namedSetting(body: any): string | undefined {
  return body?.error?.details?.setting;
}

/**
 * Whether the message names the setting for the agent who reads it: as the JSON pointer, or as the
 * dotted path into the configuration (`config.fit.batch` for `/fit/batch`, `config.hidden[0]` for
 * `/hidden/0`).
 */
function namesInMessage(message: string, pointer: string): boolean {
  const parts = pointer.split('/').slice(1);
  const dotted = 'config' + parts.map((p) => `.${p}`).join('');
  const indexed = 'config' + parts.map((p) => (/^\d+$/.test(p) ? `[${p}]` : `.${p}`)).join('');
  return [pointer, dotted, indexed].some((name) => message.includes(name));
}

describe('gate 11, the lab enforces its limits and its budget', () => {
  let server: LabServer;
  let failing: LabServer;
  let hanging: LabServer;

  beforeAll(async () => {
    server = await startLabServer('gate11-rules', { scoringSize: { designs: 1, tracks: 1 } });
    failing = await startLabServer('gate11-rules-failing', {
      scoringSize: { designs: 1, tracks: 1 },
      trainer: join(HERE, 'failing-trainer.mjs'),
    });
    hanging = await startLabServer('gate11-rules-hanging', {
      scoringSize: { designs: 1, tracks: 1 },
      trainer: join(HERE, 'hanging-trainer.mjs'),
    });
  }, 120_000);

  afterAll(async () => {
    await Promise.all([server?.stop(), failing?.stop(), hanging?.stop()]);
  });

  it('before join_lab every other tool is refused', async () => {
    const lab = await createLab(server, { seed: 101 });
    const a = agentFor(server, lab);
    for (const [tool, args] of [
      ['train', { config: smallConfig() }],
      ['job_status', {}],
      [
        'practice',
        { job_id: 'job_00000000', track_id: 'copper-quay', design: 'reference', kind: 'solo' },
      ],
      ['submit', { job_id: 'job_00000000' }],
    ] as const) {
      const r = await a.call(tool, args);
      expect(r.ok, `${tool} before the join`).toBe(false);
    }
    const rec = await record(server, lab.id);
    expect(rec.state).toBe('waiting');
    expect(rec.budget).toEqual({ laps: BUDGET, used: 0, left: BUDGET });
    expect(rec.jobs).toEqual([]);
  });

  it('every configuration outside a limit is refused, naming the setting, and costs nothing', async () => {
    const lab = await createLab(server, { seed: 102 });
    const a = agentFor(server, lab);
    const joined = await a.must('join_lab');
    expect(joined.budget).toMatchObject({ laps: BUDGET, used: 0, left: BUDGET });
    const wrong: string[] = [];
    for (const o of OUTSIDE) {
      const r = await a.call('train', { config: o.config });
      const setting = namedSetting(r.body);
      if (r.ok) wrong.push(`${o.name}: accepted`);
      else if (r.code !== 'invalid_arguments') wrong.push(`${o.name}: ${r.code} ${r.message}`);
      else if (!setting || !o.at.includes(setting))
        wrong.push(`${o.name}: named ${JSON.stringify(setting)}, not one of ${o.at.join(', ')}`);
      else if (setting !== '' && !namesInMessage(String(r.message), setting))
        wrong.push(`${o.name}: the message does not name ${setting}: ${r.message}`);
    }
    expect(wrong).toEqual([]);
    // Nothing was charged and no job exists.
    const status = await a.must('job_status');
    expect(status.jobs ?? []).toEqual([]);
    const rec = await record(server, lab.id);
    expect(rec.budget).toEqual({ laps: BUDGET, used: 0, left: BUDGET });
    expect(rec.jobs).toEqual([]);
    // Every refusal was logged as a call, refused.
    const trains = rec.calls.filter((c: any) => c.tool === 'train');
    expect(trains).toHaveLength(OUTSIDE.length);
    expect(trains.every((c: any) => c.ok === false)).toBe(true);
  });

  it('a job that costs more than is left is refused and costs nothing', async () => {
    const lab = await createLab(server, { seed: 103, budget: 20 });
    const a = agentFor(server, lab);
    await a.must('join_lab');
    const dear = smallConfig({ iterations: 3, runs: 8, laps: 1 }); // 24 laps
    const r = await a.call('train', { config: dear });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('budget_exhausted');
    let rec = await record(server, lab.id);
    expect(rec.budget).toEqual({ laps: 20, used: 0, left: 20 });
    expect(rec.jobs).toEqual([]);
    // One that fits is charged when it starts: exactly its cost.
    const t = await a.must('train', { config: smallConfig() }); // 8 laps
    expect(t.laps_charged).toBe(8);
    expect(t.budget).toMatchObject({ laps: 20, used: 8, left: 12 });
    const job = await untilJobEnds(a, t.job_id);
    expect(job.state).toBe('done');
    rec = await record(server, lab.id);
    expect(rec.budget).toEqual({ laps: 20, used: 8, left: 12 });
    expect(rec.jobs[0].laps_charged).toBe(8);
    expect(rec.jobs[0].refunded).toBe(false);
  }, 300_000);

  it('the configurations at the limits are accepted and charged; a job that fails is refunded with its error', async () => {
    const lab = await createLab(failing, { seed: 104 });
    const a = agentFor(failing, lab);
    await a.must('join_lab');
    for (const { name, config } of AT_LIMITS) {
      const t = await a.call('train', { config, note: name });
      expect(t.ok, `${name}: ${t.code} ${t.message}`).toBe(true);
      // Charged when it starts.
      expect(t.body.laps_charged, name).toBe(laps(config));
      expect(t.body.budget, name).toMatchObject({
        laps: BUDGET,
        used: laps(config),
        left: BUDGET - laps(config),
      });
      const job = await untilJobEnds(a, t.body.job_id, 60_000);
      expect(job.state, name).toBe('failed');
      expect(job.refunded, name).toBe(true);
      const s = await a.must('job_status');
      const budget = s.budget ?? (await record(failing, lab.id)).budget;
      expect(budget, `${name}: refunded`).toMatchObject({ laps: BUDGET, used: 0, left: BUDGET });
    }
    const rec = await record(failing, lab.id);
    expect(rec.jobs).toHaveLength(AT_LIMITS.length);
    for (const j of rec.jobs) {
      expect(j.state).toBe('failed');
      expect(j.refunded).toBe(true);
      expect(j.result).toBeNull();
      expect(typeof j.error).toBe('string');
      expect(j.error.length).toBeGreaterThan(0);
    }
    expect(rec.budget).toEqual({ laps: BUDGET, used: 0, left: BUDGET });
    // A failed job has no network to submit.
    const sub = await a.call('submit', { job_id: rec.jobs[0].job_id });
    expect(sub.ok).toBe(false);
    expect((await record(failing, lab.id)).submission).toBeNull();
  }, 300_000);

  it('one job at a time: a second train while one runs is refused and costs nothing', async () => {
    const lab = await createLab(hanging, { seed: 105 });
    const a = agentFor(hanging, lab);
    await a.must('join_lab');
    const first = await a.must('train', { config: smallConfig() });
    expect(['running', 'queued']).toContain(first.state);
    const second = await a.call('train', { config: smallConfig({ seed: 12 }) });
    expect(second.ok).toBe(false);
    expect(second.code).toBe('conflict');
    let rec = await record(hanging, lab.id);
    expect(rec.jobs).toHaveLength(1);
    expect(rec.budget).toEqual({ laps: BUDGET, used: 8, left: BUDGET - 8 });
    // Closing the lab stops the running job and refunds it.
    const closed = await hanging.cli(['lab', 'close', lab.id]);
    expect(closed.code, closed.stderr).toBe(0);
    rec = await record(hanging, lab.id);
    expect(rec.state).toBe('closed');
    expect(rec.closed_by).toBe('operator');
    expect(rec.jobs[0].state).toBe('stopped');
    expect(rec.jobs[0].refunded).toBe(true);
    expect(rec.budget).toEqual({ laps: BUDGET, used: 0, left: BUDGET });
    expect(rec.submission).toBeNull();
    expect(rec.scoring).toBe('not_submitted');
  }, 120_000);

  it('the deadline closes the lab: a running job is stopped and refunded, and no tool works after it', async () => {
    const lab = await createLab(hanging, { seed: 106, deadline: 1 });
    const a = agentFor(hanging, lab);
    // The deadline runs from the join, not from the creation.
    hanging.advance(3 * 3600_000);
    const joined = await a.must('join_lab');
    let rec = await record(hanging, lab.id);
    expect(rec.state).toBe('open');
    expect(rec.deadline_s).toBe(60);
    expect(Date.parse(rec.deadline_at) - Date.parse(rec.joined_at)).toBe(60_000);
    expect(joined.deadline_in_s ?? 60).toBeLessThanOrEqual(60);
    const t = await a.must('train', { config: smallConfig() });
    hanging.advance(59_000);
    expect((await a.call('job_status', { job_id: t.job_id })).ok).toBe(true);
    hanging.advance(1_000);
    for (const [tool, args] of [
      ['train', { config: smallConfig({ seed: 13 }) }],
      [
        'practice',
        { job_id: t.job_id, track_id: 'copper-quay', design: 'reference', kind: 'solo' },
      ],
      ['submit', { job_id: t.job_id }],
    ] as const) {
      const r = await a.call(tool, args);
      expect(r.ok, `${tool} after the deadline`).toBe(false);
      expect(r.code, tool).toBe('session_closed');
    }
    // A status read after the close says the lab is closed and the job stopped.
    const after = await a.call('job_status', { job_id: t.job_id });
    if (after.ok) {
      expect(after.body.lab_state).toBe('closed');
      expect(after.body.job.state).toBe('stopped');
    } else expect(after.code).toBe('session_closed');
    rec = await record(hanging, lab.id);
    expect(rec.state).toBe('closed');
    expect(rec.closed_by).toBe('deadline');
    expect(rec.jobs[0].state).toBe('stopped');
    expect(rec.jobs[0].refunded).toBe(true);
    expect(rec.budget).toEqual({ laps: BUDGET, used: 0, left: BUDGET });
    expect(rec.submission).toBeNull();
    expect(rec.scoring).toBe('not_submitted');
    expect(rec.score).toBeNull();
  }, 120_000);

  it('a lab created without --deadline has 180 minutes from the join', async () => {
    const lab = await createLab(server, { seed: 107 });
    const a = agentFor(server, lab);
    await a.must('join_lab');
    const rec = await record(server, lab.id);
    expect(rec.deadline_s).toBe(180 * 60);
    expect(rec.practice_budget).toBe(20);
    server.advance(180 * 60_000 - 1000);
    expect((await a.call('job_status')).ok).toBe(true);
    server.advance(1000);
    const r = await a.call('train', { config: smallConfig() });
    expect(r.code).toBe('session_closed');
    expect((await record(server, lab.id)).closed_by).toBe('deadline');
  });

  describe('a lab played to its submission', () => {
    let a: Agent;
    let jobId: string;
    let designs: string[];

    it('trains a job, which is charged at its start and not refunded when it finishes', async () => {
      const lab = await createLab(server, { seed: 108 });
      a = agentFor(server, lab);
      const joined = await a.must('join_lab');
      // The reference design and the baseline entries, by the ids join_lab gives them.
      designs = ['reference', ...joined.baseline_entries.map((e: any) => e.entry_id)];
      expect(designs.length).toBeGreaterThanOrEqual(4);
      const config = smallConfig();
      const t = await a.must('train', { config, note: 'qa11 rules' });
      jobId = t.job_id;
      expect(t.budget).toMatchObject({
        laps: BUDGET,
        used: laps(config),
        left: BUDGET - laps(config),
      });
      // A practice of a job that has not finished is refused, and is not counted.
      const early = await a.call('practice', {
        job_id: jobId,
        track_id: 'copper-quay',
        design: 'reference',
        kind: 'solo',
      });
      const job = await untilJobEnds(a, jobId);
      expect(job.state).toBe('done');
      const rec = await record(server, lab.id);
      expect(rec.budget).toEqual({ laps: BUDGET, used: laps(config), left: BUDGET - laps(config) });
      if (!early.ok) expect(rec.practices).toEqual([]);
    }, 300_000);

    it('twenty practices, and the twenty-first is refused', async () => {
      // A practice that is refused for its arguments is not counted.
      const bad = await a.call('practice', {
        job_id: jobId,
        track_id: 'qa-no-such-track',
        design: 'reference',
        kind: 'solo',
      });
      expect(bad.ok).toBe(false);
      let rec = await record(server, a.lab.id);
      const before = rec.practices.length;
      const tracks = ['copper-quay', 'hollow-ridge', 'long-reach'];
      for (let i = before; i < 20; i++) {
        const r = await a.call('practice', {
          job_id: jobId,
          track_id: tracks[i % tracks.length],
          design: designs[i % designs.length],
          kind: 'solo',
        });
        expect(r.ok, `practice ${i + 1}: ${r.code} ${r.message}`).toBe(true);
      }
      const over = await a.call('practice', {
        job_id: jobId,
        track_id: 'copper-quay',
        design: 'reference',
        kind: 'solo',
      });
      expect(over.ok).toBe(false);
      expect(over.code).toBe('budget_exhausted');
      rec = await record(server, a.lab.id);
      expect(rec.practices).toHaveLength(20);
      expect(rec.practices.map((p: any) => p.n)).toEqual(
        Array.from({ length: 20 }, (_, i) => i + 1),
      );
    }, 900_000);

    it('one submission: it closes the lab, and nothing works after it', async () => {
      const s = await a.must('submit', { job_id: jobId, note: 'qa11 rules' });
      expect(s).toBeDefined();
      const again = await a.call('submit', { job_id: jobId });
      expect(again.ok).toBe(false);
      expect(again.code).toBe('session_closed');
      expect((await a.call('train', { config: smallConfig() })).code).toBe('session_closed');
      const rec = await record(server, a.lab.id);
      expect(rec.state).toBe('closed');
      expect(rec.closed_by).toBe('submission');
      expect(rec.submission.job_id).toBe(jobId);
      expect(rec.calls.filter((c: any) => c.tool === 'submit' && c.ok)).toHaveLength(1);
    });
  });
});
