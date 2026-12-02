// One owner process per data directory. It holds `<data>/gt3.lock` (created exclusively) with its pid
// and port; other invocations read the lock and talk to it. A lock whose pid is dead is stale.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { ensureDir } from './util.js';

export const LOCK_FILE = 'gt3.lock';
export const OPERATOR_TOKEN_FILE = 'operator-token';

export interface LockInfo {
  pid: number;
  /** null while the owner has no HTTP server (starting up, or a one-shot CLI command). */
  port: number | null;
  host?: string;
  started_at: string;
  nonce: string;
}

export class DataDirLocked extends Error {
  constructor(
    readonly dataDir: string,
    readonly info: LockInfo,
  ) {
    super(
      `Another Project: GT3 process (pid ${info.pid}${info.port ? `, port ${info.port}` : ''}) owns ${dataDir}.`,
    );
    this.name = 'DataDirLocked';
  }
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function parseLock(text: string): LockInfo | undefined {
  try {
    const v = JSON.parse(text) as Partial<LockInfo>;
    if (typeof v.pid !== 'number' || typeof v.nonce !== 'string') return undefined;
    return {
      pid: v.pid,
      port: typeof v.port === 'number' ? v.port : null,
      ...(typeof v.host === 'string' ? { host: v.host } : {}),
      started_at: String(v.started_at ?? ''),
      nonce: v.nonce,
    };
  } catch {
    return undefined;
  }
}

export function readLock(dataDir: string): LockInfo | undefined {
  const path = join(dataDir, LOCK_FILE);
  // A lock that is being created may briefly be empty; give the writer a moment.
  for (let i = 0; i < 10; i++) {
    if (!existsSync(path)) return undefined;
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
    const info = parseLock(text);
    if (info) return info;
    sleepSync(20);
  }
  return undefined;
}

export function liveOwner(dataDir: string): LockInfo | undefined {
  const info = readLock(dataDir);
  return info && pidAlive(info.pid) ? info : undefined;
}

// The 'exit' hook removes these on process.exit or an uncaught error. A kill by a signal skips it;
// that lock is stale and the next owner clears it.
const held = new Set<DataDirLock>();
let exitHookInstalled = false;

function releaseAllOnExit(): void {
  for (const lock of [...held]) lock.release();
}

export class DataDirLock {
  private released = false;

  private constructor(
    readonly dataDir: string,
    private info: LockInfo,
  ) {
    held.add(this);
    if (!exitHookInstalled) {
      exitHookInstalled = true;
      process.on('exit', releaseAllOnExit);
    }
  }

  static acquire(dataDir: string): DataDirLock {
    ensureDir(dataDir);
    const path = join(dataDir, LOCK_FILE);
    for (let attempt = 0; attempt < 5; attempt++) {
      const info: LockInfo = {
        pid: process.pid,
        port: null,
        started_at: new Date().toISOString(),
        nonce: randomBytes(8).toString('hex'),
      };
      let fd: number;
      try {
        fd = openSync(path, 'wx', 0o644);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        const current = readLock(dataDir);
        if (current && pidAlive(current.pid)) throw new DataDirLocked(dataDir, current);
        rmSync(path, { force: true });
        continue;
      }
      try {
        writeSync(fd, JSON.stringify(info));
      } finally {
        closeSync(fd);
      }
      return new DataDirLock(dataDir, info);
    }
    throw new Error(`Could not take the lock on ${dataDir}.`);
  }

  get port(): number | null {
    return this.info.port;
  }

  setPort(port: number | null, host?: string): void {
    if (this.released) return;
    const { host: _old, ...rest } = this.info;
    this.info = host ? { ...rest, port, host } : { ...rest, port };
    const path = join(this.dataDir, LOCK_FILE);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.info));
    renameSync(tmp, path);
  }

  // Synchronous, so it can run in the 'exit' hook.
  release(): void {
    if (this.released) return;
    this.released = true;
    held.delete(this);
    const current = readLock(this.dataDir);
    if (current && current.nonce === this.info.nonce) {
      rmSync(join(this.dataDir, LOCK_FILE), { force: true });
    }
  }
}

export function ensureOperatorToken(dataDir: string): string {
  const path = join(dataDir, OPERATOR_TOKEN_FILE);
  const existing = readOperatorToken(dataDir);
  if (existing) return existing;
  const token = randomBytes(32).toString('hex');
  writeFileSync(path, `${token}\n`, { mode: 0o600 });
  return token;
}

export function readOperatorToken(dataDir: string): string | undefined {
  const path = join(dataDir, OPERATOR_TOKEN_FILE);
  if (!existsSync(path)) return undefined;
  const token = readFileSync(path, 'utf8').trim();
  return token.length > 0 ? token : undefined;
}

export function tokensEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
