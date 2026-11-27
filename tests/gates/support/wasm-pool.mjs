// A pool of worker threads, each with its own instance of the canonical WASM simulator
// (wasm-worker.mjs). Used by the gate 3 and 4 suites and by QA's measurement scripts.
import { readFileSync, readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

export const repoUrl = new URL('../../../', import.meta.url);

export function readJson(relative) {
  return JSON.parse(readFileSync(new URL(relative, repoUrl), 'utf8'));
}

/** Every public track in tracks/, sorted by file name. */
export function publicTracks() {
  return readdirSync(new URL('tracks/', repoUrl))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => readJson(`tracks/${f}`));
}

export class SimError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

/** PADDOCK_QA_WORKERS, or half the cores, between 2 and 6. */
export function defaultWorkers() {
  const env = Number(process.env.PADDOCK_QA_WORKERS);
  if (Number.isInteger(env) && env > 0) return env;
  return Math.max(2, Math.min(6, Math.floor(availableParallelism() / 2)));
}

export class WasmPool {
  constructor(size = defaultWorkers()) {
    this.workers = [];
    this.idle = [];
    this.queue = [];
    this.pending = new Map();
    this.nextId = 0;
    for (let i = 0; i < size; i++) {
      const w = new Worker(new URL('./wasm-worker.mjs', import.meta.url), { execArgv: [] });
      w.on('message', (m) => {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        const next = this.queue.shift();
        if (next) {
          this.pending.set(next.msg.id, next.p);
          w.postMessage(next.msg);
        } else {
          this.idle.push(w);
        }
        if (!p) return;
        if (m.envelope.ok) p.resolve({ value: m.envelope.value, ms: m.ms });
        else p.reject(new SimError(m.envelope.error.code, m.envelope.error.message));
      });
      w.on('error', (err) => {
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
      });
      this.workers.push(w);
      this.idle.push(w);
    }
  }

  get size() {
    return this.workers.length;
  }

  /** Calls one export. Resolves with { value, ms }, rejects with SimError on an error envelope. */
  call(fn, request) {
    return new Promise((resolve, reject) => {
      const msg = { id: this.nextId++, fn, request };
      const p = { resolve, reject };
      const w = this.idle.pop();
      if (w) {
        this.pending.set(msg.id, p);
        w.postMessage(msg);
      } else {
        this.queue.push({ msg, p });
      }
    });
  }

  async value(fn, request) {
    return (await this.call(fn, request)).value;
  }

  async close() {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}

/** Percentile by linear interpolation between order statistics (p in 0..100). */
export function percentile(values, p) {
  const v = [...values].sort((a, b) => a - b);
  if (v.length === 0) return NaN;
  const x = ((v.length - 1) * p) / 100;
  const lo = Math.floor(x);
  const hi = Math.ceil(x);
  return v[lo] + (v[hi] - v[lo]) * (x - lo);
}
