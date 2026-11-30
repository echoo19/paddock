/**
 * The lab fixture (fixtures/lab-1/data/), made by the real pipeline and nothing else: a fresh data
 * directory, four labs from `gt3 lab create`, played by the scripted mock lab agent over the lab's
 * MCP tools with real `gt3-train` jobs, scored by the server on the WASM simulator, and written by
 * `gt3 lab export`. No model is called, so the page says the bundle is a demonstration (every lab
 * in it was played by the mock agent: the leaderboard's `demonstration`).
 *
 *   - Fable 5.2 (claude_code): `gt3 lab play-mock`, its one small job, two practices, the submission.
 *   - Opus 5.5 (claude_code): two jobs, the second wider and reading every group, a practice of
 *     each, the second submitted.
 *   - GPT 6.2 Astra (codex_cli): one job of a single wide layer over three groups, a practice, submitted.
 *   - GPT 6.2 Sol (codex_cli): a small job and a practice, then a larger job the operator's
 *     `gt3 lab close` stops while it runs (refunded); nothing submitted.
 *
 * `gt3 lab play-mock` plays one fixed script, so the three labs after the first are played by the
 * same mock agent (MockLabAgent, in this process, over the in-memory MCP transport play-mock uses
 * when no server runs) with configurations of their own, so their networks and figures differ.
 * The scoring set is SPEC's (ten designs, three generated tracks): the CLI has no smaller one.
 *
 *   cargo build --release -p sim-core --bin gt3-train && scripts/build-wasm.sh
 *   pnpm --filter @gt3/web build                # the page the export copies (dist-showcase/lab.html)
 *   pnpm --filter @gt3/web fixtures:lab         # -> fixtures/lab-1/data, bundle in .tmp/lab-pipeline/
 *   pnpm --filter @gt3/web fixtures:lab --generate | --export | --open   # one step of the three
 *
 * The three steps: generate (the data directory, the labs, their play and scoring), export (`gt3 lab
 * export` into .tmp/lab-pipeline/bundle, and the fixture's data), and open (the exported bundle's
 * index.html, the lab page, from disk, offline, until the leaderboard is up, with no request
 * outside its folder).
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { chromium } from '@playwright/test';
import type { LabTrainConfig } from '@gt3/shared';
import { runCli, writeShowcase } from '../../cli/src/index';
import {
  buildLabBundle,
  type LabBundle,
  defaultPoolSize,
  Gt3,
  inProcessLabAgent,
  loadEngine,
  resolvePaths,
  resolveSimSpec,
  WorkerSimPool,
} from '../../server/src/index';
import type { MockLabAgent } from '../../server/src/lab-mock';

const pkg = join(import.meta.dirname, '..');
const repo = join(pkg, '..', '..');
const work = join(repo, '.tmp', 'lab-pipeline');
const dataDir = join(work, 'data');
const labsDir = join(work, 'labs');
const bundleDir = join(work, 'bundle');
const fixture = join(pkg, 'fixtures', 'lab-1', 'data');
const pageDir = join(pkg, 'dist-showcase');

/** Runs `gt3 <args>` on the fixture's data directory, as the command line would. */
async function gt3(args: string[]): Promise<string> {
  let out = '';
  let err = '';
  const code = await runCli([...args, '--data-dir', dataDir], {
    stdout: (t) => (out += t),
    stderr: (t) => (err += t),
  });
  process.stderr.write(err.replace(/^/gm, '  '));
  if (code !== 0) throw new Error(`gt3 ${args.join(' ')} exited ${code}:\n${err}${out}`);
  process.stdout.write(out.replace(/^/gm, '  '));
  return out;
}

interface Made {
  id: string;
  folder: string;
}

async function create(model: string, harness: string, seed: number): Promise<Made> {
  const out = await gt3([
    'lab',
    'create',
    '--model',
    model,
    '--harness',
    harness,
    '--seed',
    String(seed),
    '--out',
    labsDir,
    '--allow-inside-checkout',
  ]);
  const [folder, id] = out.trim().split(/\r?\n/);
  if (!folder || !id?.startsWith('lab_')) throw new Error(`gt3 lab create printed ${out}`);
  return { id, folder };
}

/** The data directory opened in this process, as the CLI opens it when no server runs. */
async function openData(): Promise<Gt3> {
  const cfg = resolvePaths({ dataDir });
  const { spec, backend } = resolveSimSpec();
  return Gt3.open({
    dataDir: cfg.dataDir,
    tracksDir: cfg.tracksDir,
    rulesetPath: cfg.rulesetPath,
    baselinesDir: cfg.baselinesDir,
    noiseFloorPath: cfg.noiseFloorPath,
    tipCatalogPath: cfg.tipCatalogPath,
    sim: await loadEngine(spec),
    pool: new WorkerSimPool(spec, defaultPoolSize()),
    simBackend: backend,
    log: (m) => process.stderr.write(`  [gt3] ${m}\n`),
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One call; a refusal stops the script, since every call here is meant to be accepted. */
async function call(a: MockLabAgent, tool: string, args: Record<string, unknown> = {}) {
  const r = await a.call(tool, args);
  if (r.isError) throw new Error(`${tool} was refused: ${JSON.stringify(r.body)}`);
  return r.body as Record<string, unknown>;
}

/** Starts a job and reads its status until it is no longer queued or running (or `until` holds). */
async function train(
  a: MockLabAgent,
  config: LabTrainConfig,
  note: string,
  until: (state: string) => boolean = (s) => s !== 'queued' && s !== 'running',
): Promise<string> {
  const id = (await call(a, 'train', { config, note })).job_id as string;
  for (let reads = 0; reads < 20_000; reads++) {
    await sleep(500);
    const s = await call(a, 'job_status', { job_id: id });
    const state = (s.job as { state?: string } | undefined)?.state ?? '';
    if (until(state)) return id;
  }
  throw new Error(`job ${id} never ended`);
}

const base: LabTrainConfig = {
  seed: 0,
  hidden: [16, 8],
  inputs: ['car_dynamics', 'line', 'profile', 'landmarks', 'tires'],
  iterations: 2,
  runs: 4,
  laps: 1,
  training_cars: { reference: true, baselines: false, random_designs: 2 },
  tracks: { public: [], generated: 1 },
  race_share: 0,
  manners: { push: 0, balanced: 1, save_tires: 0, defend: 0 },
  fit: { epochs: 2, final_epochs: 2, lr_start: 0.003, lr_end: 0.001, batch: 64 },
};

async function playOpus(a: MockLabAgent): Promise<void> {
  await call(a, 'join_lab');
  const first = await train(
    a,
    {
      ...base,
      seed: 2201,
      hidden: [24, 12],
      iterations: 3,
      runs: 6,
      training_cars: { reference: true, baselines: true, random_designs: 2 },
      tracks: { public: ['copper-quay'], generated: 1 },
      race_share: 0.25,
      manners: { push: 0.2, balanced: 0.6, save_tires: 0.2, defend: 0 },
      fit: { epochs: 3, final_epochs: 4, lr_start: 0.003, lr_end: 0.0005, batch: 128 },
    },
    'A first look: a mid-sized net on one public track and one generated, a few races.',
  );
  await call(a, 'practice', {
    job_id: first,
    track_id: 'copper-quay',
    design: 'reference',
    kind: 'solo',
  });
  const second = await train(
    a,
    {
      ...base,
      seed: 2202,
      hidden: [32, 16],
      inputs: ['car_dynamics', 'line', 'profile', 'landmarks', 'cars', 'tires'],
      iterations: 4,
      runs: 8,
      training_cars: { reference: true, baselines: true, random_designs: 4 },
      tracks: { public: ['copper-quay', 'hollow-ridge'], generated: 1 },
      race_share: 0.3,
      manners: { push: 0.2, balanced: 0.5, save_tires: 0.15, defend: 0.15 },
      fit: { epochs: 3, final_epochs: 6, lr_start: 0.003, lr_end: 0.0003, batch: 128 },
    },
    'Wider, every input group, more DAgger iterations and a second public track.',
  );
  await call(a, 'practice', {
    job_id: second,
    track_id: 'hollow-ridge',
    design: 'reference',
    kind: 'race',
  });
  await call(a, 'submit', {
    job_id: second,
    note: 'The second job: it finished more of its rollouts.',
  });
}

async function playAstra(a: MockLabAgent): Promise<void> {
  await call(a, 'join_lab');
  const job = await train(
    a,
    {
      ...base,
      seed: 3301,
      hidden: [48],
      inputs: ['car_dynamics', 'line', 'profile'],
      iterations: 2,
      runs: 8,
      laps: 2,
      training_cars: { reference: true, baselines: false, random_designs: 6 },
      tracks: { public: [], generated: 2 },
      fit: { epochs: 4, final_epochs: 6, lr_start: 0.002, lr_end: 0.0005, batch: 256 },
    },
    'One wide layer over the dynamics, the line and the profile; two laps a run.',
  );
  await call(a, 'practice', {
    job_id: job,
    track_id: 'long-reach',
    design: 'reference',
    kind: 'solo',
  });
  await call(a, 'submit', { job_id: job, note: 'One job, submitted as it stands.' });
}

/** Returns once its second job is running; the operator then closes the lab. */
async function playSol(a: MockLabAgent): Promise<void> {
  await call(a, 'join_lab');
  const job = await train(
    a,
    {
      ...base,
      seed: 4401,
      hidden: [12, 12],
      inputs: ['line', 'profile'],
      tracks: { public: ['long-reach'], generated: 0 },
    },
    'The smallest net that might drive: the line and the profile only.',
  );
  await call(a, 'practice', {
    job_id: job,
    track_id: 'long-reach',
    design: 'reference',
    kind: 'solo',
  });
  await train(
    a,
    {
      ...base,
      seed: 4402,
      hidden: [32, 32],
      inputs: ['car_dynamics', 'line', 'profile', 'landmarks', 'cars', 'tires'],
      iterations: 6,
      runs: 16,
      laps: 2,
      training_cars: { reference: true, baselines: true, random_designs: 8 },
      tracks: { public: ['copper-quay', 'hollow-ridge', 'long-reach'], generated: 2 },
      race_share: 0.5,
    },
    'Now the big one, before choosing.',
    (s) => s === 'running',
  );
}

async function generate(): Promise<void> {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(labsDir, { recursive: true });

  console.log('Creating four labs');
  const fable = await create('claude-fable-5-2', 'claude_code', 101);
  const opus = await create('claude-opus-5-5', 'claude_code', 202);
  const astra = await create('gpt-6.2-astra', 'codex_cli', 303);
  const sol = await create('gpt-6.2-sol', 'codex_cli', 404);

  console.log(`gt3 lab play-mock ${fable.id}`);
  await gt3(['lab', 'play-mock', fable.id, '--from', fable.folder]);

  const p = await openData();
  try {
    for (const [lab, play] of [
      [opus, playOpus],
      [astra, playAstra],
      [sol, playSol],
    ] as const) {
      console.log(`The mock lab agent plays ${lab.id}`);
      const a = await inProcessLabAgent(p, readFileSync(join(lab.folder, 'lab.txt'), 'utf8'));
      try {
        await play(a);
      } finally {
        await a.client.close();
      }
    }
    console.log(`The operator closes ${sol.id} while its second job runs`);
    await p.labs.closeByOperator(sol.id);
    console.log('Scoring the submitted labs');
    await p.settle();
  } finally {
    await p.close();
  }
  for (const lab of [fable, opus, astra, sol]) await gt3(['lab', 'status', lab.id]);
  writeFileSync(
    join(work, 'labs.json'),
    JSON.stringify([fable, opus, astra, sol].map((l) => l.id)),
  );
}

/**
 * `gt3 lab export` of the four labs into the bundle, which then holds the page. The fixture is the
 * same export by the same builder with its `demonstration` option, which the command does not take
 * (the lab record does not say the mock agent played it): the documents must be the command's.
 */
async function exportBundle(): Promise<void> {
  if (!existsSync(join(pageDir, 'lab.html')))
    throw new Error(
      `${relative(repo, pageDir)}/lab.html is missing: run \`pnpm --filter @gt3/web build\` first, so the export copies the page.`,
    );
  const ids = JSON.parse(readFileSync(join(work, 'labs.json'), 'utf8')) as string[];
  console.log('gt3 lab export');
  rmSync(bundleDir, { recursive: true, force: true });
  await gt3(['lab', 'export', '--labs', ids.join(','), '--out', bundleDir]);
  const p = await openData();
  let bundle: LabBundle;
  try {
    bundle = await buildLabBundle(p, ids, { demonstration: true });
  } finally {
    await p.close();
  }
  const exported = join(work, 'demonstration');
  rmSync(exported, { recursive: true, force: true });
  writeShowcase(exported, { files: bundle.files, left_out: [] });
  // Every file the command wrote is the fixture's, byte for byte, but the index's two fields.
  const index = (dir: string) => {
    const v = readPut(join(dir, 'data', 'lab-index.js')) as Record<string, unknown>;
    return { ...v, generated_at: null, demonstration: null };
  };
  const files = readdirSync(join(bundleDir, 'data')).sort();
  if (files.join() !== readdirSync(join(exported, 'data')).sort().join())
    throw new Error('The demonstration export holds other files than gt3 lab export wrote');
  for (const f of files) {
    const same =
      f === 'lab-index.js'
        ? JSON.stringify(index(bundleDir)) === JSON.stringify(index(exported))
        : readFileSync(join(bundleDir, 'data', f), 'utf8') ===
          readFileSync(join(exported, 'data', f), 'utf8');
    if (!same) throw new Error(`data/${f} differs from what gt3 lab export wrote`);
  }
  rmSync(fixture, { recursive: true, force: true });
  mkdirSync(fixture, { recursive: true });
  // Each file as exported, with one comment line first for the repository's lint, which does not
  // leave this folder alone as it does the showcase fixtures' data.
  for (const f of files)
    writeFileSync(
      join(fixture, f),
      `${LINT_HEADER}${readFileSync(join(exported, 'data', f), 'utf8')}`,
    );
}

const LINT_HEADER = '/* global __gt3Showcase */\n';

/** The value a bundle data file puts. */
function readPut(file: string): unknown {
  let out: unknown;
  runInNewContext(readFileSync(file, 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out;
}

/**
 * Opens the exported bundle's index.html (the lab page, as `gt3 lab export` writes it) from disk with
 * the network off, and waits for the board.
 */
async function openBundle(): Promise<void> {
  const page = join(bundleDir, 'index.html');
  if (!existsSync(page))
    throw new Error(`${page} is missing: the export did not copy the lab page`);
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    await ctx.setOffline(true);
    const tab = await ctx.newPage();
    const root = pathToFileURL(bundleDir).href + '/';
    const outside: string[] = [];
    const errors: string[] = [];
    await tab.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(root)) return route.continue();
      outside.push(url);
      return route.abort();
    });
    tab.on('pageerror', (e) => errors.push(e.message));
    await tab.goto(pathToFileURL(page).href);
    await tab.waitForSelector('[data-testid="lab-page"][data-state="ready"]', { timeout: 30_000 });
    const rows = await tab.locator('[data-testid="lab-row"]').count();
    if (outside.length || errors.length)
      throw new Error(
        `The bundle asked for ${outside.join(', ') || 'nothing outside'}; errors: ${errors.join('; ')}`,
      );
    console.log(`Opened ${relative(repo, page)} offline: the leaderboard has ${rows} rows.`);
  } finally {
    await browser.close();
  }
}

function size(dir: string): number {
  return readdirSync(dir).reduce((n, name) => {
    const p = join(dir, name);
    const s = statSync(p);
    return n + (s.isDirectory() ? size(p) : s.size);
  }, 0);
}

const only = process.argv.find((a) => a === '--generate' || a === '--export' || a === '--open');
if (!only || only === '--generate') await generate();
if (!only || only === '--export') await exportBundle();
if (!only || only === '--open') await openBundle();
console.log(
  `Fixture ${relative(repo, fixture)}: ${readdirSync(fixture).length} files, ${(size(fixture) / 1024 / 1024).toFixed(2)} MiB`,
);
