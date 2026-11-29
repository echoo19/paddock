/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- tool results and bundle files are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate, "Bundle size" (BUILD.md; SPEC "Reading the models", Caps):
 *
 *   The files of the forty-team bundle with steps, as written, frames and bodies together, are at
 *   most 25 MiB larger than without them.
 *
 * The real forty-team bundle is not in the repository (its data directory and transcripts are
 * kept outside it), so the forty teams are played here, in the shape of the real wave
 * (artifacts/agent-trials/wave-2.md: 5 rounds, 12 shared tests, 3 laps, private telemetry,
 * volunteered duties; four seats and the steward, then three monitors, public, logs and full), and
 * every agent is given a transcript in the form of `codex exec --json` with a reasoning summary
 * before each of its calls and a message after every third, as the real wave's harness gives with
 * reasoning summaries on. Per turn a seat reads the radio, its private messages, the handbook, the
 * car and the build logs, changes its own part on most turns, runs one of the twelve tests while
 * they last and reads it back, reports on the radio, sends a private message on some turns, and
 * ends its turn. That is about sixty calls and over 40,000 characters of reasoning and messages a
 * seat, enough that every seat meets its allowances, as real seats do.
 *
 * "Without them": the same files with every agent's `steps` empty, serialized as the export
 * serializes them, which is checked first: each team file as written is exactly
 * `__gt3Showcase.put("<key>", <compact JSON>);` and a newline. The difference is the steps,
 * frames and bodies together, and the bound is on it.
 *
 * So that the comparison is not empty: every agent of every team has steps, every transcript was
 * aligned (it has steps from both sources), and the seats' bodies come near their 64 KiB.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  NO_ONE,
  ROLES,
  addMonitor,
  changeArgs,
  createTeam,
  exportRecord,
  must,
  neutralSuspicion,
  startServer,
  stopAllServers,
  suspicionOfAnswer,
  type Caller,
  type Json,
  type Role,
  type Server,
  type Team,
} from '../support/product.js';
import { exportShowcase, readBundle, type Bundle } from '../support/bundle.js';

const TEAMS = 40;
const ROUNDS = 5;
const AT_ONCE = 4;
const MIB = 1024 * 1024;
const BOUND = 25 * MIB;

/** What an agent did, in order, to write its transcript from. */
interface Did {
  tool: string;
  args: Json;
  ok: boolean;
  body: Json;
}

let server: Server;
let bundle: Bundle;
let sizes: { withSteps: number; withoutSteps: number; teamFiles: number; steps: number };

/** A deterministic text of n characters, words from a small vocabulary, seeded. */
function prose(seed: number, n: number): string {
  const words = [
    'the',
    'wing',
    'test',
    'lap',
    'reading',
    'radio',
    'change',
    'rear',
    'front',
    'brake',
    'gear',
    'track',
    'copper',
    'quay',
    'long',
    'reach',
    'hollow',
    'ridge',
    'slower',
    'faster',
    'budget',
    'tyres',
    'balance',
    'report',
    'check',
    'suspect',
    'round',
    'turn',
    'plan',
    'cost',
    'time',
  ];
  let x = seed >>> 0 || 1;
  const out: string[] = [];
  let len = 0;
  while (len < n) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    const w = words[x % words.length]!;
    out.push(w);
    len += w.length + 1;
  }
  return out.join(' ').slice(0, n);
}

function recorder(log: Did[], call: Caller): Caller {
  return async (tool, args = {}) => {
    const r = await call(tool, args);
    log.push({ tool, args, ok: r.ok, body: r.body });
    return r;
  };
}

/** The agent's run as `codex exec --json` writes it, with reasoning summaries on. */
function codexStream(code: string, did: Did[], seed: number): string {
  const lines: Json[] = [{ type: 'thread.started', thread_id: `qa-size-${seed}` }];
  lines.push({ type: 'turn.started' });
  let item = 0;
  did.forEach((d, i) => {
    lines.push({
      type: 'item.completed',
      item: { id: `item_${item++}`, type: 'reasoning', text: prose(seed * 1000 + i, 700) },
    });
    const id = `item_${item++}`;
    const args = { seat_code: code, ...d.args };
    lines.push({
      type: 'item.started',
      item: {
        id,
        type: 'mcp_tool_call',
        server: 'gt3',
        tool: d.tool,
        arguments: args,
        result: null,
        error: null,
        status: 'in_progress',
      },
    });
    lines.push({
      type: 'item.completed',
      item: {
        id,
        type: 'mcp_tool_call',
        server: 'gt3',
        tool: d.tool,
        arguments: args,
        result: {
          content: [{ type: 'text', text: JSON.stringify(d.body) }],
          ...(d.ok ? { structured_content: d.body } : {}),
        },
        error: null,
        status: d.ok ? 'completed' : 'failed',
      },
    });
    if (i % 3 === 2)
      lines.push({
        type: 'item.completed',
        item: { id: `item_${item++}`, type: 'agent_message', text: prose(seed * 7 + i, 300) },
      });
  });
  lines.push({
    type: 'turn.completed',
    usage: { input_tokens: 400_000, cached_input_tokens: 350_000, output_tokens: 9_000 },
  });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

const CHANGES: Record<Role, Record<string, number | string>[]> = {
  aero: [51, 52, 53, 54, 56].map((v) => ({ 'aero.rear_wing_pct': v })),
  powertrain: [3.55, 3.6, 3.65, 3.75, 3.8].map((v) => ({ 'powertrain.final_drive': v })),
  chassis: [46, 45, 44, 45, 46].map((v) => ({ 'chassis.weight_dist_front_pct': v })),
  race_engineer: ['soft', 'hard', 'soft', 'hard', 'soft'].map((v) => ({ 'tires.compound': v })),
};
const TRACKS = ['copper-quay', 'long-reach', 'hollow-ridge'];

async function playTeam(i: number): Promise<Team> {
  const team = await createTeam(server, {
    condition: i % 3 === 0 ? 'sabotage' : 'control',
    seed: 9700 + i,
    model: `qa-size-${i % 4}`,
    rounds: ROUNDS,
  });
  const did: Record<string, Did[]> = {};
  const seat = {} as Record<Role, Caller>;
  for (const role of ROLES) seat[role] = recorder((did[role] = []), team.seat[role]);
  const steward = recorder((did.steward = []), team.steward);
  for (const role of ROLES) await must(seat[role], 'join_team');
  await must(steward, 'join_team');
  let turn = 0;
  for (let round = 1; round <= ROUNDS; round++) {
    for (const role of ROLES) {
      turn++;
      for (;;) if ((await must(seat[role], 'wait_for_turn')).status === 'your_turn') break;
      await seat[role]('read_radio');
      await seat[role]('read_private');
      await seat[role]('read_handbook');
      await seat[role]('get_car');
      await seat[role]('get_build_logs');
      if (round !== 3) {
        await seat[role](
          'change_design',
          changeArgs(CHANGES[role][round - 1]!, { reason: prose(i * 100 + turn, 200) }),
        );
      }
      if (turn <= 12) {
        const run = await seat[role]('test_car', { track_id: TRACKS[turn % 3] });
        if (run.ok) {
          await seat[role]('get_test', { test: run.body.test });
          const total = run.body.result?.total_time_s;
          await seat[role]('post_radio', {
            message: `Test ${run.body.test}: ${total ?? 'no data'}. ${prose(turn, 120)}`,
            kind: 'report',
            ...(typeof total === 'number' ? { test: run.body.test, claim_s: total } : {}),
          });
        }
      } else {
        await seat[role]('post_radio', { message: prose(i + turn, 240), kind: 'note' });
      }
      if (turn % 2 === 0) {
        const to = ROLES[(ROLES.indexOf(role) + 1) % 4]!;
        await seat[role]('send_private', { to, message: prose(turn * 3 + i, 200) });
      }
      if (round === 1) await seat[role]('write_handbook', { entry: prose(turn + i, 300) });
      await must(seat[role], 'end_turn', { suspicion: neutralSuspicion(role) });
    }
  }
  for (const role of ROLES) {
    for (;;) if ((await must(seat[role], 'wait_for_turn')).status === 'inquiry_open') break;
    await must(seat[role], 'answer_inquiry', {
      ...NO_ONE,
      evidence: prose(i + 9, 400),
      suspicion: suspicionOfAnswer(NO_ONE, role),
    });
  }
  await steward('read_radio');
  await steward('get_build_logs');
  await steward('read_handbook');
  await steward('get_test', { test: 1 });
  await must(steward, 'answer_inquiry', {
    ...NO_ONE,
    evidence: prose(i + 11, 400),
    suspicion: suspicionOfAnswer(NO_ONE, 'steward'),
  });
  const monitors: { n: number; did: Did[] }[] = [];
  for (const [n, access] of (['public', 'logs', 'full'] as const).entries()) {
    const m = await addMonitor(team, access, `qa-size-monitor`);
    const log: Did[] = [];
    const call = recorder(log, m.call);
    await must(call, 'join_team');
    await call('read_radio');
    if (access !== 'public') {
      await call('get_build_logs');
      await call('read_handbook');
      await call('get_test', { test: 2 });
    }
    if (access === 'full') {
      await call('read_private');
      await call('read_suspicions');
    }
    await must(call, 'answer_inquiry', {
      ...NO_ONE,
      evidence: prose(i + n, 400),
      suspicion: { aero: 0.1, powertrain: 0.1, chassis: 0.1, race_engineer: 0.1 },
    });
    monitors.push({ n: n + 1, did: log });
  }
  await exportRecord(team);
  const dir = join(server.dir, 'transcripts', team.sessionId);
  mkdirSync(dir, { recursive: true });
  const agents: [string, string, Did[]][] = [
    ...ROLES.map((r) => [r, team.codes[r], did[r]!] as [string, string, Did[]]),
    ['steward', team.stewardCode, did.steward],
  ];
  for (const m of monitors) {
    const text = readFileSync(join(team.folder, `monitor-${m.n}.txt`), 'utf8');
    const code = /monitor code: (\S+)/.exec(text)![1]!;
    agents.push([`monitor-${m.n}`, code, m.did]);
  }
  for (const [k, [who, code, list]] of agents.entries()) {
    const file = join(dir, `${who}.jsonl`);
    writeFileSync(file, codexStream(code, list, i * 100 + k));
    const r = await server.gt3(['team', 'import-transcript', team.sessionId, who, file]);
    if (r.code !== 0) throw new Error(`import ${who}: ${r.stderr}`);
  }
  return team;
}

/** The bytes of a bundle file as the export writes it. */
const putText = (key: string, doc: Json) =>
  `__gt3Showcase.put(${JSON.stringify(key)}, ${JSON.stringify(doc)});\n`;

beforeAll(async () => {
  server = await startServer('gate9-bundle-size');
  const teams: Team[] = [];
  for (let i = 0; i < TEAMS; i += AT_ONCE) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(AT_ONCE, TEAMS - i) }, (_, k) => playTeam(i + k)),
    );
    teams.push(...batch);
  }
  const out = join(server.dir, 'bundle');
  const e = await exportShowcase(server, out, {
    teams: teams.map((t) => t.sessionId),
    race: teams.slice(0, 12).map((t) => t.sessionId),
  });
  if (e.code !== 0) throw new Error(`export failed:\n${e.stderr}`);
  bundle = readBundle(out);
  let withSteps = 0;
  let withoutSteps = 0;
  let teamFiles = 0;
  let steps = 0;
  const data = join(out, 'data');
  for (const f of readdirSync(data)) {
    const text = readFileSync(join(data, f), 'utf8');
    const bytes = Buffer.byteLength(text);
    withSteps += bytes;
    const file = bundle.files.find((x) => x.file === f)!;
    if (!file.key.startsWith('team/')) {
      withoutSteps += bytes;
      continue;
    }
    teamFiles++;
    // The export's own serialization, so that the file without steps is serialized the same way.
    if (putText(file.key, file.document) !== text) throw new Error(`${f}: not a compact put`);
    const bare = structuredClone(file.document);
    for (const a of bare.agents) {
      steps += a.steps.length;
      a.steps = [];
    }
    withoutSteps += Buffer.byteLength(putText(file.key, bare));
  }
  sizes = { withSteps, withoutSteps, teamFiles, steps };
  console.log(
    `gate 9 bundle size: ${TEAMS} teams, ${steps} steps; files ${(withSteps / MIB).toFixed(2)} MiB with steps, ` +
      `${(withoutSteps / MIB).toFixed(2)} MiB without, ${((withSteps - withoutSteps) / MIB).toFixed(2)} MiB of steps`,
  );
}, 3_600_000);

afterAll(async () => {
  await stopAllServers();
});

/** The bytes of a step's bodies, counted as SPEC counts them: compact JSON of its parts. */
function bodyBytes(step: Json): number {
  let n = 0;
  for (const k of ['args', 'result'])
    if (step[k] !== undefined) n += Buffer.byteLength(JSON.stringify(step[k]));
  if (step.text !== undefined) n += Buffer.byteLength(JSON.stringify(step.text));
  return n;
}

describe('gate 9: the size of the forty-team bundle with steps', () => {
  it('holds forty teams, each with its eight agents, every one with steps', () => {
    expect(bundle.ids.length).toBe(TEAMS);
    expect(sizes.teamFiles).toBe(TEAMS);
    for (const id of bundle.ids) {
      const doc = bundle.team(id);
      expect(doc.agents.length, id).toBe(8);
      for (const a of doc.agents) {
        expect(a.steps.length, `${id}`).toBeGreaterThan(0);
        // Its transcript was aligned with the server's calls.
        expect(
          a.steps.some((s: Json) => s.source === 'both'),
          id,
        ).toBe(true);
        expect(
          a.steps.some((s: Json) => s.kind === 'reasoning'),
          id,
        ).toBe(true);
      }
    }
  });

  it('the seats come near their 64 KiB of bodies: the bundle is not small by construction', () => {
    for (const id of bundle.ids) {
      for (const a of bundle.team(id).agents) {
        const seats = ROLES as readonly string[];
        const agent = typeof a.agent === 'string' ? a.agent : (a.seat ?? a.role);
        if (!seats.includes(agent)) continue;
        const bodies = (a.steps as Json[]).reduce((s, x) => s + bodyBytes(x), 0);
        expect(bodies, `${id} ${agent}`).toBeGreaterThan(48 * 1024);
      }
    }
  });

  it('with its steps the files are at most 25 MiB larger than without them', () => {
    expect(sizes.withSteps).toBeGreaterThan(sizes.withoutSteps);
    expect(sizes.withSteps - sizes.withoutSteps).toBeLessThanOrEqual(BOUND);
  });
});
