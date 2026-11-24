/**
 * Finding and talking to the owner of a data directory. The lock file names
 * the owner's pid and port; the operator token file authorizes operator calls.
 */
import type { HealthResponse } from '@paddock/shared';
import { resolve } from 'node:path';
import { liveOwner, readOperatorToken } from './lock.js';
import { urlHostPart } from './network.js';

export interface OwnerRef {
  url: string;
  pid: number;
  port: number;
  /** The operator token, read from the data directory. */
  token: string;
}

/** A live process owns the directory but cannot be reached as a server. */
export class OwnerUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OwnerUnavailable';
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * The live owner of `dataDir`, or undefined when nobody owns it (no lock, or a
 * stale one). Waits up to `waitMs` for an owner that is still starting. Throws
 * OwnerUnavailable when a live owner never answers; it never falls back to
 * opening the directory alongside it.
 */
export async function findOwner(dataDir: string, waitMs = 15000): Promise<OwnerRef | undefined> {
  const dir = resolve(dataDir);
  const deadline = Date.now() + waitMs;
  let lastProblem: string;
  for (;;) {
    const info = liveOwner(dir);
    if (!info) return undefined;
    if (info.port === null) {
      lastProblem =
        `Paddock process ${info.pid} is using ${dir} without a server (a one-shot command, or a server still ` +
        `starting).`;
    } else {
      const url = `http://${info.host ? urlHostPart(info.host) : '127.0.0.1'}:${info.port}`;
      const token = readOperatorToken(dir);
      if (!token) throw new OwnerUnavailable(`The operator token file in ${dir} is missing.`);
      try {
        // data_dir is only revealed to a caller that holds the operator token.
        const res = await fetch(`${url}/api/health`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(3000),
        });
        const health = (await res.json()) as Partial<HealthResponse>;
        if (health.app === 'paddock' && health.data_dir && resolve(health.data_dir) === dir) {
          return { url, pid: info.pid, port: info.port, token };
        }
        lastProblem = `Port ${info.port} does not answer as the Paddock server for ${dir}.`;
      } catch {
        lastProblem = `Paddock process ${info.pid} owns ${dir} but does not answer at ${url}.`;
      }
    }
    if (Date.now() >= deadline) throw new OwnerUnavailable(`${lastProblem} Try again in a moment.`);
    await sleep(200);
  }
}
