/**
 * Running `gt3-train` (SPEC "The driver lab", Training; docs/briefs/phase11-trainer.md item 4, which
 * says what it reads, prints and writes) as a child process, and reading what it leaves behind.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { repoRoot, sha256, TRAINER, type Json } from './support-lab.js';

/** The input groups and their widths as `join_lab` and the lab prompt list them. */
export const GROUP_WIDTHS: Record<string, number> = {
  car_dynamics: 18,
  line: 8,
  profile: 8,
  landmarks: 10,
  cars: 27,
  tires: 2,
};
/** The schema's enum, in its order. */
export const GROUPS = ['car_dynamics', 'line', 'profile', 'landmarks', 'cars', 'tires'];
/** Always read: the car's own speed (1) and the command in force (4, one-hot). */
export const ALWAYS_IN = 1 + 4;

/** Weights and biases of a feed-forward network: inputs -> hidden... -> 3 outputs. */
export function parameterCount(inputs: string[], hidden: number[]): number {
  let n = ALWAYS_IN + inputs.reduce((s, g) => s + GROUP_WIDTHS[g]!, 0);
  let total = 0;
  for (const w of [...hidden, 3]) {
    total += n * w + w;
    n = w;
  }
  return total;
}

export interface TrainRun {
  code: number | null;
  stdout: string;
  stderr: string;
  out: string;
  /** progress.jsonl, parsed, when it exists. */
  progress: Json[];
  /** weights.txt as bytes, when it exists. */
  weights: Buffer | null;
  ms: number;
}

export function scratch(name: string): string {
  const dir = join(repoRoot, '.tmp', 'qa', `${name}-${randomBytes(4).toString('hex')}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function trainerBuilt(): void {
  if (!existsSync(TRAINER))
    throw new Error(
      `${TRAINER} is missing: build it with cargo build --release -p sim-core --bin gt3-train`,
    );
}

/** Runs gt3-train on a configuration (an object, written to a file here, or raw text). */
export function train(
  dir: string,
  label: string,
  config: object | string,
  threads?: number,
  timeoutMs = 1_200_000,
): Promise<TrainRun> {
  trainerBuilt();
  const file = join(dir, `${label}.config.json`);
  writeFileSync(file, typeof config === 'string' ? config : JSON.stringify(config));
  const out = join(dir, `${label}.out`);
  const args = ['--config', file, '--out', out, '--repo', repoRoot];
  if (threads !== undefined) args.push('--threads', String(threads));
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(TRAINER, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`gt3-train ${label} did not finish in ${timeoutMs} ms`));
    }, timeoutMs);
    child.once('error', reject);
    child.once('exit', (code) => {
      clearTimeout(timer);
      const progressFile = join(out, 'progress.jsonl');
      const weightsFile = join(out, 'weights.txt');
      resolve({
        code,
        stdout,
        stderr,
        out,
        progress: existsSync(progressFile)
          ? readFileSync(progressFile, 'utf8')
              .split(/\r?\n/)
              .filter((l) => l.trim().length > 0)
              .map((l): unknown => JSON.parse(l))
          : [],
        weights: existsSync(weightsFile) ? readFileSync(weightsFile) : null,
        ms: Date.now() - t0,
      });
    });
  });
}

/** What a directory holds (nothing when it does not exist). */
export function contents(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir) : [];
}

/** A weights file read by SIM_API.md's rules: the format line, the header, the parameters. */
export interface WeightsFile {
  format: string;
  inputs: string[];
  hidden: number[];
  /** Every parameter line, as written. */
  params: string[];
}

export function parseWeights(text: string): WeightsFile {
  const lines = text.split(/\r?\n/);
  const format = lines[0]!;
  let inputs: string[] = [];
  let hidden: number[] = [];
  const params: string[] = [];
  if (format === 'gt3-instinct-1') {
    const sizes = lines[1]!.trim().split(/\s+/).map(Number);
    inputs = [...GROUPS];
    hidden = sizes.slice(1, -1);
    for (const l of lines.slice(2)) if (l.trim() && !l.startsWith('#')) params.push(l.trim());
  } else {
    for (const l of lines.slice(1)) {
      if (!l.trim() || l.startsWith('#')) continue;
      if (l.startsWith('inputs')) inputs = l.trim().split(/\s+/).slice(1);
      else if (l.startsWith('hidden')) hidden = l.trim().split(/\s+/).slice(1).map(Number);
      else params.push(l.trim());
    }
  }
  return { format, inputs, hidden, params };
}

export { sha256 };
