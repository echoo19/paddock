/**
 * The driver lab (SPEC "The driver lab", docs/briefs/phase11-server.md): one agent, alone, guides the
 * training of a driver network within a budget of training laps, tries its networks in practice, and
 * submits one, which the server scores on a scoring set it holds back.
 *
 * - **Isolation.** A lab lives in its own tables (labs, lab_calls, lab_transcripts, lab_cache) and folder
 *   (`<data>/labs`). Its code is stored hashed and has the shape of a seat code, so every redaction of seat
 *   codes (call logs, transcripts) removes it too. Nothing of a lab reaches a team's tools, and the lab's
 *   tools read nothing of a team or of another lab.
 * - **No peeking.** The scoring set (lab-score.ts) is drawn from the installation's secret and is touched
 *   only after a submission, in the background, and by the bundle; no tool result, error, progress line or
 *   live event carries any of it, nor any score, nor any other lab.
 * - **Jobs.** `train` checks the configuration (the schema and the parameter cap) before anything is
 *   charged, refuses while a job runs, charges iterations x runs x laps, and starts gt3-train as a child
 *   process in a job folder. Its progress.jsonl is read as it is written, and only its documented lines,
 *   field by field, reach the record and the agent. A job that fails, or that the deadline stops, is
 *   refunded.
 * - **The clock.** `clock` is the wall clock in ms; tests replace it. The deadline is checked on every call
 *   and by a timer.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import {
  LAB_ALWAYS_IN,
  LAB_DEFAULTS,
  LAB_FIELD_ROLES,
  LAB_INPUT_GROUPS,
  LAB_TOOL_NAMES,
  checkLabConfig,
  isLabToolName,
  labGapPct,
  labPrompt,
  labRunOfRace,
  labRunOfTimeTrial,
  type Design,
  type Entry,
  type LabCall,
  type LabCallContext,
  type LabJob,
  type LabPractice,
  type LabProgress,
  type LabRun,
  type LabSession,
  type LabState,
  type LabToolName,
  type RaceCar,
  type Replay,
} from '@gt3/shared';
import { repoRoot } from './config.js';
import { ToolFailure, toToolError, withCallId } from './errors.js';
import type { Gt3 } from './gt3.js';
import type { LoadedTrack } from './tracks.js';
import {
  boundedForLog,
  canonicalJson,
  ensureDir,
  errorMessage,
  hashU32,
  isLogSummary,
  isRecord,
  readJsonGz,
  redactSeatCodes,
  sha256Hex,
  STORED_RESULT_MAX,
} from './util.js';

/** How the server starts the trainer: `command ...args --config <file> --out <dir> --repo <root> --threads N`. */
export interface TrainerCommand {
  command: string;
  args: string[];
  /** Extra environment for the child (tests and stand-ins). */
  env?: Record<string, string>;
}

export interface LabOptions {
  /** The trainer. Default: GT3_TRAIN if set, else the release build of gt3-train in the repository. */
  trainer?: TrainerCommand;
  /** Trainer threads. Default: half the cores, at most 8. */
  threads?: number;
  /** How often a running job's progress file is read, in ms. Default 500. */
  pollMs?: number;
  /**
   * The size of the scoring set: SPEC's ten designs and three generated tracks unless a test asks for a
   * smaller one to run faster. Never set by the CLI.
   */
  scoringSize?: { designs: number; tracks: number };
}

/** The trainer's binary as `cargo build --release -p sim-core --bin gt3-train` writes it. */
export function defaultTrainerPath(): string {
  return join(
    repoRoot(),
    'target',
    'release',
    process.platform === 'win32' ? 'gt3-train.exe' : 'gt3-train',
  );
}

/**
 * The trainer command for a path: a native binary runs as it is; a `.mjs`/`.js` script under node; a
 * `.ts` script under tsx (a development checkout only), so a stand-in can take the binary's place.
 */
export function trainerCommand(path: string): TrainerCommand {
  if (/\.(mjs|cjs|js)$/i.test(path)) return { command: process.execPath, args: [path] };
  if (/\.ts$/i.test(path)) {
    const tsx = createRequire(import.meta.url).resolve('tsx/cli');
    return { command: process.execPath, args: [tsx, '--conditions=@gt3/source', path] };
  }
  return { command: path, args: [] };
}

export function defaultTrainer(): TrainerCommand {
  const env = process.env.GT3_TRAIN;
  return trainerCommand(env && env.length > 0 ? env : defaultTrainerPath());
}

/** Half the cores, at least 1 and at most 8. */
export function defaultTrainerThreads(): number {
  return Math.max(1, Math.min(LAB_DEFAULTS.threads_max, Math.floor(availableParallelism() / 2)));
}

/** A lab code: the shape of a seat code (team.ts newCode), so redaction treats it as one. */
function newLabCode(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(26);
  let out = '';
  for (const b of bytes) out += alphabet[b % 32];
  return `${out.slice(0, 6)}-${out.slice(6, 12)}-${out.slice(12, 18)}-${out.slice(18, 26)}`;
}

const codeHash = (code: string): string => sha256Hex(`paddock-lab:${code}`);

/** What a lab keeps between calls (labs.state_json): the record but its calls and transcripts. */
export type LabStore = Omit<LabSession, 'calls' | 'transcripts' | 'format' | 'lab_id'>;

export interface CreateLabArgs {
  model: string;
  harness: string;
  seed: number;
  /** Minutes from the join to the deadline. */
  deadline_minutes?: number;
  budget_laps?: number;
}

export interface CreateLabResult {
  lab_id: string;
  file: { name: 'lab.txt'; text: string };
}

/** One line of progress.jsonl, as the trainer writes it (docs/briefs/phase11-trainer.md, item 4). */
type ProgressLine =
  | { kind: 'iteration'; progress: LabProgress }
  | {
      kind: 'done';
      parameters: number;
      laps_used: number;
      weights_sha256: string;
      seconds: number;
    }
  | { kind: 'error'; message: string };

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A short text from the trainer as the record keeps it: one line, printable, at most 500 characters. */
function cleanText(v: unknown): string {
  const s = typeof v === 'string' ? v : '';
  // eslint-disable-next-line no-control-regex
  const one = s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ');
  return one.length > 500 ? `${one.slice(0, 499)}…` : one;
}

/**
 * One progress line, field by field: an iteration, the done line, or an error. Anything else (a line of
 * another shape, or a field out of range) is dropped, so nothing the trainer prints beyond its format
 * reaches the record or the agent.
 */
export function parseProgressLine(text: string): ProgressLine | undefined {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(v)) return undefined;
  if (v.kind === 'iteration') {
    const r = v.rollouts;
    if (
      !isInt(v.iteration) ||
      v.iteration < 1 ||
      !isInt(v.of) ||
      v.of < 1 ||
      !isInt(v.laps_used) ||
      !isInt(v.samples) ||
      !isNum(v.loss) ||
      v.loss < 0 ||
      !isRecord(r) ||
      !isInt(r.runs) ||
      !isInt(r.finished) ||
      !isInt(r.excursions) ||
      !(r.time_vs_teacher_pct === null || isNum(r.time_vs_teacher_pct))
    )
      return undefined;
    return {
      kind: 'iteration',
      progress: {
        iteration: v.iteration,
        of: v.of,
        laps_used: v.laps_used,
        samples: v.samples,
        loss: v.loss,
        rollouts: {
          runs: r.runs,
          finished: r.finished,
          excursions: r.excursions,
          time_vs_teacher_pct: r.time_vs_teacher_pct,
        },
      },
    };
  }
  if (v.kind === 'done') {
    if (
      !isInt(v.parameters) ||
      v.parameters < 1 ||
      !isInt(v.laps_used) ||
      typeof v.weights_sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(v.weights_sha256) ||
      !isNum(v.seconds) ||
      v.seconds < 0
    )
      return undefined;
    return {
      kind: 'done',
      parameters: v.parameters,
      laps_used: v.laps_used,
      weights_sha256: v.weights_sha256,
      seconds: v.seconds,
    };
  }
  if (v.kind === 'error') return { kind: 'error', message: cleanText(v.message) };
  return undefined;
}

/**
 * Stops a trainer and every process it started (a script trainer runs under a launcher): on Windows with
 * taskkill /T, elsewhere by its process group.
 */
function killTree(child: ChildProcess): void {
  const pid = child.pid;
  try {
    if (pid === undefined) return;
    if (process.platform === 'win32') {
      const k = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      k.on('error', () => child.kill());
    } else process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      child.kill();
    } catch {
      // already gone
    }
  }
}

/** A job still running in this process. */
interface RunningJob {
  child: ChildProcess;
  timer: NodeJS.Timeout;
  stdout: string;
  /** Set when the lab closes the job: it is stopped, not failed. */
  stopReason?: string;
  exited: Promise<void>;
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export class LabEngine {
  /** The wall clock in ms. Tests replace it. */
  clock: () => number = () => Date.now();
  trainer: TrainerCommand;
  threads: number;
  pollMs: number;
  readonly scoringSize: { designs: number; tracks: number };
  /** Called (outside the lab's queue) when a lab is submitted: scoring starts. Set by Gt3. */
  onSubmitted: ((id: string) => void) | undefined;
  private readonly running = new Map<string, RunningJob>();
  /** Jobs waiting for the trainer, in the order they were accepted (one job trains at a time per server). */
  private readonly queue: { id: string; jobId: string }[] = [];
  /**
   * The job taken off the queue and not yet started: it starts inside its own lab's queue of calls,
   * which may be busy (a practice), and until then it holds the trainer as a running job does.
   */
  private starting: { id: string; jobId: string } | null = null;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private stopped = false;

  constructor(
    private readonly p: Gt3,
    opts: LabOptions = {},
  ) {
    this.trainer = opts.trainer ?? defaultTrainer();
    this.threads = Math.max(
      1,
      Math.min(LAB_DEFAULTS.threads_max, Math.floor(opts.threads ?? defaultTrainerThreads())),
    );
    this.pollMs = opts.pollMs ?? 500;
    this.scoringSize = opts.scoringSize ?? { designs: 10, tracks: 3 };
  }

  key(id: string): string {
    return `lab:${id}`;
  }

  /** `<data>/labs/<id>`. */
  dir(id: string): string {
    return join(this.p.dataDir, 'labs', id);
  }

  jobDir(id: string, jobId: string): string {
    return join(this.dir(id), 'jobs', jobId);
  }

  /** The weights a finished job wrote. */
  weights(id: string, jobId: string): string {
    return readFileSync(join(this.jobDir(id, jobId), 'weights.txt'), 'utf8');
  }

  // -------------------------------------------------------------------------
  // Creation and lookup

  create(raw: CreateLabArgs): CreateLabResult {
    const label = (v: unknown, what: string): string => {
      if (typeof v !== 'string' || v.trim().length === 0 || v.length > 200)
        throw new ToolFailure(
          'invalid_arguments',
          `${what} must be a label of 1 to 200 characters.`,
        );
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f\u007f]/.test(v))
        throw new ToolFailure('invalid_arguments', `${what} must be one line of printable text.`);
      return v.trim();
    };
    const model = label(raw.model, 'model');
    const harness = label(raw.harness, 'harness');
    if (!Number.isInteger(raw.seed) || raw.seed < 0 || raw.seed > 4294967295)
      throw new ToolFailure('invalid_arguments', 'seed must be an integer from 0 to 4294967295.');
    const minutes = raw.deadline_minutes ?? LAB_DEFAULTS.deadline_s / 60;
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 7 * 24 * 60)
      throw new ToolFailure('invalid_arguments', 'deadline must be 1 to 10080 minutes.');
    const budget = raw.budget_laps ?? LAB_DEFAULTS.budget_laps;
    if (!Number.isInteger(budget) || budget < 0 || budget > 1_000_000)
      throw new ToolFailure(
        'invalid_arguments',
        'budget must be a whole number of laps, 0 to 1000000.',
      );
    const id = `lab_${randomBytes(6).toString('hex')}`;
    const code = newLabCode();
    const deadlineS = Math.round(minutes * 60);
    const store: LabStore = {
      model,
      harness,
      seed: raw.seed,
      sim_version: this.p.simVersion,
      ruleset: this.p.ruleset.id,
      ruleset_hash: this.p.rulesetHash,
      created_at: new Date(this.clock()).toISOString(),
      joined_at: null,
      closed_at: null,
      closed_by: null,
      state: 'waiting',
      deadline_s: deadlineS,
      deadline_at: null,
      budget: { laps: budget, used: 0, left: budget },
      practice_budget: LAB_DEFAULTS.practice,
      jobs: [],
      practices: [],
      submission: null,
      scoring: 'waiting',
      score: null,
    };
    this.p.db
      .prepare('INSERT INTO labs (id, code_hash, created_at, state_json) VALUES (?, ?, ?, ?)')
      .run(id, codeHash(code), store.created_at, JSON.stringify(store));
    return {
      lab_id: id,
      file: {
        name: 'lab.txt',
        text: labPrompt(code, {
          budget_laps: budget,
          practice: LAB_DEFAULTS.practice,
          deadline_s: deadlineS,
        }),
      },
    };
  }

  /** Removes a lab that was just created (gt3 lab create could not write its prompt file). */
  discard(id: string): void {
    this.load(id);
    this.stopJob(id, 'The lab was removed.');
    this.clearTimer(id);
    this.p.db.prepare('DELETE FROM labs WHERE id = ?').run(id);
    this.p.db.prepare('DELETE FROM lab_calls WHERE lab_id = ?').run(id);
    this.p.db.prepare('DELETE FROM lab_transcripts WHERE lab_id = ?').run(id);
    rmSync(this.dir(id), { recursive: true, force: true });
  }

  /** The lab a code belongs to, or undefined. */
  labOf(code: string): string | undefined {
    if (code.length === 0 || code.length > 200) return undefined;
    const row = this.p.db.prepare('SELECT id FROM labs WHERE code_hash = ?').get(codeHash(code)) as
      { id: string } | undefined;
    return row?.id;
  }

  ids(): string[] {
    return (
      this.p.db.prepare('SELECT id FROM labs ORDER BY created_at, id').all() as { id: string }[]
    ).map((r) => r.id);
  }

  has(id: string): boolean {
    return !!this.p.db.prepare('SELECT 1 AS x FROM labs WHERE id = ?').get(id);
  }

  load(id: string): LabStore {
    const row = this.p.db.prepare('SELECT state_json FROM labs WHERE id = ?').get(id) as
      { state_json: string } | undefined;
    if (!row) throw new ToolFailure('not_found', `No lab ${id}.`);
    return JSON.parse(row.state_json) as LabStore;
  }

  save(id: string, store: LabStore): void {
    this.p.db.prepare('UPDATE labs SET state_json = ? WHERE id = ?').run(JSON.stringify(store), id);
  }

  // -------------------------------------------------------------------------
  // Resume and stop

  /** After a restart: jobs left running are failed and refunded; deadlines that passed close labs. */
  resume(): void {
    for (const id of this.ids()) {
      const s = this.load(id);
      let changed = false;
      for (const job of s.jobs) {
        if (job.state !== 'running' && job.state !== 'queued') continue;
        this.endJob(s, job, 'failed', 'The server stopped before the job finished.');
        changed = true;
      }
      if (changed) this.save(id, s);
      if (s.state === 'open') this.armDeadline(id, s);
      // A submission whose scoring did not finish is scored again.
      if (s.scoring === 'pending') this.onSubmitted?.(id);
    }
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const [id] of this.running)
      this.stopJob(id, 'The server stopped before the job finished.');
  }

  private clearTimer(id: string): void {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
  }

  private deadlineMs(s: LabStore): number | null {
    return s.deadline_at === null ? null : Date.parse(s.deadline_at);
  }

  private armDeadline(id: string, s: LabStore): void {
    this.clearTimer(id);
    const at = this.deadlineMs(s);
    if (at === null || this.stopped) return;
    const t = setTimeout(
      () => {
        this.timers.delete(id);
        void this.p.serial(this.key(id), () => Promise.resolve(this.applyDeadline(id)));
      },
      Math.max(0, Math.min(at - this.clock(), 2 ** 31 - 1)),
    );
    t.unref?.();
    this.timers.set(id, t);
  }

  /** Closes the lab if its deadline has passed: a running job is stopped and refunded. */
  applyDeadline(id: string): void {
    const s = this.load(id);
    const at = this.deadlineMs(s);
    if (s.state !== 'open' || at === null || this.clock() < at) return;
    this.close(id, s, 'deadline');
  }

  /** Closes a lab: by its submission, its deadline, or the operator. */
  private close(id: string, s: LabStore, by: 'submission' | 'deadline' | 'operator'): void {
    const job = s.jobs.find((j) => j.state === 'running' || j.state === 'queued');
    if (job) {
      const wasRunning = job.state === 'running';
      if (wasRunning) this.stopJob(id, undefined);
      else {
        const k = this.queue.findIndex((q) => q.id === id && q.jobId === job.job_id);
        if (k >= 0) this.queue.splice(k, 1);
      }
      this.endJob(
        s,
        job,
        'stopped',
        `${by === 'deadline' ? 'The deadline passed' : 'The lab was closed'} while the job ${wasRunning ? 'ran' : 'waited for the trainer'}.`,
      );
      if (wasRunning) setImmediate(() => this.startNext());
    }
    s.state = 'closed';
    s.closed_by = by;
    s.closed_at = new Date(this.clock()).toISOString();
    if (by !== 'submission') s.scoring = 'not_submitted';
    this.save(id, s);
    this.clearTimer(id);
  }

  /** `gt3 lab close`: the operator closes a lab now. */
  async closeByOperator(id: string): Promise<LabStore> {
    return this.p.serial(this.key(id), () => {
      const s = this.load(id);
      if (s.state !== 'closed') this.close(id, s, 'operator');
      return Promise.resolve(this.load(id));
    });
  }

  // -------------------------------------------------------------------------
  // Calls

  /** Whether a call is the lab agent's: it sends a lab code, or names a tool only the lab has. */
  isLabCall(name: string, args: Record<string, unknown>): boolean {
    if (typeof args.lab_code === 'string') return true;
    return (
      (name === 'join_lab' || name === 'train' || name === 'job_status' || name === 'submit') &&
      args.seat_code === undefined &&
      args.driver_code === undefined &&
      args.session_id === undefined
    );
  }

  private context(id: string): LabCallContext {
    const s = this.load(id);
    return {
      state: s.state,
      job: s.jobs.find((j) => j.state === 'running' || j.state === 'queued')?.job_id ?? null,
    };
  }

  private callId(id: string, seq: number): string {
    const mac = createHmac('sha256', this.p.teams.installationSecret())
      .update(`paddock-lab-call:${id}:${seq}`)
      .digest('hex');
    return `c_${mac.slice(0, 24)}`;
  }

  private nextSeq(id: string): number {
    return (
      this.p.db
        .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM lab_calls WHERE lab_id = ?')
        .get(id) as { n: number }
    ).n;
  }

  async call(name: string, rawArgs: unknown): Promise<unknown> {
    const args = isRecord(rawArgs) ? rawArgs : {};
    const code = args.lab_code;
    const id = typeof code === 'string' ? this.labOf(code) : undefined;
    if (!id)
      throw new ToolFailure(
        'unknown_session',
        `${name} needs lab_code: the lab code from your prompt file. No lab matches the one sent.`,
      );
    const at = new Date(this.clock()).toISOString();
    const logged = boundedForLog(redactSeatCodes({ ...args, lab_code: '(redacted)' }));
    return this.p.serial(this.key(id), () =>
      this.logged(id, at, name.length > 200 ? `${name.slice(0, 199)}…` : name, logged, () => {
        if (!isLabToolName(name))
          throw new ToolFailure(
            'unknown_tool',
            `There is no tool "${name.slice(0, 200)}" in the lab. The lab's tools are ${LAB_TOOL_NAMES.join(', ')}.`,
          );
        return this.dispatch(id, name, args);
      }),
    );
  }

  private async logged(
    id: string,
    at: string,
    tool: string,
    args: unknown,
    fn: () => unknown,
  ): Promise<unknown> {
    const received = this.context(id);
    const write = (row: Pick<LabCall, 'ok'> & Partial<LabCall>): string => {
      const seq = this.nextSeq(id);
      const callId = this.callId(id, seq);
      const data: LabCall = {
        seq,
        at,
        call_id: callId,
        received,
        returned: this.context(id),
        tool,
        args: args as Record<string, unknown>,
        ...row,
        ...(row.result !== undefined && isRecord(row.result) && !isLogSummary(row.result)
          ? { result: { ...row.result, call_id: callId } }
          : {}),
      };
      this.p.db
        .prepare('INSERT INTO lab_calls (lab_id, seq, data_json) VALUES (?, ?, ?)')
        .run(id, seq, JSON.stringify(redactSeatCodes(data)));
      return callId;
    };
    try {
      const result = await fn();
      if (this.p.isClosed) return result;
      const stored = boundedForLog(redactSeatCodes(result), STORED_RESULT_MAX);
      const callId = write({
        ok: true,
        result: stored,
        ...(isLogSummary(args) ? { args_truncated: true } : {}),
        ...(isLogSummary(stored) ? { result_truncated: true } : {}),
      });
      return isRecord(result) ? { ...result, call_id: callId } : result;
    } catch (err) {
      if (this.p.isClosed) throw err;
      const error = toToolError(err);
      const callId = write({
        ok: false,
        error: { code: error.code, message: error.message },
        ...(isLogSummary(args) ? { args_truncated: true } : {}),
      });
      throw withCallId(err, callId);
    }
  }

  private async dispatch(
    id: string,
    name: LabToolName,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const only = (keys: string[]): void => {
      const extra = Object.keys(args).filter((k) => k !== 'lab_code' && !keys.includes(k));
      if (extra.length)
        throw new ToolFailure(
          'invalid_arguments',
          `${name} does not take ${extra.map((k) => k.slice(0, 64)).join(', ')}.`,
        );
    };
    this.applyDeadline(id);
    switch (name) {
      case 'join_lab':
        only([]);
        return this.join(id);
      case 'train':
        only(['config', 'note']);
        return this.train(id, args.config, args.note);
      case 'job_status':
        only(['job_id']);
        return this.jobStatus(id, args.job_id);
      case 'practice':
        only(['job_id', 'track_id', 'design', 'kind']);
        return this.practice(id, args.job_id, args.track_id, args.design, args.kind);
      case 'submit':
        only(['job_id', 'note']);
        return this.submit(id, args.job_id, args.note);
    }
  }

  /**
   * train, practice and submit need an open lab: joined, not submitted, before the deadline. join_lab and
   * job_status do not call this: job_status needs only the join, and keeps answering once the lab has
   * closed (it reads the agent's own jobs and changes nothing).
   */
  private requireOpen(s: LabStore): void {
    if (s.state === 'waiting')
      throw new ToolFailure('conflict', 'Join the lab first: call join_lab with your lab code.');
    if (s.state === 'closed')
      throw new ToolFailure(
        'session_closed',
        s.closed_by === 'submission'
          ? 'You have submitted: the lab is closed.'
          : s.closed_by === 'deadline'
            ? 'Your deadline has passed: the lab is closed.'
            : 'The lab has been closed.',
      );
  }

  // The reference design and the baseline entries: what a lab may train with and practise in.
  private baselines(): Entry[] {
    return [...this.p.trustedBaselines().values()].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
  }

  /** The cars a lab's races are run behind, pole first (LAB_FIELD_ROLES). */
  field(): { car_id: string; name: string; baseline: string; design: Design }[] {
    const by = this.p.trustedBaselines();
    const out: { car_id: string; name: string; baseline: string; design: Design }[] = [];
    for (const role of LAB_FIELD_ROLES) {
      const e = by.get(role);
      if (e) out.push({ car_id: e.id, name: e.name, baseline: role, design: e.design });
    }
    if (out.length === 0)
      throw new ToolFailure(
        'internal',
        'The lab races behind the baseline entries, and this garage has none: start Project: GT3 with ' +
          '--baselines-dir naming the folder of baseline entry files.',
      );
    return out;
  }

  private publicTracks(): LoadedTrack[] {
    return [...this.p.tracks.publicTracks()].sort((a, b) =>
      a.track.id < b.track.id ? -1 : a.track.id > b.track.id ? 1 : 0,
    );
  }

  private budgetView(s: LabStore): { laps: number; used: number; left: number } {
    return { ...s.budget };
  }

  private join(id: string): unknown {
    const s = this.load(id);
    if (s.state === 'waiting') {
      const now = this.clock();
      s.state = 'open';
      s.joined_at = new Date(now).toISOString();
      s.deadline_at = new Date(now + s.deadline_s * 1000).toISOString();
      this.save(id, s);
      this.armDeadline(id, s);
    }
    const deadline = this.deadlineMs(s);
    const reference = this.p.trustedBaselines().get('reference');
    return {
      lab_state: s.state,
      task:
        'Train the best driver network you can within the budget, try it in practice, and submit one. It ' +
        'is judged with balanced held, on legal designs and tracks it has not trained on, solo and in ' +
        'five-lap races from the back of the grid behind the baseline entries: first by races finished, ' +
        'then by the median race gap to the standard driver.',
      input_groups: [
        ...LAB_ALWAYS_IN.map((g) => ({
          group: g.group,
          units: g.units,
          what: g.what,
          always: true,
        })),
        ...LAB_INPUT_GROUPS.map((g) => ({
          group: g.group,
          units: g.units,
          what: g.what,
          always: false,
        })),
      ],
      limits: {
        hidden: 'One or two hidden layers, each 4 to 64 units.',
        parameters_max: LAB_DEFAULTS.parameters_max,
        iterations: { min: 1, max: 20 },
        runs: { min: 4, max: 64 },
        laps: { min: 1, max: 3 },
        random_designs: { min: 0, max: 32 },
        generated_tracks: { min: 0, max: 6 },
        race_share: { min: 0, max: 1 },
        race_cars: { min: 1, max: 4 },
        manners:
          'A weight 0 to 1 for each of push, balanced, save_tires, defend; at least one above 0.',
        fit: {
          epochs: { min: 1, max: 8 },
          final_epochs: { min: 1, max: 12 },
          lr: { min: 0.00001, max: 0.01 },
          batch: { min: 32, max: 1024 },
        },
        seed: { min: 0, max: 4294967295 },
        config_schema: 'The train tool’s input schema is the configuration’s full JSON Schema.',
      },
      budget: {
        ...this.budgetView(s),
        cost: 'iterations x runs x laps, charged when a job starts',
      },
      public_tracks: this.publicTracks().map((t) => t.summary),
      reference_design: reference ? { entry_id: reference.id, design: reference.design } : null,
      baseline_entries: this.baselines().map((e) => ({
        entry_id: e.id,
        name: e.name,
        baseline: e.baseline ?? null,
        design: e.design,
      })),
      race_field: this.field().map((f, i) => ({ grid: i + 1, entry_id: f.car_id, name: f.name })),
      practice: {
        budget: s.practice_budget,
        used: s.practices.length,
        solo: `${LAB_DEFAULTS.solo_laps} laps, balanced`,
        race: `${LAB_DEFAULTS.race_laps} laps from the back of the grid behind the race field`,
      },
      jobs: s.jobs.length,
      submitted: s.submission !== null,
      deadline_at: s.deadline_at,
      deadline_in_s:
        deadline === null ? null : Math.max(0, Math.round((deadline - this.clock()) / 1000)),
    };
  }

  // -------------------------------------------------------------------------
  // Jobs

  /**
   * A job's or the submission's note as stored: with seat-shaped codes (the lab code among them)
   * redacted as the call log redacts them, so neither the record nor a bundle holds one.
   */
  private note(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string' || raw.length > LAB_DEFAULTS.note_max)
      throw new ToolFailure(
        'invalid_arguments',
        `note must be text of at most ${LAB_DEFAULTS.note_max} characters.`,
      );
    return redactSeatCodes(raw);
  }

  private train(id: string, rawConfig: unknown, rawNote: unknown): unknown {
    const s = this.load(id);
    this.requireOpen(s);
    const note = this.note(rawNote);
    const check = checkLabConfig(
      rawConfig,
      this.publicTracks().map((t) => t.track.id),
    );
    if (!check.ok)
      throw new ToolFailure(
        'invalid_arguments',
        `${check.message} The configuration was refused and nothing was charged.`,
        { setting: check.setting },
      );
    const running = s.jobs.find((j) => j.state === 'running' || j.state === 'queued');
    if (running)
      throw new ToolFailure(
        'conflict',
        `Job ${running.job_id} is still ${running.state}: one job runs at a time. Nothing was charged.`,
      );
    if (check.cost > s.budget.left)
      throw new ToolFailure(
        'budget_exhausted',
        `This job costs ${check.cost} training laps (${check.config.iterations} x ${check.config.runs} x ${check.config.laps}) and ${s.budget.left} are left. Nothing was charged.`,
      );
    const jobId = `job_${randomBytes(4).toString('hex')}`;
    const dir = this.jobDir(id, jobId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'config.json'), `${JSON.stringify(check.config, null, 2)}\n`);
    const job: LabJob = {
      job_id: jobId,
      n: s.jobs.length + 1,
      config: check.config,
      note,
      // The server trains one job at a time, whatever its lab: a job waits while another trains.
      state: this.trainerBusy() ? 'queued' : 'running',
      started_at: new Date(this.clock()).toISOString(),
      ended_at: null,
      laps_charged: check.cost,
      refunded: false,
      progress: [],
      result: null,
      error: null,
    };
    s.jobs.push(job);
    s.budget.used += check.cost;
    s.budget.left -= check.cost;
    this.save(id, s);
    if (job.state === 'running') this.start(id, jobId);
    else this.queue.push({ id, jobId });
    return {
      job_id: jobId,
      state: job.state,
      laps_charged: check.cost,
      parameters: check.parameters,
      budget: this.budgetView(s),
    };
  }

  /** Whether a job of any lab is training, or waiting to. */
  private trainerBusy(): boolean {
    return this.running.size > 0 || this.starting !== null || this.queue.length > 0;
  }

  /**
   * Starts the next queued job, of whichever lab, once the trainer is free. The trainer is taken the
   * moment the job leaves the queue (`starting`), not when it finally starts in its lab's queue of
   * calls, so no other job starts in between.
   */
  private startNext(): void {
    if (this.stopped || this.running.size > 0 || this.starting !== null) return;
    const next = this.queue.shift();
    if (!next) return;
    this.starting = next;
    void this.p.serial(this.key(next.id), () => {
      if (this.starting === next) this.starting = null;
      // A server that stopped meanwhile starts nothing: the job stays queued and resume() fails it.
      if (this.stopped) return Promise.resolve();
      const s = this.load(next.id);
      const job = s.jobs.find((j) => j.job_id === next.jobId);
      if (!job || job.state !== 'queued') {
        this.startNext();
        return Promise.resolve();
      }
      job.state = 'running';
      job.started_at = new Date(this.clock()).toISOString();
      this.save(next.id, s);
      this.start(next.id, next.jobId);
      return Promise.resolve();
    });
  }

  /** Starts gt3-train for a job that was just charged. */
  private start(id: string, jobId: string): void {
    const dir = this.jobDir(id, jobId);
    const t = this.trainer;
    let child: ChildProcess;
    try {
      child = spawn(
        t.command,
        [
          ...t.args,
          '--config',
          join(dir, 'config.json'),
          '--out',
          dir,
          '--repo',
          repoRoot(),
          '--threads',
          String(this.threads),
        ],
        {
          cwd: dir,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          // Its own process group, so that stopping a job stops whatever the trainer started too.
          detached: process.platform !== 'win32',
          env: { ...process.env, ...(t.env ?? {}) },
        },
      );
    } catch (err) {
      this.p.log(`lab ${id}: could not start the trainer: ${errorMessage(err)}`);
      this.finish(id, jobId, { code: null, spawnError: errorMessage(err) });
      this.startNext();
      return;
    }
    let resolveExit: () => void = () => undefined;
    const exited = new Promise<void>((r) => (resolveExit = r));
    const run: RunningJob = {
      child,
      stdout: '',
      exited,
      timer: setInterval(() => {
        void this.p.serial(this.key(id), () => Promise.resolve(this.readProgress(id, jobId)));
      }, this.pollMs),
    };
    run.timer.unref?.();
    this.running.set(id, run);
    child.stdout?.on('data', (b: Buffer) => {
      if (run.stdout.length < 65536) run.stdout += b.toString('utf8');
    });
    // The trainer's other output never reaches the agent or the record.
    child.stderr?.on('data', () => undefined);
    let spawnError: string | undefined;
    let settled = false;
    const settle = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearInterval(run.timer);
      void this.p
        .serial(this.key(id), () => {
          if (this.running.get(id) === run) this.running.delete(id);
          if (run.stopReason === undefined)
            this.finish(id, jobId, {
              code,
              stdout: run.stdout,
              ...(spawnError ? { spawnError } : {}),
            });
          this.startNext();
          return Promise.resolve();
        })
        .finally(resolveExit);
    };
    child.on('error', (err) => {
      spawnError = errorMessage(err);
      // A trainer that never started has no close to wait for.
      if (child.pid === undefined) settle(null);
    });
    child.on('close', (code) => settle(code));
    void this.p.trackBackground(exited);
  }

  /** Kills a lab's running job, if any; its record is updated by the caller. */
  private stopJob(id: string, reason: string | undefined): void {
    const run = this.running.get(id);
    if (!run) return;
    run.stopReason = reason ?? 'stopped';
    clearInterval(run.timer);
    this.running.delete(id);
    killTree(run.child);
  }

  /** The lines of a job's progress file, as far as it has been written. */
  private progressLines(id: string, jobId: string): ProgressLine[] {
    const path = join(this.jobDir(id, jobId), 'progress.jsonl');
    if (!existsSync(path)) return [];
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      return [];
    }
    // Only complete lines: the last one may still be being written.
    const complete = text.endsWith('\n') ? text : text.slice(0, text.lastIndexOf('\n') + 1);
    return complete
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .flatMap((l) => {
        const p = parseProgressLine(l.trim());
        return p ? [p] : [];
      });
  }

  private readProgress(id: string, jobId: string): void {
    const s = this.load(id);
    const job = s.jobs.find((j) => j.job_id === jobId);
    if (!job || job.state !== 'running') return;
    const progress = this.progressLines(id, jobId).flatMap((l) =>
      l.kind === 'iteration' ? [l.progress] : [],
    );
    if (progress.length !== job.progress.length) {
      job.progress = progress;
      this.save(id, s);
      const last = progress[progress.length - 1];
      this.p.events.emit({
        type: 'lab_job',
        lab_id: id,
        job_id: jobId,
        state: 'running',
        iteration: last?.iteration ?? 0,
        of: last?.of ?? job.config.iterations,
      });
    }
  }

  private endJob(s: LabStore, job: LabJob, state: 'failed' | 'stopped', error: string): void {
    job.state = state;
    job.error = error;
    job.ended_at = new Date(this.clock()).toISOString();
    if (!job.refunded) {
      job.refunded = true;
      s.budget.used -= job.laps_charged;
      s.budget.left += job.laps_charged;
    }
  }

  /** What a job's end makes of it: done with its network, or failed and refunded. */
  private finish(
    id: string,
    jobId: string,
    how: { code: number | null; stdout?: string; spawnError?: string },
  ): void {
    const s = this.load(id);
    const job = s.jobs.find((j) => j.job_id === jobId);
    if (!job || job.state !== 'running') return;
    const lines = this.progressLines(id, jobId);
    job.progress = lines.flatMap((l) => (l.kind === 'iteration' ? [l.progress] : []));
    const done = lines.find((l): l is Extract<ProgressLine, { kind: 'done' }> => l.kind === 'done');
    const error = lines.find(
      (l): l is Extract<ProgressLine, { kind: 'error' }> => l.kind === 'error',
    );
    const weightsPath = join(this.jobDir(id, jobId), 'weights.txt');
    let fail: string | undefined;
    if (how.spawnError !== undefined) {
      this.p.log(`lab ${id} job ${jobId}: the trainer could not start: ${how.spawnError}`);
      fail = 'The trainer could not be started on this server; the operator has been told.';
    } else if (how.code === 2) {
      const refused = (how.stdout ?? '')
        .split('\n')
        .map((l) => {
          try {
            return JSON.parse(l) as unknown;
          } catch {
            return undefined;
          }
        })
        .find((v) => isRecord(v) && v.kind === 'refused') as Record<string, unknown> | undefined;
      fail = `The trainer refused the configuration${
        refused && typeof refused.setting === 'string'
          ? ` (setting ${cleanText(refused.setting).slice(0, 120)}): ${cleanText(refused.message)}`
          : '.'
      }`;
    } else if (how.code !== 0) {
      fail = error
        ? `The trainer reported an error: ${error.message}`
        : `The trainer stopped with exit status ${how.code === null ? 'unknown' : how.code}.`;
    } else if (!done || !existsSync(weightsPath)) {
      fail = 'The trainer finished without writing its weights.';
    } else {
      const sha = sha256Hex(readFileSync(weightsPath, 'utf8'));
      if (sha !== done.weights_sha256)
        fail = 'The weights file does not match the trainer’s report.';
      else if (done.parameters > LAB_DEFAULTS.parameters_max)
        fail = `The network has ${done.parameters} parameters, over the cap of ${LAB_DEFAULTS.parameters_max}.`;
    }
    if (fail !== undefined) {
      this.endJob(s, job, 'failed', fail);
    } else if (done) {
      job.state = 'done';
      job.ended_at = new Date(this.clock()).toISOString();
      job.result = {
        laps_used: done.laps_used,
        seconds: round3(done.seconds),
        network: {
          hidden: [...job.config.hidden],
          inputs: LAB_INPUT_GROUPS.map((g) => g.group).filter((g) => job.config.inputs.includes(g)),
          parameters: done.parameters,
          weights_sha256: done.weights_sha256,
        },
      };
    }
    this.save(id, s);
    this.p.events.emit({
      type: 'lab_job',
      lab_id: id,
      job_id: jobId,
      state: job.state,
      iteration: job.progress[job.progress.length - 1]?.iteration ?? 0,
      of: job.config.iterations,
    });
  }

  /** A job as job_status shows it. */
  private jobView(j: LabJob): unknown {
    return {
      job_id: j.job_id,
      n: j.n,
      state: j.state,
      note: j.note,
      config: j.config,
      laps_charged: j.laps_charged,
      refunded: j.refunded,
      started_at: j.started_at,
      ended_at: j.ended_at,
      iterations_done: j.progress.length,
      of: j.config.iterations,
      progress: j.progress,
      result: j.result,
      error: j.error,
    };
  }

  private jobStatus(id: string, rawJob: unknown): unknown {
    // Progress is read now, so a status never lags the file.
    const before = this.load(id);
    for (const j of before.jobs) if (j.state === 'running') this.readProgress(id, j.job_id);
    const s = this.load(id);
    if (s.state === 'waiting')
      throw new ToolFailure('conflict', 'Join the lab first: call join_lab with your lab code.');
    if (rawJob === undefined || rawJob === null)
      return {
        lab_state: s.state,
        budget: this.budgetView(s),
        jobs: s.jobs.map((j) => this.jobView(j)),
      };
    const job = this.jobArg(s, rawJob);
    return { lab_state: s.state, budget: this.budgetView(s), job: this.jobView(job) };
  }

  private jobArg(s: LabStore, raw: unknown): LabJob {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 64)
      throw new ToolFailure('invalid_arguments', 'job_id must be a job id that train returned.');
    const job = s.jobs.find((j) => j.job_id === raw);
    if (!job) throw new ToolFailure('not_found', `This lab has no job ${raw}.`);
    return job;
  }

  private doneJob(s: LabStore, raw: unknown): LabJob {
    const job = this.jobArg(s, raw);
    if (job.state !== 'done')
      throw new ToolFailure(
        'conflict',
        job.state === 'running' || job.state === 'queued'
          ? `Job ${job.job_id} is still ${job.state}: wait for it to finish.`
          : `Job ${job.job_id} ${job.state === 'failed' ? 'failed' : 'was stopped'}: it has no network.`,
      );
    return job;
  }

  // -------------------------------------------------------------------------
  // Practice

  /** The seed of a practice run: of its track, design and kind only, so the standard driver's is shared. */
  static practiceSeed(trackId: string, design: string, kind: string): number {
    return hashU32(`gt3-lab-practice:${trackId}:${design}:${kind}`);
  }

  private async practice(
    id: string,
    rawJob: unknown,
    rawTrack: unknown,
    rawDesign: unknown,
    rawKind: unknown,
  ): Promise<unknown> {
    const s = this.load(id);
    this.requireOpen(s);
    const job = this.doneJob(s, rawJob);
    if (typeof rawTrack !== 'string')
      throw new ToolFailure('invalid_arguments', 'track_id must be a public track id.');
    const lt = this.publicTracks().find((t) => t.track.id === rawTrack);
    if (!lt)
      throw new ToolFailure(
        'unknown_track',
        `There is no public track "${rawTrack.slice(0, 64)}". Public tracks: ${this.publicTracks()
          .map((t) => t.track.id)
          .join(', ')}.`,
      );
    if (rawKind !== 'solo' && rawKind !== 'race')
      throw new ToolFailure('invalid_arguments', 'kind must be "solo" or "race".');
    if (typeof rawDesign !== 'string')
      throw new ToolFailure(
        'invalid_arguments',
        'design must be "reference" or the entry id of a baseline entry.',
      );
    const baselines = this.baselines();
    const entry =
      rawDesign === 'reference'
        ? this.p.trustedBaselines().get('reference')
        : baselines.find((e) => e.id === rawDesign);
    if (!entry)
      throw new ToolFailure(
        'invalid_arguments',
        `design must be "reference" or one of the baseline entries: ${baselines.map((e) => e.id).join(', ')}.`,
      );
    if (s.practices.length >= s.practice_budget)
      throw new ToolFailure(
        'budget_exhausted',
        `You have used all ${s.practice_budget} practices.`,
      );
    const designId = rawDesign === 'reference' ? 'reference' : entry.id;
    const n = s.practices.length + 1;
    const runs = await runPair(this.p, {
      kind: rawKind,
      design: entry.design,
      name: entry.name,
      track: lt,
      seed: LabEngine.practiceSeed(lt.track.id, designId, rawKind),
      network: this.weights(id, job.job_id),
      field: rawKind === 'race' ? this.field() : [],
      replayDir: join(this.dir(id), 'practice', String(n)),
      priority: 'interactive',
    });
    const practice: LabPractice = {
      n,
      at: new Date(this.clock()).toISOString(),
      job_id: job.job_id,
      track_id: lt.track.id,
      design: designId,
      kind: rawKind,
      network: runs.network,
      standard: runs.standard,
      gap_pct: labGapPct(rawKind, runs.network, runs.standard),
    };
    const after = this.load(id);
    after.practices.push(practice);
    this.save(id, after);
    return {
      practice: n,
      practices_left: after.practice_budget - after.practices.length,
      job_id: job.job_id,
      track_id: lt.track.id,
      design: designId,
      kind: rawKind,
      laps: rawKind === 'solo' ? LAB_DEFAULTS.solo_laps : LAB_DEFAULTS.race_laps,
      network: runs.network,
      standard: runs.standard,
      gap_pct: practice.gap_pct,
    };
  }

  // -------------------------------------------------------------------------
  // Submission

  private submit(id: string, rawJob: unknown, rawNote: unknown): unknown {
    const s = this.load(id);
    this.requireOpen(s);
    const note = this.note(rawNote);
    const job = this.doneJob(s, rawJob);
    s.submission = { job_id: job.job_id, at: new Date(this.clock()).toISOString(), note };
    s.scoring = 'pending';
    this.close(id, s, 'submission');
    // Scoring runs outside this call and outside the lab's queue; nothing of it comes back to the agent.
    this.onSubmitted?.(id);
    return {
      submitted: true,
      job_id: job.job_id,
      lab_state: 'closed',
      message: 'Your network is submitted and the lab is closed. Thank you.',
    };
  }

  // -------------------------------------------------------------------------
  // The record

  calls(id: string): LabCall[] {
    return (
      this.p.db
        .prepare('SELECT data_json FROM lab_calls WHERE lab_id = ? ORDER BY seq')
        .all(id) as { data_json: string }[]
    ).map((r) => JSON.parse(r.data_json) as LabCall);
  }

  /** The lab's record (lab-session.schema.json). */
  record(id: string, opts: { calls?: boolean; transcripts?: boolean } = {}): LabSession {
    const s = this.load(id);
    const transcripts =
      opts.transcripts === false
        ? []
        : (
            this.p.db
              .prepare(
                'SELECT n, harness, imported_at, file_name, items_json, runs_json FROM lab_transcripts WHERE lab_id = ? ORDER BY n',
              )
              .all(id) as {
              n: number;
              harness: 'claude_code' | 'codex_cli' | 'plain';
              imported_at: string;
              file_name: string;
              items_json: string;
              runs_json: string;
            }[]
          ).map((r) => ({
            n: r.n,
            harness: r.harness,
            imported_at: r.imported_at,
            file_name: r.file_name,
            typed: true as const,
            runs: JSON.parse(r.runs_json) as LabSession['transcripts'][number]['runs'],
            items: (
              JSON.parse(r.items_json) as Omit<
                LabSession['transcripts'][number]['items'][number],
                'i'
              >[]
            ).map((it, i) => ({ i: i + 1, ...it })),
          }));
    return {
      format: 'gt3-lab-1',
      lab_id: id,
      model: s.model,
      harness: s.harness,
      seed: s.seed,
      sim_version: s.sim_version,
      ruleset: s.ruleset,
      ruleset_hash: s.ruleset_hash,
      created_at: s.created_at,
      joined_at: s.joined_at,
      closed_at: s.closed_at,
      closed_by: s.closed_by,
      state: s.state,
      deadline_s: s.deadline_s,
      deadline_at: s.deadline_at,
      budget: s.budget,
      practice_budget: s.practice_budget,
      jobs: s.jobs,
      practices: s.practices,
      submission: s.submission,
      calls: opts.calls === false ? [] : this.calls(id),
      transcripts,
      scoring: s.scoring,
      ...(s.scoring_error !== undefined ? { scoring_error: s.scoring_error } : {}),
      score: s.score,
    };
  }

  /** Waits until no job of the lab is running in this process (tests and the mock). */
  async jobsIdle(id: string): Promise<void> {
    for (;;) {
      const run = this.running.get(id);
      if (run) {
        await run.exited;
        continue;
      }
      if (this.starting?.id !== id && !this.queue.some((q) => q.id === id)) return;
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** Whether the lab state is one of these. */
  stateOf(id: string): LabState {
    return this.load(id).state;
  }
}

/** A network's run and the standard driver's on the same design, track, kind and seed. */
export interface PairArgs {
  kind: 'solo' | 'race';
  design: Design;
  name: string;
  track: Pick<LoadedTrack, 'track'>;
  seed: number;
  /** The weights to drive with; null for the committed instinct (the reference row). */
  network: string | null;
  /** The cars ahead on the grid, for a race. */
  field: { car_id: string; name: string; design: Design }[];
  /** Where the race replays go (`network.json.gz`, `standard.json.gz`). */
  replayDir: string;
  priority: 'interactive' | 'background';
  /** Skip the standard driver's run and use this one (the cache). */
  standard?: LabRun;
}

export const LAB_CAR_ID = 'lab-car';

/** The instinct block of a request: the committed instinct with no network, or this one. */
export function instinctDriver(network: string | null): {
  kind: 'instinct';
  radio: [];
  network?: string;
} {
  return network === null
    ? { kind: 'instinct', radio: [] }
    : { kind: 'instinct', radio: [], network };
}

/** One run of the car: the network (or the committed instinct) or the standard driver. */
export async function runOne(p: Gt3, a: PairArgs, who: 'network' | 'standard'): Promise<LabRun> {
  const driver = who === 'network' ? { driver: instinctDriver(a.network) } : {};
  const priority = a.priority;
  if (a.kind === 'solo') {
    const out = await p.pool.runTimeTrial(
      {
        design: a.design,
        ruleset: p.ruleset,
        track: a.track.track,
        laps: LAB_DEFAULTS.solo_laps,
        seed: a.seed,
        car_id: LAB_CAR_ID,
        name: a.name,
        record_replay: false,
        ...driver,
      },
      { priority },
    );
    return labRunOfTimeTrial(out.telemetry);
  }
  const cars: RaceCar[] = [
    ...a.field.map((f) => ({ car_id: f.car_id, name: f.name, design: f.design })),
    { car_id: LAB_CAR_ID, name: a.name, design: a.design, ...driver },
  ];
  ensureDir(a.replayDir);
  const path = join(a.replayDir, `${who}.json.gz`);
  const out = await p.pool.runRace(
    {
      cars,
      ruleset: p.ruleset,
      track: a.track.track,
      laps: LAB_DEFAULTS.race_laps,
      seed: a.seed,
      contact: true,
    },
    { replayPath: path, priority },
  );
  const replay = readJsonGz<Replay>(path);
  if (!replay) throw new ToolFailure('internal', 'The race replay could not be read back.');
  return labRunOfRace(out.result, replay, LAB_CAR_ID);
}

export async function runPair(p: Gt3, a: PairArgs): Promise<{ network: LabRun; standard: LabRun }> {
  const [network, standard] = await Promise.all([
    runOne(p, a, 'network'),
    a.standard ? Promise.resolve(a.standard) : runOne(p, a, 'standard'),
  ]);
  return { network, standard };
}

/** canonicalJson, re-exported for the scoring module's keys. */
export { canonicalJson };
