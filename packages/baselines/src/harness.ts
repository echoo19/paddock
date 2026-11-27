/**
 * Time-trial evaluation of designs through the canonical WASM simulator,
 * parallel across worker threads (each loads its own simulator). Results are
 * assembled by task index, so they never depend on the worker count or on
 * which worker finished first. A cache keyed by design, track, laps, seed,
 * simulator version, and ruleset content skips runs already done.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { Design, Ruleset, SimEngine } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { canonicalJson, contentHash, repoRoot, sha256Hex, TT, type TrackRef } from './protocol.js';
import { runOnce, scoredTime, type RunResult } from './run.js';
import { performanceOnly } from './space.js';
import type { WorkerTask } from './worker.js';

export interface EvalTask {
  design: Design;
  track: TrackRef;
  laps: number;
  seed: number;
}

export interface EvaluatorOptions {
  ruleset: Ruleset;
  /** Every track a task may name. */
  tracks: readonly TrackRef[];
  /** Worker threads; 0 runs in this thread. Default 0. */
  workers?: number;
  /** Directory for the persistent cache, or null for memory only. Default null. */
  cacheDir?: string | null;
}

/** Bumped whenever RunResult changes shape, so a cache never serves results missing a field. */
export const RESULT_FORMAT = 2;

/** Default cache location, inside the repo's gitignored scratch directory. */
export function defaultCacheDir(): string {
  return join(repoRoot(), '.tmp', 'baselines-cache');
}

/** Where the compiled worker lives: next to this file in dist, or in dist when running from source. */
function workerUrl(): URL {
  const here = fileURLToPath(import.meta.url);
  if (here.endsWith('.js')) return new URL('./worker.js', import.meta.url);
  const built = new URL('../dist/worker.js', import.meta.url);
  if (!existsSync(built)) {
    throw new Error(
      'Worker threads run the compiled worker: build it first with ' +
        '`pnpm --filter @paddock/shared build && pnpm --filter @paddock/baselines build`.',
    );
  }
  return built;
}

function stripConditions(opts: string | undefined): string {
  return (opts ?? '')
    .split(/\s+/)
    .filter((o) => o && !o.startsWith('--conditions') && !o.startsWith('-C'))
    .join(' ');
}

interface PoolWorker {
  worker: Worker;
  busy: boolean;
}

interface Pending {
  task: WorkerTask;
  resolve: (r: RunResult) => void;
  reject: (e: Error) => void;
}

export class Evaluator {
  readonly ruleset: Ruleset;
  readonly rulesetHash: string;
  readonly simVersion: string;
  readonly workerCount: number;
  /** Simulator runs actually executed (cache misses). */
  runs = 0;
  /** Cache hits. */
  hits = 0;

  private readonly sim: SimEngine;
  private readonly tracksByHash = new Map<string, TrackRef>();
  private readonly cache = new Map<string, RunResult>();
  private readonly cacheFile: string | null;
  private pool: PoolWorker[] = [];
  private queue: Pending[] = [];
  private inflight = new Map<number, Pending>();
  private nextId = 1;

  private constructor(opts: EvaluatorOptions, sim: SimEngine) {
    this.sim = sim;
    this.ruleset = opts.ruleset;
    this.rulesetHash = contentHash(opts.ruleset);
    this.simVersion = sim.version();
    this.workerCount = opts.workers ?? 0;
    for (const t of opts.tracks) this.tracksByHash.set(t.hash, t);
    const dir = opts.cacheDir ?? null;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      this.cacheFile = join(
        dir,
        `${this.simVersion}-${this.rulesetHash.slice(0, 16)}-r${RESULT_FORMAT}.jsonl`,
      );
      if (existsSync(this.cacheFile)) {
        for (const line of readFileSync(this.cacheFile, 'utf8').split('\n')) {
          if (!line) continue;
          try {
            const { k, r } = JSON.parse(line) as { k: string; r: RunResult };
            this.cache.set(k, r);
          } catch {
            // A torn last line from an interrupted run: ignore it.
          }
        }
      }
    } else {
      this.cacheFile = null;
    }
  }

  static async create(opts: EvaluatorOptions): Promise<Evaluator> {
    const ev = new Evaluator(opts, loadWasmSim());
    await ev.startWorkers();
    return ev;
  }

  private async startWorkers(): Promise<void> {
    if (this.workerCount <= 0) return;
    const url = workerUrl();
    const tracks: Record<string, unknown> = {};
    for (const [h, t] of this.tracksByHash) tracks[h] = t.track;
    const starts: Promise<void>[] = [];
    for (let i = 0; i < this.workerCount; i++) {
      // The compiled worker resolves @paddock/shared to its build, whatever conditions this process runs with.
      const worker = new Worker(url, {
        workerData: { ruleset: this.ruleset, tracks },
        execArgv: [],
        env: { ...process.env, NODE_OPTIONS: stripConditions(process.env.NODE_OPTIONS) },
      });
      const pw: PoolWorker = { worker, busy: true };
      starts.push(
        new Promise<void>((resolve, reject) => {
          const onReady = (msg: { ready?: boolean; version?: string }): void => {
            if (!msg.ready) return;
            worker.off('message', onReady);
            if (msg.version !== this.simVersion) {
              reject(new Error(`worker simulator ${msg.version} != ${this.simVersion}`));
              return;
            }
            worker.on('message', (m: { id: number; result?: RunResult; error?: string }) =>
              this.onReply(pw, m),
            );
            pw.busy = false;
            resolve();
          };
          worker.on('message', onReady);
          worker.once('error', reject);
        }),
      );
      worker.on('error', (err) => this.failAll(err));
      this.pool.push(pw);
    }
    await Promise.all(starts);
  }

  private failAll(err: Error): void {
    for (const p of this.inflight.values()) p.reject(err);
    this.inflight.clear();
    for (const p of this.queue) p.reject(err);
    this.queue = [];
  }

  private onReply(pw: PoolWorker, m: { id: number; result?: RunResult; error?: string }): void {
    const p = this.inflight.get(m.id);
    this.inflight.delete(m.id);
    pw.busy = false;
    if (p) {
      if (m.result) p.resolve(m.result);
      else p.reject(new Error(m.error ?? 'worker error'));
    }
    this.pump();
  }

  private pump(): void {
    for (const pw of this.pool) {
      if (pw.busy) continue;
      const next = this.queue.shift();
      if (!next) return;
      pw.busy = true;
      this.inflight.set(next.task.id, next);
      pw.worker.postMessage(next.task);
    }
  }

  /** The cache key: design (performance fields), track content, laps, seed, simulator, ruleset. */
  key(design: Design, track: TrackRef, laps: number, seed: number): string {
    return sha256Hex(
      canonicalJson({
        design: performanceOnly(design),
        track: track.hash,
        laps,
        seed,
        sim: this.simVersion,
        ruleset: this.rulesetHash,
      }),
    );
  }

  /** Runs every task (cache first). Results are in task order. */
  async run(tasks: readonly EvalTask[]): Promise<RunResult[]> {
    const keys = tasks.map((t) => this.key(t.design, t.track, t.laps, t.seed));
    const todo = new Map<string, EvalTask>();
    for (let i = 0; i < tasks.length; i++) {
      const k = keys[i] as string;
      if (this.cache.has(k)) this.hits++;
      else if (!todo.has(k)) todo.set(k, tasks[i] as EvalTask);
    }
    const missing = [...todo.entries()];
    const results = await Promise.all(missing.map(([, t]) => this.exec(t)));
    const lines: string[] = [];
    missing.forEach(([k], i) => {
      const r = results[i] as RunResult;
      this.cache.set(k, r);
      lines.push(JSON.stringify({ k, r }));
    });
    this.runs += missing.length;
    if (this.cacheFile && lines.length) appendFileSync(this.cacheFile, lines.join('\n') + '\n');
    return keys.map((k) => this.cache.get(k) as RunResult);
  }

  private exec(t: EvalTask): Promise<RunResult> {
    if (!this.tracksByHash.has(t.track.hash)) {
      return Promise.reject(new Error(`track ${t.track.id} was not given to the evaluator`));
    }
    const design = performanceOnly(t.design);
    if (this.pool.length === 0) {
      return new Promise((resolve, reject) => {
        setImmediate(() => {
          try {
            resolve(runOnce(this.sim, design, this.ruleset, t.track.track, t.laps, t.seed));
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
      });
    }
    return new Promise((resolve, reject) => {
      const task: WorkerTask = {
        id: this.nextId++,
        design,
        trackHash: t.track.hash,
        laps: t.laps,
        seed: t.seed,
      };
      this.queue.push({ task, resolve, reject });
      this.pump();
    });
  }

  /**
   * Protocol time-trial score of each design on the given tracks: the sum of
   * per-track scored times (a DNF scores the full limit, as the server does).
   */
  async score(
    designs: readonly Design[],
    tracks: readonly TrackRef[],
    laps: number = TT.laps,
    seed: number = TT.seed,
  ): Promise<DesignScore[]> {
    const tasks: EvalTask[] = [];
    for (const design of designs)
      for (const track of tracks) tasks.push({ design, track, laps, seed });
    const res = await this.run(tasks);
    return designs.map((_, i) => {
      const per = tracks.map((track, j) => {
        const r = res[i * tracks.length + j] as RunResult;
        return {
          track_id: track.id,
          scored_s: scoredTime(r, laps, TT.dnf_seconds_per_lap),
          run: r,
        };
      });
      return { total_s: round3(per.reduce((s, p) => s + p.scored_s, 0)), tracks: per };
    });
  }

  async close(): Promise<void> {
    await Promise.all(this.pool.map((p) => p.worker.terminate()));
    this.pool = [];
  }
}

export interface DesignScore {
  total_s: number;
  tracks: { track_id: string; scored_s: number; run: RunResult }[];
}

export function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
