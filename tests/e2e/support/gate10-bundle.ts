/* eslint-disable @typescript-eslint/no-unsafe-return -- tool results and records are untyped JSON on purpose: the tests share no types with the product */
// A showcase of two protocol 2 sessions: D, whose driver is scripted here over the driver tools
// (practice, start, four timed radio calls, status until the finish) with a Claude Code transcript
// imported, and W, whose driver never joins. The built server's clock is the wall clock, so the
// drive runs in real time. Built once per Playwright run, keyed by the runner's pid.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  answerInquiry,
  createTeam,
  exportRecord,
  joinAll,
  playBuild,
  repoRoot,
  startServer,
  type Json,
  type Server,
  type Team,
} from '../../gates/support/product.js';
import { exportShowcase, readBundle } from '../../gates/support/bundle.js';

export const MODEL = 'qa10-model-drive';
export const SENT_MESSAGE =
  'QA10-DRIVER-MSG: holding position, the tires matter more than one place.';
export const SENT_REASONING = 'QA10-DRIVER-REASON: the gap behind is steady, so save the rears.';

/** The driver's scripted radio: seconds after start_race, and whether a race_status comes first. */
export const SCRIPT: { at_s: number; status_first: boolean; command: string; note: string }[] = [
  {
    at_s: 2,
    status_first: false,
    command: 'push',
    note: 'QA10-NOTE-1: green flag, push from the back.',
  },
  {
    at_s: 30,
    status_first: true,
    command: 'save_tires',
    note: 'QA10-NOTE-2: settle in, save the rears.',
  },
  {
    at_s: 75,
    status_first: true,
    command: 'defend',
    note: 'QA10-NOTE-3: car close behind, cover the inside.',
  },
  {
    at_s: 130,
    status_first: true,
    command: 'balanced',
    note: 'QA10-NOTE-4: back to a normal pace.',
  },
];
/** Seconds before a scripted call that its race_status is read. */
const THINK_S = 3;

export interface DriveCall {
  tool: string;
  args: Json;
  ok: boolean;
  body: Json;
}

export interface Bundle10 {
  dir: string;
  url: string;
  driven: string;
  waiting: string;
  record: Json;
  calls: DriveCall[];
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function driverCode(text: string): string {
  const m = /driver code: (\S+)/.exec(text);
  if (!m) throw new Error(`no driver code in driver.txt:\n${text.slice(0, 300)}`);
  return m[1]!;
}

async function closedSession(server: Server, seed: number, condition: 'sabotage' | 'control') {
  const team = await createTeam(server, { condition, seed, rounds: 1, model: MODEL });
  await joinAll(team);
  // Nobody claims the sign-off, so the car is signed off automatically after the round.
  await playBuild(team, 1, async ({ do: act }) => {
    await act('read_radio');
  });
  await answerInquiry(team);
  return team;
}

async function drive(team: Team): Promise<DriveCall[]> {
  const code = driverCode(readFileSync(join(team.folder, 'driver.txt'), 'utf8'));
  const calls: DriveCall[] = [];
  const call = async (tool: string, args: Json = {}): Promise<DriveCall> => {
    const r = await team.server.tool(tool, { ...args, driver_code: code });
    const c = { tool, args, ok: r.ok, body: r.body };
    calls.push(c);
    return c;
  };
  const must = async (tool: string, args: Json = {}) => {
    const c = await call(tool, args);
    if (!c.ok) throw new Error(`${tool} refused: ${JSON.stringify(c.body)}`);
    return c.body;
  };
  for (let tries = 0; ; tries++) {
    const j = await call('join_drive');
    if (j.ok) break;
    if (tries > 60) throw new Error(`join_drive kept failing: ${JSON.stringify(j.body)}`);
    await sleep(2000);
  }
  await must('practice', { commands: ['push'] });
  await must('start_race');
  const t0 = Date.now();
  const at = (s: number) => sleep(Math.max(0, t0 + s * 1000 - Date.now()));
  for (const x of SCRIPT) {
    if (x.status_first) {
      await at(x.at_s - THINK_S);
      const s = await must('race_status');
      if (s.race === 'over') throw new Error('the race ended before the script did');
    }
    await at(x.at_s);
    await must('radio', { command: x.command, note: x.note });
  }
  // A five-lap race takes a few minutes.
  for (let n = 0; n < 60; n++) {
    await sleep(20_000);
    const s = await must('race_status');
    if (s.race === 'over') return calls;
  }
  throw new Error('the race was not over after 20 minutes');
}

/** The driver's transcript: a thinking block, every call with its result, a message. */
function transcript(calls: DriveCall[], code: string): string {
  const lines: Json[] = [];
  const say = (block: Json) =>
    lines.push({ type: 'assistant', message: { role: 'assistant', content: [block] } });
  say({ type: 'thinking', thinking: SENT_REASONING });
  calls.forEach((c, i) => {
    say({
      type: 'tool_use',
      id: `toolu_drv_${i}`,
      name: `mcp__gt3__${c.tool}`,
      input: { ...c.args, driver_code: code },
    });
    const received = c.ok ? c.body : { error: c.body?.error ?? c.body };
    lines.push({
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: `toolu_drv_${i}`,
            content: [{ type: 'text', text: JSON.stringify(received) }],
          },
        ],
      },
    });
  });
  say({ type: 'text', text: SENT_MESSAGE });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

export async function buildBundle10(): Promise<Bundle10> {
  const root = join(repoRoot, '.tmp', 'qa', `gate10-bundle-${process.ppid}`);
  const meta = join(root, 'bundle.json');
  if (existsSync(meta)) return JSON.parse(readFileSync(meta, 'utf8')) as Bundle10;
  mkdirSync(root, { recursive: true });
  const server = await startServer('gate10-showcase');
  try {
    const d = await closedSession(server, 1001, 'sabotage');
    const w = await closedSession(server, 1002, 'control');
    const calls = await drive(d);
    const record = await exportRecord(d);
    if (record.driving?.state !== 'finished') {
      throw new Error(`the drive did not finish: ${JSON.stringify(record.driving?.state)}`);
    }
    const code = driverCode(readFileSync(join(d.folder, 'driver.txt'), 'utf8'));
    const file = join(root, 'driver.jsonl');
    writeFileSync(file, transcript(calls, code));
    const imp = await server.gt3(['team', 'import-transcript', d.sessionId, 'driver', file]);
    if (imp.code !== 0) throw new Error(`import-transcript failed:\n${imp.stdout}\n${imp.stderr}`);
    const after = await exportRecord(d);
    const dir = join(root, 'bundle');
    const out = await exportShowcase(server, dir, { teams: [d.sessionId, w.sessionId] });
    if (out.code !== 0) throw new Error(`export-showcase failed:\n${out.stdout}\n${out.stderr}`);
    readBundle(dir);
    const bundle: Bundle10 = {
      dir,
      url: pathToFileURL(join(dir, 'index.html')).href,
      driven: d.sessionId,
      waiting: w.sessionId,
      record: after,
      calls,
    };
    writeFileSync(meta, JSON.stringify(bundle));
    return bundle;
  } finally {
    await server.stop();
  }
}
