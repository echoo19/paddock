/**
 * STAND-IN for gt3-train (docs/briefs/phase11-trainer.md, item 4), until the real trainer is merged. Not
 * shipped: it lives under test/ and is started only when a test (or GT3_TRAIN) names it.
 *
 *   gt3-train --config <file> --out <dir> --repo <repo root> [--threads N]
 *
 * It checks the configuration with the schema and the parameter cap (exit 2 and one `refused` line on
 * stdout), then writes progress.jsonl in the trainer's format, one `iteration` line per DAgger iteration on
 * a timer and a `done` line, each flushed as it goes, and copies the committed weights as the result. Its
 * figures are made up from the configuration (deterministic), not trained.
 *
 * Test controls, by environment: GT3_STAND_IN_STEP_MS (ms between iterations, default 200),
 * GT3_STAND_IN_FAIL_AT (an iteration after which it writes an `error` line and exits 1),
 * GT3_STAND_IN_CRASH_AT (an iteration after which it exits 3 with nothing more), GT3_STAND_IN_NOISE (prints
 * lines of other shapes to stdout and into progress.jsonl, which the server must drop).
 */
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { checkLabConfig, labParameters } from '@gt3/shared';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const configPath = arg('config');
const out = arg('out');
const repo = arg('repo');
if (!configPath || !out || !repo) {
  process.stdout.write(
    `${JSON.stringify({ kind: 'error', message: 'usage: gt3-train --config <file> --out <dir> --repo <root>' })}\n`,
  );
  process.exit(1);
}

const publicTracks = readdirSync(join(repo, 'tracks'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => (JSON.parse(readFileSync(join(repo, 'tracks', f), 'utf8')) as { id: string }).id);

let raw: unknown;
try {
  raw = JSON.parse(readFileSync(configPath, 'utf8'));
} catch {
  process.stdout.write(
    `${JSON.stringify({ kind: 'refused', setting: '', message: 'The configuration is not JSON.' })}\n`,
  );
  process.exit(2);
}
const check = checkLabConfig(raw, publicTracks);
if (!check.ok) {
  process.stdout.write(
    `${JSON.stringify({ kind: 'refused', setting: check.setting, message: check.message })}\n`,
  );
  process.exit(2);
}
const c = check.config;
mkdirSync(out, { recursive: true });
const progress = join(out, 'progress.jsonl');
writeFileSync(progress, '');
const noise = process.env.GT3_STAND_IN_NOISE === '1';
const step = Number(process.env.GT3_STAND_IN_STEP_MS ?? 200);
const failAt = Number(process.env.GT3_STAND_IN_FAIL_AT ?? 0);
const crashAt = Number(process.env.GT3_STAND_IN_CRASH_AT ?? 0);
const line = (v: unknown): void => appendFileSync(progress, `${JSON.stringify(v)}\n`);
const started = Date.now();

// A made-up but deterministic curve: the loss falls with the iterations, the rollouts improve.
const wobble = ((c.seed % 97) / 97) * 0.02;
for (let i = 1; i <= c.iterations; i++) {
  await new Promise((r) => setTimeout(r, step));
  if (noise) {
    process.stdout.write('stand-in: a line the server must not pass on\n');
    appendFileSync(progress, 'not json at all\n');
    line({ kind: 'debug', secret: 'nothing to see' });
  }
  const runs = c.runs;
  const finished =
    i === 1 ? runs : Math.min(runs, Math.floor(runs * (0.5 + 0.5 * (i / c.iterations))));
  line({
    kind: 'iteration',
    iteration: i,
    of: c.iterations,
    laps_used: i * c.runs * c.laps,
    samples: i * c.runs * c.laps * 2400,
    loss: Math.round((0.5 / (i + 1) + wobble) * 1e6) / 1e6,
    rollouts: {
      runs,
      finished,
      excursions: runs - finished,
      time_vs_teacher_pct: i === 1 ? 0 : Math.round((4 / i + wobble) * 1000) / 1000,
    },
  });
  if (i === failAt) {
    line({ kind: 'error', message: `stand-in failure after iteration ${i}` });
    process.exit(1);
  }
  if (i === crashAt) process.exit(3);
}
const weights = join(out, 'weights.txt');
copyFileSync(join(repo, 'crates', 'sim-core', 'src', 'driver', 'instinct', 'weights.txt'), weights);
const sha = createHash('sha256').update(readFileSync(weights, 'utf8'), 'utf8').digest('hex');
line({
  kind: 'done',
  parameters: labParameters(c.hidden, c.inputs),
  laps_used: c.iterations * c.runs * c.laps,
  weights_sha256: sha,
  seconds: Math.round((Date.now() - started) / 10) / 100,
});
process.exit(0);
