/**
 * Runs expensive simulator work (time trials, races, replay compression) off
 * the HTTP event loop, in a small pool of worker threads. Each worker loads its
 * own SimEngine from the same spec. The simulator is a pure function, so
 * results do not depend on the pool size or which worker ran a task.
 */
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import {
  SimError,
  isSimErrorCode,
  type RaceRequest,
  type SimEngine,
  type TimeTrialRequest,
} from '@paddock/shared';
import { ToolFailure } from './errors.js';
import type { SimSpec } from './sim-spec.js';
import {
  runTask,
  type RaceOutput,
  type SimTask,
  type SimTaskOutput,
  type TimeTrialOutput,
} from './sim-tasks.js';

export interface SimPool {
  runTimeTrial(req: TimeTrialRequest, opts?: { replayPath?: string }): Promise<TimeTrialOutput>;
  runRace(req: RaceRequest, opts?: { replayPath?: string }): Promise<RaceOutput>;
  /** Tasks queued or running. */
  readonly busy: number;
  close(): Promise<void>;
}

/** Pool size from the CPU count: one less than the cores, at least 1, at most 4. */
export function defaultPoolSize(): number {
  return Math.max(1, Math.min(4, availableParallelism() - 1));
}

/**
 * Runs tasks on the given engine in this thread, one per tick. For simulator
 * doubles in tests and for tools that never serve HTTP.
 */
export class InlineSimPool implements SimPool {
  private pending = 0;
  private closed = false;

  constructor(private readonly sim: SimEngine) {}

  get busy(): number {
    return this.pending;
  }

  private run<T extends SimTaskOutput>(task: SimTask): Promise<T> {
    if (this.closed)
      return Promise.reject(new ToolFailure('internal', 'The simulator pool is closed.'));
    this.pending++;
    return new Promise<T>((resolve, reject) => {
      setImmediate(() => {
        try {
          resolve(runTask(this.sim, task) as T);
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        } finally {
          this.pending--;
        }
      });
    });
  }

  runTimeTrial(
    req: TimeTrialRequest,
    opts: { replayPath?: string } = {},
  ): Promise<TimeTrialOutput> {
    return this.run({ op: 'timeTrial', req, ...opts });
  }

  runRace(req: RaceRequest, opts: { replayPath?: string } = {}): Promise<RaceOutput> {
    return this.run({ op: 'race', req, ...opts });
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}

interface Job {
  id: number;
  task: SimTask;
  resolve: (value: SimTaskOutput) => void;
  reject: (err: Error) => void;
}

interface Slot {
  worker: Worker;
  job: Job | undefined;
}

interface WorkerReply {
  id: number;
  ok: boolean;
  value?: SimTaskOutput;
  error?: { kind: 'sim' | 'other'; code?: string; message: string };
}

/** How the worker entry is started: the compiled .js, or the .ts source through tsx in development and tests. */
function workerLaunch(spec: SimSpec): {
  url: URL | string;
  eval: boolean;
  execArgv: string[];
  workerData: unknown;
} {
  const fromSource = import.meta.url.endsWith('.ts');
  if (!fromSource) {
    return {
      url: new URL('./sim-worker.js', import.meta.url),
      eval: false,
      execArgv: [],
      workerData: { spec },
    };
  }
  const entry = new URL('./sim-worker.ts', import.meta.url).href;
  const tsxApi = import.meta.resolve('tsx/esm/api');
  const code =
    `const { workerData } = require('node:worker_threads');` +
    `(async () => { const { register } = await import(workerData.tsxApi); register(); await import(workerData.entry); })()` +
    `.catch((err) => { setImmediate(() => { throw err; }); });`;
  return {
    url: code,
    eval: true,
    execArgv: ['--conditions=@paddock/source'],
    workerData: { spec, tsxApi, entry },
  };
}

export class WorkerSimPool implements SimPool {
  private readonly slots: Slot[] = [];
  private readonly queue: Job[] = [];
  private nextId = 1;
  private closed = false;
  private inFlight = 0;

  constructor(
    private readonly spec: SimSpec,
    readonly size: number = defaultPoolSize(),
  ) {
    if (!Number.isInteger(size) || size < 1)
      throw new Error('pool size must be a positive integer');
  }

  get busy(): number {
    return this.inFlight;
  }

  private spawn(): Slot {
    const launch = workerLaunch(this.spec);
    const worker = new Worker(launch.url, {
      eval: launch.eval,
      execArgv: launch.execArgv,
      workerData: launch.workerData,
    });
    const slot: Slot = { worker, job: undefined };
    worker.unref();
    worker.on('message', (reply: WorkerReply) => {
      const job = slot.job;
      if (!job || job.id !== reply.id) return;
      slot.job = undefined;
      worker.unref();
      this.inFlight--;
      if (reply.ok) job.resolve(reply.value as SimTaskOutput);
      else if (reply.error?.kind === 'sim' && isSimErrorCode(reply.error.code)) {
        job.reject(new SimError(reply.error.code, reply.error.message));
      } else job.reject(new Error(reply.error?.message ?? 'simulator worker error'));
      this.pump();
    });
    const lost = (why: string): void => {
      const i = this.slots.indexOf(slot);
      if (i >= 0) this.slots.splice(i, 1);
      const job = slot.job;
      slot.job = undefined;
      if (job) {
        this.inFlight--;
        job.reject(
          new ToolFailure(
            'internal',
            `The simulator worker stopped unexpectedly (${why}). The call was not completed.`,
          ),
        );
      }
      this.pump();
    };
    worker.on('error', (err) => lost(err.message));
    worker.on('exit', (code) => lost(`exit code ${code}`));
    this.slots.push(slot);
    return slot;
  }

  private pump(): void {
    if (this.closed) return;
    while (this.queue.length > 0) {
      let slot = this.slots.find((s) => s.job === undefined);
      if (!slot && this.slots.length < this.size) slot = this.spawn();
      if (!slot) return;
      const job = this.queue.shift() as Job;
      slot.job = job;
      slot.worker.ref();
      slot.worker.postMessage({ id: job.id, task: job.task });
    }
  }

  private run<T extends SimTaskOutput>(task: SimTask): Promise<T> {
    if (this.closed)
      return Promise.reject(new ToolFailure('internal', 'The simulator pool is closed.'));
    this.inFlight++;
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        id: this.nextId++,
        task,
        resolve: resolve as (v: SimTaskOutput) => void,
        reject,
      });
      this.pump();
    });
  }

  runTimeTrial(
    req: TimeTrialRequest,
    opts: { replayPath?: string } = {},
  ): Promise<TimeTrialOutput> {
    return this.run({ op: 'timeTrial', req, ...opts });
  }

  runRace(req: RaceRequest, opts: { replayPath?: string } = {}): Promise<RaceOutput> {
    return this.run({ op: 'race', req, ...opts });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const job of this.queue.splice(0)) {
      this.inFlight--;
      job.reject(new ToolFailure('internal', 'The simulator pool is closed.'));
    }
    const slots = this.slots.splice(0);
    await Promise.all(slots.map((s) => s.worker.terminate()));
  }
}
