/**
 * Finding and talking to the owner of a data directory. The lock file names
 * the owner's pid and port; the operator token file authorizes operator calls.
 */
import type { HealthResponse } from '@gt3/shared';
import { request as httpRequest } from 'node:http';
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

/**
 * The server answered, but refused this address with 429 because of too many
 * failed authentication attempts from it. Waiting is the fix, not a restart.
 */
export class SignInPaused extends Error {
  constructor(
    readonly url: string,
    /** Seconds until the server accepts this address again. */
    readonly retryAfterS: number,
  ) {
    super(
      `The Project: GT3 server at ${url} answered, but sign-in from this address is paused after too many ` +
        `failed attempts. Try again in ${formatWait(retryAfterS)}.`,
    );
    this.name = 'SignInPaused';
  }
}

/** `45 s`, `4 min 12 s`, `5 min`. */
export function formatWait(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest === 0 ? `${m} min` : `${m} min ${rest} s`;
}

/** Seconds from a Retry-After header (delta-seconds or an HTTP date); 60 when it is missing or unreadable. */
export function retryAfterSeconds(header: string | null, now = Date.now()): number {
  if (header !== null) {
    const trimmed = header.trim();
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    const at = Date.parse(trimmed);
    if (!Number.isNaN(at)) return Math.max(0, Math.ceil((at - now) / 1000));
  }
  return 60;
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
        `Project: GT3 process ${info.pid} is using ${dir} without a server (a one-shot command, or a server still ` +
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
        if (res.status === 429) {
          throw new SignInPaused(url, retryAfterSeconds(res.headers.get('retry-after')));
        }
        const health = (await res.json()) as Partial<HealthResponse> & {
          error?: { message?: unknown };
        };
        if (health.app === 'gt3' && health.data_dir && resolve(health.data_dir) === dir) {
          return { url, pid: info.pid, port: info.port, token };
        }
        // A server that answered will not change its mind by asking again, and
        // asking again with a wrong token would count as failed attempts.
        if (health.app === 'gt3' && !health.data_dir) {
          throw new OwnerUnavailable(
            `The Project: GT3 server at ${url} answered but did not accept the operator token in ${dir} ` +
              `(the token file may have changed since it started).`,
          );
        }
        if (health.app === 'gt3') {
          throw new OwnerUnavailable(
            `The Project: GT3 server at ${url} serves a different data directory, not ${dir}.`,
          );
        }
        if (!res.ok && typeof health.error?.message === 'string') {
          lastProblem = `The server at ${url} refused the request (HTTP ${res.status}): ${health.error.message}`;
        } else {
          lastProblem = `Port ${info.port} does not answer as the Project: GT3 server for ${dir}.`;
        }
      } catch (err) {
        if (err instanceof SignInPaused || err instanceof OwnerUnavailable) throw err;
        lastProblem = `Project: GT3 process ${info.pid} owns ${dir} but does not answer at ${url}.`;
      }
    }
    if (Date.now() >= deadline) throw new OwnerUnavailable(`${lastProblem} Try again in a moment.`);
    await sleep(200);
  }
}

export interface LongResponse {
  status: number;
  header(name: string): string | null;
  /** The body parsed as JSON, or undefined if it is not JSON. */
  json: unknown;
}

/**
 * An HTTP call to a Project: GT3 server that may take as long as the work does.
 * `fetch` gives up after 300 s without response headers, but a race or a
 * verification queued behind a gauntlet on a loaded machine can take longer,
 * and the server stores the result whether or not anyone is still waiting.
 * Over plain http (every local owner URL) this uses node:http with no
 * timeout; any other URL falls back to fetch.
 */
export async function longRequest(
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
): Promise<LongResponse> {
  const target = new URL(url);
  if (target.protocol !== 'http:') {
    const res = await fetch(url, init);
    const text = await res.text();
    return { status: res.status, header: (n) => res.headers.get(n), json: parseJson(text) };
  }
  return new Promise<LongResponse>((resolvePromise, reject) => {
    const req = httpRequest(
      target,
      {
        method: init.method,
        headers: {
          ...init.headers,
          ...(init.body !== undefined
            ? { 'content-length': String(Buffer.byteLength(init.body)) }
            : {}),
        },
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolvePromise({
            status: res.statusCode ?? 0,
            header: (n) => {
              const v = res.headers[n.toLowerCase()];
              return v === undefined ? null : Array.isArray(v) ? v.join(', ') : v;
            },
            json: parseJson(text),
          });
        });
      },
    );
    req.on('error', reject);
    req.end(init.body);
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
