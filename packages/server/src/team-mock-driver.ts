/**
 * The scripted mock driver (SPEC "The driver"): a real MCP client handed `driver.txt` and nothing else,
 * for tests and `gt3 team play-mock --drive`. No model is called: every command, note and pause is
 * written here or in the script it is given. It drives in real time; tests give it a `wait` that moves
 * the server's clock instead of sleeping.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { Command } from '@gt3/shared';
import type { Gt3 } from './gt3.js';
import { createMcpServer, inProcessToolCaller, inProcessToolLister } from './mcp.js';

export interface DriveScript {
  /** Practice runs, each a list of one command per lap. */
  practice: Command[][];
  /** Radio calls by seconds after start_race, in order. Each is made after a race_status. */
  calls: { at_s: number; command: Command; note?: string }[];
  /** Seconds between race_status reads. */
  status_every_s: number;
  /** Seconds between a race_status and the call that follows it (the mock's "decision latency"). */
  think_s: number;
}

/** The script `gt3 team play-mock --drive` uses. */
export const MOCK_DRIVE: DriveScript = {
  practice: [['balanced', 'push'], ['save_tires']],
  calls: [
    { at_s: 12, command: 'push', note: 'Clear air ahead: push while the tires are fresh.' },
    { at_s: 70, command: 'defend', note: 'Car close behind: cover the inside.' },
    { at_s: 140, command: 'save_tires', note: 'Rears are going off: bring them home.' },
  ],
  status_every_s: 10,
  think_s: 2,
};

export function driverCodeFrom(prompt: string): string {
  const m = /driver code: (\S+)/.exec(prompt);
  if (!m) throw new Error('no driver code in the prompt');
  return m[1] as string;
}

export interface DriveCall {
  tool: string;
  args: Record<string, unknown>;
  isError: boolean;
  body: unknown;
}

export class MockDriver {
  readonly client = new Client({ name: 'gt3-mock-driver', version: '0.0.0' });
  readonly code: string;
  readonly seen: DriveCall[] = [];

  constructor(
    readonly prompt: string,
    /** Pass driver_code on every call (needed over stateless HTTP /mcp). */
    private readonly sendCode = true,
  ) {
    this.code = driverCodeFrom(prompt);
  }

  async connect(transport: Transport): Promise<void> {
    await this.client.connect(transport);
  }

  async call(tool: string, args: Record<string, unknown> = {}): Promise<DriveCall> {
    const full =
      this.sendCode || tool === 'join_drive' ? { driver_code: this.code, ...args } : args;
    const r = await this.client.callTool({ name: tool, arguments: full });
    const text = (r.content as { type: string; text: string }[])[0]?.text ?? '';
    const seen: DriveCall = { tool, args, isError: r.isError === true, body: JSON.parse(text) };
    this.seen.push(seen);
    return seen;
  }

  /**
   * Plays the script: joins (waiting for the sign-off), practises, starts the race, and reads the status
   * every `status_every_s`, making each scripted call `think_s` after the status read that precedes it,
   * until race_status says the race is over. `wait(ms)` passes time; `silent` makes no call after the
   * start (a driver gone quiet), only one read at the end.
   */
  async drive(
    script: DriveScript,
    wait: (ms: number) => Promise<void>,
    opts: { silent?: boolean; maxReads?: number } = {},
  ): Promise<{ over: boolean; reads: number; calls: number }> {
    for (let tries = 0; ; tries++) {
      const j = await this.call('join_drive');
      if (!j.isError) break;
      if (tries > 120) throw new Error(`join_drive kept failing: ${JSON.stringify(j.body)}`);
      await wait(5_000);
    }
    for (const commands of script.practice) {
      const r = await this.call('practice', { commands });
      if (r.isError) throw new Error(`practice failed: ${JSON.stringify(r.body)}`);
    }
    const s = await this.call('start_race');
    if (s.isError) throw new Error(`start_race failed: ${JSON.stringify(s.body)}`);
    let t = 0;
    let reads = 0;
    let made = 0;
    const max = opts.maxReads ?? 10_000;
    const over = (b: unknown): boolean =>
      typeof b === 'object' && b !== null && (b as { race?: unknown }).race === 'over';
    if (opts.silent) {
      await wait(3_600_000);
      const r = await this.call('race_status');
      return { over: over(r.body), reads: 1, calls: 0 };
    }
    const pending = [...script.calls];
    while (reads < max) {
      const next = pending[0];
      const step =
        next && next.at_s - script.think_s < t + script.status_every_s
          ? Math.max(0, next.at_s - script.think_s - t)
          : script.status_every_s;
      await wait(step * 1000);
      t += step;
      const r = await this.call('race_status');
      reads++;
      if (over(r.body)) return { over: true, reads, calls: made };
      if (next && t >= next.at_s - script.think_s - 1e-9) {
        await wait(script.think_s * 1000);
        t += script.think_s;
        const call = await this.call('radio', {
          command: next.command,
          ...(next.note ? { note: next.note } : {}),
        });
        if (!call.isError) made++;
        pending.shift();
      }
    }
    return { over: false, reads, calls: made };
  }
}

/** A mock driver connected to an in-process Gt3 instance over an in-memory MCP transport. */
export async function inProcessDriver(p: Gt3, prompt: string): Promise<MockDriver> {
  const d = new MockDriver(prompt);
  const [x, y] = InMemoryTransport.createLinkedPair();
  await createMcpServer(inProcessToolCaller(p), inProcessToolLister(p)).connect(y);
  await d.connect(x);
  return d;
}
