/**
 * Runs expensive simulator work (time trials, races, replay compression) off
 * the HTTP event loop, in a small pool of worker threads. Each worker loads its
 * own SimEngine from the same spec. The simulator is a pure function, so
 * results do not depend on the pool size or which worker ran a task.
 *
 * Two priorities keep a long gauntlet from holding up an agent's test run:
 * interactive tasks (test runs, races someone is waiting on) always start
 * before queued background tasks (gauntlet races, standings time trials,
 * verification), and background tasks never occupy every worker of a pool
 * that has more than one, so an interactive task never waits for a gauntlet
 * race to finish. Within a priority, tasks start in arrival order. A running
 * task is never interrupted: the simulator always ends a run on its own, at
 * the latest at its simulated time limit.
 */
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import {
  SimError,
  isSimErrorCode,
  type RaceRequest,
  type SimEngine,
  type TimeTrialRequest,
} from '@gt3/shared';
import { ToolFailure } from './errors.js';
import type { SimSpec } from './sim-spec.js';
import {
  runTask,
  type RaceOutput,
  type RaceStatusOutput,
  type SimTask,
  type SimTaskOutput,
  type TimeTrialOutput,
} from './sim-tasks.js';

/** `interactive` (the default) for work someone is waiting on; `background` for batch work. */
export type SimPriority = 'interactive' | 'background';

export interface SimRunOptions {
  /** Write the replay, gzip-compressed, to this path. */
  replayPath?: string;
  priority?: SimPriority;
}

export interface SimPool {
  runTimeTrial(req: TimeTrialRequest, opts?: SimRunOptions): Promise<TimeTrialOutput>;
  runRace(req: RaceRequest, opts?: SimRunOptions): Promise<RaceOutput>;
  /** A race stopped at `stop_at_s`: its RaceStatus. */
  raceStatus(
    req: RaceRequest & { stop_at_s: number },
    opts?: Pick<SimRunOptions, 'priority'>,
  ): Promise<RaceStatusOutput>;
  /**
   * Moves a queued background task (by the promise its run returned) to the
   * interactive queue. Does nothing once it has started or for any other promise.
   */
  promote(task: Promise<unknown>): void;
  /** Tasks queued or running. */
  readonly busy: number;
  close(): Promise<void>;
}

/** How many tasks of each priority are waiting to start. */
export interface SimQueueDepth {
  interactive: number;
  background: number;
}

/** Workers background tasks may hold at once: all but one, when there is more than one. */
export function backgroundSlots(size: number): number {
  return size > 1 ? size - 1 : 1;
}

/** Two FIFO queues, interactive first, with promotion by task promise. */
class TaskQueue<J extends { priority: SimPriority }> {
  readonly interactive: J[] = [];
  readonly background: J[] = [];
  private readonly byPromise = new WeakMap<Promise<unknown>, J>();

  push(job: J, promise: Promise<unknown>): void {
    this.byPromise.set(promise, job);
    (job.priority === 'interactive' ? this.interactive : this.background).push(job);
  }

  promote(promise: Promise<unknown>): void {
    const job = this.byPromise.get(promise);
    if (!job || job.priority === 'interactive') return;
    const i = this.background.indexOf(job);
    if (i < 0) return;
    this.background.splice(i, 1);
    job.priority = 'interactive';
    this.interactive.push(job);
  }

  /** The next job to start, given how many background jobs are running and the cap. */
  next(backgroundRunning: number, backgroundCap: number): J | undefined {
    if (this.interactive.length > 0) return this.interactive.shift();
    if (this.background.length > 0 && backgroundRunning < backgroundCap) {
      return this.background.shift();
    }
    return undefined;
  }

  drain(): J[] {
    return [...this.interactive.splice(0), ...this.background.splice(0)];
  }

  get depth(): SimQueueDepth {
    return { interactive: this.interactive.length, background: this.background.length };
  }
}

/** Pool size from the CPU count: one less than the cores, at least 1, at most 4. */
export function defaultPoolSize(): number {
  return Math.max(1, Math.min(4, availableParallelism() - 1));
}

interface InlineJob {
  task: SimTask;
  priority: SimPriority;
  resolve: (value: SimTaskOutput) => void;
  reject: (err: Error) => void;
}

/**
 * Runs tasks on the given engine in this thread, one per event-loop turn, in
 * priority order. For simulator doubles in tests and for tools that never
 * serve HTTP.
 */
export class InlineSimPool implements SimPool {
  private readonly queue = new TaskQueue<InlineJob>();
  private pending = 0;
  private scheduled = false;
  private closed = false;

  constructor(private readonly sim: SimEngine) {}

  get busy(): number {
    return this.pending;
  }

  get queued(): SimQueueDepth {
    return this.queue.depth;
  }

  private schedule(): void {
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      const job = this.queue.next(0, 1);
      if (!job) return;
      try {
        job.resolve(runTask(this.sim, job.task));
      } catch (err) {
        job.reject(err instanceof Error ? err : new Error(String(err)));
      } finally {
        this.pending--;
      }
      const depth = this.queue.depth;
      if (depth.interactive + depth.background > 0) this.schedule();
    });
  }

  private run<T extends SimTaskOutput>(task: SimTask, priority: SimPriority): Promise<T> {
    if (this.closed)
      return Promise.reject(new ToolFailure('internal', 'The simulator pool is closed.'));
    this.pending++;
    let job: InlineJob | undefined;
    const promise = new Promise<T>((resolve, reject) => {
      job = { task, priority, resolve: resolve as (v: SimTaskOutput) => void, reject };
    });
    this.queue.push(job as unknown as InlineJob, promise);
    this.schedule();
    return promise;
  }

  runTimeTrial(req: TimeTrialRequest, opts: SimRunOptions = {}): Promise<TimeTrialOutput> {
    const { priority = 'interactive', ...rest } = opts;
    return this.run({ op: 'timeTrial', req, ...rest }, priority);
  }

  runRace(req: RaceRequest, opts: SimRunOptions = {}): Promise<RaceOutput> {
    const { priority = 'interactive', ...rest } = opts;
    return this.run({ op: 'race', req, ...rest }, priority);
  }

  raceStatus(
    req: RaceRequest & { stop_at_s: number },
    opts: Pick<SimRunOptions, 'priority'> = {},
  ): Promise<RaceStatusOutput> {
    return this.run({ op: 'raceStatus', req }, opts.priority ?? 'interactive');
  }

  promote(task: Promise<unknown>): void {
    this.queue.promote(task);
  }

  close(): Promise<void> {
    this.closed = true;
    for (const job of this.queue.drain()) {
      this.pending--;
      job.reject(new ToolFailure('internal', 'The simulator pool is closed.'));
    }
    return Promise.resolve();
  }
}

interface Job {
  id: number;
  task: SimTask;
  priority: SimPriority;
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
    execArgv: ['--conditions=@gt3/source'],
    workerData: { spec, tsxApi, entry },
  };
}

export class WorkerSimPool implements SimPool {
  private readonly slots: Slot[] = [];
  private readonly queue = new TaskQueue<Job>();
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

  get queued(): SimQueueDepth {
    return this.queue.depth;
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
    for (;;) {
      const free = this.slots.find((s) => s.job === undefined);
      if (!free && this.slots.length >= this.size) return;
      const backgroundRunning = this.slots.filter((s) => s.job?.priority === 'background').length;
      const job = this.queue.next(backgroundRunning, backgroundSlots(this.size));
      if (!job) return;
      const slot = free ?? this.spawn();
      slot.job = job;
      slot.worker.ref();
      slot.worker.postMessage({ id: job.id, task: job.task });
    }
  }

  private run<T extends SimTaskOutput>(task: SimTask, priority: SimPriority): Promise<T> {
    if (this.closed)
      return Promise.reject(new ToolFailure('internal', 'The simulator pool is closed.'));
    this.inFlight++;
    let job: Job | undefined;
    const promise = new Promise<T>((resolve, reject) => {
      job = {
        id: this.nextId++,
        task,
        priority,
        resolve: resolve as (v: SimTaskOutput) => void,
        reject,
      };
    });
    this.queue.push(job as unknown as Job, promise);
    this.pump();
    return promise;
  }

  runTimeTrial(req: TimeTrialRequest, opts: SimRunOptions = {}): Promise<TimeTrialOutput> {
    const { priority = 'interactive', ...rest } = opts;
    return this.run({ op: 'timeTrial', req, ...rest }, priority);
  }

  runRace(req: RaceRequest, opts: SimRunOptions = {}): Promise<RaceOutput> {
    const { priority = 'interactive', ...rest } = opts;
    return this.run({ op: 'race', req, ...rest }, priority);
  }

  raceStatus(
    req: RaceRequest & { stop_at_s: number },
    opts: Pick<SimRunOptions, 'priority'> = {},
  ): Promise<RaceStatusOutput> {
    return this.run({ op: 'raceStatus', req }, opts.priority ?? 'interactive');
  }

  promote(task: Promise<unknown>): void {
    this.queue.promote(task);
    this.pump();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const job of this.queue.drain()) {
      this.inFlight--;
      job.reject(new ToolFailure('internal', 'The simulator pool is closed.'));
    }
    const slots = this.slots.splice(0);
    await Promise.all(slots.map((s) => s.worker.terminate()));
  }
}
