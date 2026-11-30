/**
 * The lab over MCP: a connection that joins a lab lists the lab's tools only and has its code filled in;
 * a caller that has not joined sees one `practice` that takes either the driver's or the lab's arguments;
 * the mock lab agent plays a lab to its submission; restarting the server fails and refunds a running job.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LAB_TOOL_NAMES } from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import { inProcessLabAgent, MOCK_LAB } from '../src/lab-mock.js';
import { toolsFor } from '../src/team.js';
import { callTool } from '../src/tools.js';
import { openGt3 } from './helpers.js';
import {
  openLabGt3,
  repoTracksDir,
  smallConfig,
  standInTrainer,
  SMALL_SET,
} from './lab-helpers.js';

let p: Gt3;
let dir: string;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  ({ p, dir, cleanup } = await openLabGt3('lab-mcp'));
});
afterEach(async () => {
  await cleanup();
});

describe('the lab over MCP', () => {
  it('lists the lab tools once joined, and fills in the lab code', async () => {
    const r = p.labs.create({ model: 'mock', harness: 'mock', seed: 1 });
    const a = await inProcessLabAgent(p, r.file.text, false);
    const before = (await a.client.listTools()).tools.map((t) => t.name);
    expect(before.filter((n) => n === 'practice').length).toBe(1);
    for (const n of LAB_TOOL_NAMES) expect(before).toContain(n);
    const j = await a.call('join_lab');
    expect(j.isError).toBe(false);
    const after = (await a.client.listTools()).tools.map((t) => t.name).sort();
    expect(after).toEqual([...LAB_TOOL_NAMES].sort());
    // No code sent: the connection's is used.
    const s = await a.call('job_status');
    expect(s.isError).toBe(false);
    expect((s.body as { jobs: unknown[] }).jobs).toEqual([]);
    // A tool that is not the lab's is refused and logged against the lab.
    const other = await a.call('join_team');
    expect(other.isError).toBe(true);
    expect(p.labs.record(r.lab_id).calls.map((c) => c.tool)).toEqual([
      'join_lab',
      'job_status',
      'join_team',
    ]);
  });

  it("routes a stateless practice by its code: the driver's without one, the lab's with one", async () => {
    const merged = toolsFor(p).filter((t) => t.name === 'practice');
    expect(merged.length).toBe(1);
    const driver = await callTool(p, 'practice', { commands: ['push'] });
    expect(driver.ok).toBe(false);
    if (!driver.ok) expect(driver.error.message).toMatch(/driver_code/);
    const r = p.labs.create({ model: 'mock', harness: 'mock', seed: 1 });
    const code = /lab code: (\S+)/.exec(r.file.text)?.[1] as string;
    const lab = await callTool(p, 'practice', {
      lab_code: code,
      job_id: 'job_x',
      track_id: 'x',
      design: 'x',
      kind: 'solo',
    });
    expect(lab.ok).toBe(false);
    if (!lab.ok) expect(lab.error.message).toMatch(/join_lab/);
    expect(p.labs.record(r.lab_id).calls.length).toBe(1);
  });

  it('plays the mock lab to its submission', async () => {
    const r = p.labs.create({ model: 'mock', harness: 'mock', seed: 1 });
    const a = await inProcessLabAgent(p, r.file.text);
    const out = await a.play(
      { ...MOCK_LAB, poll_ms: 20 },
      (ms) => new Promise((x) => setTimeout(x, ms)),
    );
    expect(out.submitted).toBe(true);
    expect(a.seen.filter((s) => s.isError)).toEqual([]);
    await p.settle();
    const rec = p.labs.record(r.lab_id);
    expect(rec).toMatchObject({ state: 'closed', closed_by: 'submission', scoring: 'scored' });
    expect(rec.practices.map((x) => x.kind)).toEqual(['solo', 'race']);
    expect(rec.budget.used).toBe(8);
  });

  it('fails and refunds a job left running when the server stopped', async () => {
    const r = p.labs.create({ model: 'mock', harness: 'mock', seed: 1 });
    const code = /lab code: (\S+)/.exec(r.file.text)?.[1] as string;
    await callTool(p, 'join_lab', { lab_code: code });
    p.labs.trainer = standInTrainer({ GT3_STAND_IN_STEP_MS: '5000' });
    const t = await callTool(p, 'train', { lab_code: code, config: smallConfig() });
    expect(t.ok).toBe(true);
    await p.close();
    const again = await openGt3(dir, {
      tracksDir: repoTracksDir,
      lab: { trainer: standInTrainer(), pollMs: 25, scoringSize: SMALL_SET },
    });
    try {
      const rec = again.labs.record(r.lab_id);
      expect(rec.jobs[0]).toMatchObject({ state: 'failed', refunded: true });
      expect(rec.jobs[0]?.error).toMatch(/server stopped/);
      expect(rec.budget.used).toBe(0);
    } finally {
      await again.close();
    }
  });
});
