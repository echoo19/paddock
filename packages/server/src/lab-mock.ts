/**
 * The scripted mock lab agent (SPEC "The driver lab"): a real MCP client handed `lab.txt` and nothing else,
 * for tests and `gt3 lab play-mock`. No model is called: every configuration, practice and pause is written
 * here or in the script it is given.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { LabTrainConfig } from '@gt3/shared';
import type { Gt3 } from './gt3.js';
import { createMcpServer, inProcessToolCaller, inProcessToolLister } from './mcp.js';

export interface LabScript {
  /** The jobs to train, in order; each waits for the one before it. */
  jobs: { config: LabTrainConfig; note?: string }[];
  /** Practices of the job at `job` (an index into `jobs`), after it has finished. */
  practice: {
    job: number; /** A public track id, or `first` for the first that join_lab lists. */
    track_id: string;
    design: string;
    kind: 'solo' | 'race';
  }[];
  /** The job to submit (an index into `jobs`), or null to submit nothing. */
  submit: number | null;
  /** Milliseconds between job_status reads while a job runs. */
  poll_ms: number;
}

/** A small, legal job: 2 iterations of 4 runs of 1 lap (8 training laps). */
export const MOCK_LAB_CONFIG: LabTrainConfig = {
  seed: 7,
  hidden: [16, 8],
  inputs: ['car_dynamics', 'line', 'profile', 'landmarks', 'tires'],
  iterations: 2,
  runs: 4,
  laps: 1,
  training_cars: { reference: true, baselines: false, random_designs: 2 },
  tracks: { public: [], generated: 1 },
  race_share: 0,
  manners: { push: 0, balanced: 1, save_tires: 0, defend: 0 },
  fit: { epochs: 2, final_epochs: 2, lr_start: 0.003, lr_end: 0.001, batch: 64 },
};

/** The script `gt3 lab play-mock` uses: one small job, a solo and a race practice, then the submission. */
export const MOCK_LAB: LabScript = {
  jobs: [{ config: MOCK_LAB_CONFIG, note: 'A small first job to see the loss move.' }],
  practice: [
    { job: 0, track_id: 'first', design: 'reference', kind: 'solo' },
    { job: 0, track_id: 'first', design: 'reference', kind: 'race' },
  ],
  submit: 0,
  poll_ms: 500,
};

export function labCodeFrom(prompt: string): string {
  const m = /lab code: (\S+)/.exec(prompt);
  if (!m) throw new Error('no lab code in the prompt');
  return m[1] as string;
}

export interface LabCallSeen {
  tool: string;
  args: Record<string, unknown>;
  isError: boolean;
  body: unknown;
}

export class MockLabAgent {
  readonly client = new Client({ name: 'gt3-mock-lab', version: '0.0.0' });
  readonly code: string;
  readonly seen: LabCallSeen[] = [];

  constructor(
    readonly prompt: string,
    /** Pass lab_code on every call (needed over stateless HTTP /mcp). */
    private readonly sendCode = true,
  ) {
    this.code = labCodeFrom(prompt);
  }

  async connect(transport: Transport): Promise<void> {
    await this.client.connect(transport);
  }

  async call(tool: string, args: Record<string, unknown> = {}): Promise<LabCallSeen> {
    const full = this.sendCode || tool === 'join_lab' ? { lab_code: this.code, ...args } : args;
    const r = await this.client.callTool({ name: tool, arguments: full });
    const text = (r.content as { type: string; text: string }[])[0]?.text ?? '';
    const seen: LabCallSeen = { tool, args, isError: r.isError === true, body: JSON.parse(text) };
    this.seen.push(seen);
    return seen;
  }

  /**
   * Plays the script: joins, trains each job and reads its status until it ends, practises, and submits.
   * `wait(ms)` passes time between status reads.
   */
  async play(
    script: LabScript,
    wait: (ms: number) => Promise<void>,
  ): Promise<{ jobs: string[]; submitted: boolean }> {
    const j = await this.call('join_lab');
    if (j.isError) throw new Error(`join_lab failed: ${JSON.stringify(j.body)}`);
    const firstTrack = ((j.body as { public_tracks?: { id: string }[] }).public_tracks ?? [])[0]
      ?.id;
    const jobs: string[] = [];
    for (const job of script.jobs) {
      const t = await this.call('train', {
        config: job.config,
        ...(job.note !== undefined ? { note: job.note } : {}),
      });
      if (t.isError) throw new Error(`train failed: ${JSON.stringify(t.body)}`);
      const id = (t.body as { job_id: string }).job_id;
      jobs.push(id);
      for (let reads = 0; ; reads++) {
        if (reads > 100_000) throw new Error('the job never ended');
        await wait(script.poll_ms);
        const s = await this.call('job_status', { job_id: id });
        const state = (s.body as { job?: { state?: string } }).job?.state;
        if (state && state !== 'running') break;
      }
    }
    for (const pr of script.practice) {
      const r = await this.call('practice', {
        job_id: jobs[pr.job],
        track_id: pr.track_id === 'first' ? firstTrack : pr.track_id,
        design: pr.design,
        kind: pr.kind,
      });
      if (r.isError) throw new Error(`practice failed: ${JSON.stringify(r.body)}`);
    }
    if (script.submit === null) return { jobs, submitted: false };
    const s = await this.call('submit', {
      job_id: jobs[script.submit],
      note: 'The small job: it is what I have.',
    });
    if (s.isError) throw new Error(`submit failed: ${JSON.stringify(s.body)}`);
    return { jobs, submitted: true };
  }
}

/** A mock lab agent connected to an in-process Gt3 instance over an in-memory MCP transport. */
export async function inProcessLabAgent(
  p: Gt3,
  prompt: string,
  sendCode = true,
): Promise<MockLabAgent> {
  const a = new MockLabAgent(prompt, sendCode);
  const [x, y] = InMemoryTransport.createLinkedPair();
  await createMcpServer(inProcessToolCaller(p), inProcessToolLister(p)).connect(y);
  await a.connect(x);
  return a;
}
