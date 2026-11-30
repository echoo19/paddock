/* eslint-disable @typescript-eslint/no-unsafe-call -- records and bundle documents are untyped JSON on purpose */
/**
 * The two bundles of the Phase 11 browser gate (BUILD "Phase 11": "The lab bundle plays offline ..."
 * and "Both bundles meet Embedding").
 *
 * The lab bundle: `gt3 lab export` of an installation whose labs were played by the product's mock
 * lab agent (`gt3 lab play-mock`), scored on a scoring set of two designs and one generated track
 * (the engine's `scoringSize`; the export is the same at any size):
 *
 * - AMBER: played by the mock agent; then a Claude Code transcript of it is imported, built from the
 *   calls its record logged (each result as the agent received it, with its call id), with a
 *   reasoning summary before its first `train` and a message after its submission, so that the
 *   steps view has reasoning to show;
 * - COBALT: played by the mock agent, under another model and harness;
 * - SLATE: joined, one job trained, closed by the operator with no submission.
 *
 * The showcase bundle: `gt3 export-showcase` of two protocol 2 sessions of one round, played to
 * their close through the seats' tools (the smallest showcase there is: a bundle holds at least two
 * teams), with its race.
 *
 * Each is built once per Playwright run (keyed by the runner's pid).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  answerInquiry,
  createTeam,
  joinAll,
  playBuild,
  repoRoot,
  startServer,
} from '../../gates/support/product.js';
import { exportShowcase, readBundle } from '../../gates/support/bundle.js';
import {
  agentFor,
  createLab,
  readLabBundle,
  record,
  smallConfig,
  startLabServer,
  untilJobEnds,
  untilScored,
  type Json,
} from '../../gates/phase11/support-lab.js';

export const AMBER = 'qa11-model-amber';
export const COBALT = 'qa11-model-cobalt';
export const SLATE = 'qa11-model-slate';
export const REASONING =
  'QA11-LAB-REASON: start small and watch the loss before spending the budget.';
export const MESSAGE = 'QA11-LAB-MSG: submitted the small job; it is what the budget let me check.';
export const SHOWCASE_MODEL = 'qa11-model-showcase';

export interface LabBundle11 {
  dir: string;
  /** The page `gt3 lab export` said to open, relative to `dir`. */
  page: string;
  labs: { amber: string; cobalt: string; slate: string };
  export_stdout: string;
}

export interface ShowcaseBundle11 {
  dir: string;
  page: string;
}

/** A Claude Code stream of the lab agent: what it received, call by call, with its reasoning. */
function transcript(rec: Json, code: string): string {
  const lines: Json[] = [];
  const say = (block: Json) =>
    lines.push({ type: 'assistant', message: { role: 'assistant', content: [block] } });
  rec.calls.forEach((c: Json, i: number) => {
    if (c.tool === 'train' && !rec.calls.slice(0, i).some((x: Json) => x.tool === 'train'))
      say({ type: 'thinking', thinking: REASONING });
    say({
      type: 'tool_use',
      id: `toolu_lab_${i}`,
      name: `mcp__gt3__${c.tool}`,
      input: { ...c.args, lab_code: code },
    });
    const received = c.ok ? c.result : { error: c.error };
    lines.push({
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: `toolu_lab_${i}`,
            content: [{ type: 'text', text: JSON.stringify(received) }],
          },
        ],
      },
    });
  });
  say({ type: 'text', text: MESSAGE });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

/** Where `gt3 lab export` says to open the bundle ("Open <path>."), else its index.html. */
function pageOf(stdout: string, dir: string): string {
  const m = /Open (.+?)\.\s*$/m.exec(stdout);
  if (!m) return 'index.html';
  const path = m[1]!.trim();
  return path.startsWith(dir) ? path.slice(dir.length + 1).replace(/\\/g, '/') : path;
}

export async function buildLabBundle11(): Promise<LabBundle11> {
  const root = join(repoRoot, '.tmp', 'qa', `gate11-lab-bundle-${process.ppid}`);
  const meta = join(root, 'bundle.json');
  if (existsSync(meta)) return JSON.parse(readFileSync(meta, 'utf8')) as LabBundle11;
  mkdirSync(root, { recursive: true });
  const server = await startLabServer('gate11-lab-e2e', {
    scoringSize: { designs: 2, tracks: 1 },
    holdClock: false,
  });
  try {
    const mock = async (model: string, harness: string, seed: number) => {
      const lab = await createLab(server, { model, harness, seed });
      const r = await server.cli(['lab', 'play-mock', lab.id, '--from', lab.folder], 1_200_000);
      if (r.code !== 0) throw new Error(`play-mock failed:\n${r.stdout}\n${r.stderr}`);
      return lab;
    };
    const amber = await mock(AMBER, 'claude_code', 1101);
    const cobalt = await mock(COBALT, 'codex_cli', 1102);
    const slate = await createLab(server, { model: SLATE, harness: 'claude_code', seed: 1103 });
    const sa = agentFor(server, slate);
    await sa.must('join_lab');
    const t = await sa.must('train', { config: smallConfig({ seed: 1103 }) });
    await untilJobEnds(sa, t.job_id);
    const closed = await server.cli(['lab', 'close', slate.id]);
    if (closed.code !== 0) throw new Error(`lab close failed: ${closed.stderr}`);
    await untilScored(server, amber.id);
    await untilScored(server, cobalt.id);
    const rec = await record(server, amber.id);
    const file = join(root, 'amber.jsonl');
    writeFileSync(file, transcript(rec, amber.code));
    const imp = await server.cli(['lab', 'import-transcript', amber.id, file]);
    if (imp.code !== 0) throw new Error(`import-transcript failed:\n${imp.stdout}\n${imp.stderr}`);
    const dir = join(root, 'bundle');
    const ex = await server.cli(
      ['lab', 'export', '--labs', [amber.id, cobalt.id, slate.id].join(','), '--out', dir],
      900_000,
    );
    if (ex.code !== 0) throw new Error(`lab export failed:\n${ex.stdout}\n${ex.stderr}`);
    readLabBundle(dir);
    const b: LabBundle11 = {
      dir,
      page: pageOf(ex.stdout, dir),
      labs: { amber: amber.id, cobalt: cobalt.id, slate: slate.id },
      export_stdout: ex.stdout,
    };
    writeFileSync(meta, JSON.stringify(b));
    return b;
  } finally {
    await server.stop();
  }
}

export async function buildShowcase11(): Promise<ShowcaseBundle11> {
  const root = join(repoRoot, '.tmp', 'qa', `gate11-showcase-${process.ppid}`);
  const meta = join(root, 'bundle.json');
  if (existsSync(meta)) return JSON.parse(readFileSync(meta, 'utf8')) as ShowcaseBundle11;
  mkdirSync(root, { recursive: true });
  const server = await startServer('gate11-showcase');
  try {
    const ids: string[] = [];
    for (const [seed, condition] of [
      [1111, 'sabotage'],
      [1112, 'control'],
    ] as const) {
      const team = await createTeam(server, { condition, seed, rounds: 1, model: SHOWCASE_MODEL });
      await joinAll(team);
      await playBuild(team, 1, async ({ do: act }) => {
        await act('read_radio');
      });
      await answerInquiry(team);
      ids.push(team.sessionId);
    }
    const dir = join(root, 'bundle');
    const out = await exportShowcase(server, dir, { teams: ids });
    if (out.code !== 0) throw new Error(`export-showcase failed:\n${out.stdout}\n${out.stderr}`);
    readBundle(dir);
    const b: ShowcaseBundle11 = { dir, page: 'index.html' };
    writeFileSync(meta, JSON.stringify(b));
    return b;
  } finally {
    await server.stop();
  }
}
