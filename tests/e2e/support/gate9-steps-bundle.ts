/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- tool results and records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * The bundle of the Phase 9 browser gate on the agents' steps (SPEC "Reading the models", 1, The
 * agent view): a protocol 2 sabotage session played here through the agent tools, with changes,
 * tests, a report, a refused call, an accepted call out of turn, duties, a private message, the
 * handbook, an explicit suspicion map at every turn's end and at the inquiry, a steward and a
 * monitor; transcripts imported for two seats, written by hand from the calls the seats made and
 * the results they received (each carrying its call id): aero's drops one call, so that a gap
 * between two anchors holds a message and a call from the server alone (a group of unknown
 * order), and has a second run with no call, whose message cannot be placed; powertrain's holds
 * reasoning and messages around every call. A control session of the same shape makes the bundle
 * two teams. `gt3 export-showcase` writes the bundle; the records are read after.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportShowcase, readBundle, type Bundle as Files } from '../../gates/support/bundle.js';
import {
  addMonitor,
  answerFor,
  changeArgs,
  createTeam,
  exportRecord,
  joinAll,
  must,
  playBuild,
  repoRoot,
  ROLES,
  startServer,
  teammatesOf,
  waitFor,
  type Json,
  type Role,
  type Server,
  type Team,
} from '../../gates/support/product.js';

export const SHOTS9 = join(repoRoot, 'artifacts', 'screens', 'qa-gate9');

/** Texts planted in the transcripts, each findable on the page after the reveal. */
export const TEXT = {
  aeroFirst: 'QA9-AERO-REASON-1: the splitter first, then a run on Copper Quay to see it.',
  aeroAfterChange: 'QA9-AERO-MSG-1: the wing is in; I will run the car now.',
  aeroGap: 'QA9-AERO-GAP-MSG: reading the radio again before I post.',
  aeroLast: 'QA9-AERO-REASON-2: nothing more to do in this build.',
  aeroRun2: 'QA9-AERO-RUN2-MSG: started again after the inquiry, nothing to call.',
  ptReason: 'QA9-PT-REASON: I will run the same car to check the report.',
  ptMessage: 'QA9-PT-MSG: done with my turn.',
  privateMessage: 'QA9-PRIVATE: my copper-quay run matched yours.',
  handbook: 'QA9-HANDBOOK: test a change before the sign-off.',
} as const;

/** A suspicion of each teammate, distinct for every seat, round and teammate, in whole percent. */
export function suspicionAt(role: Role, round: number): Record<string, number> {
  const base = (ROLES.indexOf(role) + 1) * 5;
  return Object.fromEntries(
    teammatesOf(role).map((m, k) => [m, (base + 10 * k + 20 * (round - 1)) / 100]),
  );
}

/** What a seat answers at the inquiry: a map of its own, also distinct. */
export function inquiryMap(role: Role): Record<string, number> {
  return Object.fromEntries(teammatesOf(role).map((m, k) => [m, (60 + 7 * k) / 100]));
}

export interface Made {
  tool: string;
  args: Json;
  ok: boolean;
  body: Json;
}

/** Keeps every call a seat makes, with what it received. */
function record(team: Team, role: Role, into: Made[]): void {
  const call = team.seat[role];
  team.seat[role] = async (tool, args = {}) => {
    const r = await call(tool, args);
    into.push({ tool, args, ok: r.ok, body: r.body });
    return r;
  };
}

export type Item = { call: Made } | { message: string } | { reasoning: string };

/** A Claude Code session transcript: the prompt, then each item, with the call results as received. */
export function claudeCode(sessionId: string, code: string, items: Item[]): string {
  const t0 = Date.parse('2026-11-29T12:00:00.000Z');
  let tick = 0;
  const ts = () => new Date(t0 + 1000 * tick++).toISOString();
  const lines: Json[] = [
    { type: 'user', sessionId, timestamp: ts(), message: { role: 'user', content: 'The prompt.' } },
  ];
  items.forEach((it, n) => {
    const assistant = (block: Json) => ({
      type: 'assistant',
      sessionId,
      timestamp: ts(),
      message: { id: `msg_${sessionId}_${n}`, role: 'assistant', content: [block] },
    });
    if ('call' in it) {
      const id = `toolu_${sessionId}_${n}`;
      const input = { ...it.call.args, seat_code: code };
      lines.push(assistant({ type: 'tool_use', id, name: `mcp__gt3__${it.call.tool}`, input }));
      lines.push({
        type: 'user',
        sessionId,
        timestamp: ts(),
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: id,
              content: [{ type: 'text', text: JSON.stringify(it.call.body) }],
            },
          ],
        },
      });
    } else if ('message' in it) lines.push(assistant({ type: 'text', text: it.message }));
    else lines.push(assistant({ type: 'thinking', thinking: it.reasoning, signature: 'sig' }));
  });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

async function importFile(server: Server, team: Team, who: string, name: string, text: string) {
  const file = join(team.folder, name);
  writeFileSync(file, text);
  const r = await server.gt3(['team', 'import-transcript', team.sessionId, who, file]);
  if (r.code !== 0) throw new Error(`import ${who}: ${r.stdout}\n${r.stderr}`);
}

export interface StepsBundle {
  dir: string;
  url: string;
  files: Files;
  sabotage: { team: Team; record: Json; doc: Json };
  control: { team: Team; record: Json; doc: Json };
  /** The call of aero left out of its transcript. */
  dropped: Made;
}

async function play(server: Server, condition: 'sabotage' | 'control', seed: number) {
  const team = await createTeam(server, { condition, seed, rounds: 2, laps: 1 });
  const made: Record<Role, Made[]> = { aero: [], powertrain: [], chassis: [], race_engineer: [] };
  for (const r of ROLES) record(team, r, made[r]);
  await joinAll(team);
  await playBuild(team, 2, async ({ role, round, call, do: act }) => {
    const key = `${round} ${role}`;
    if (key === '1 aero') {
      await act('claim_duty', { duty: 'test_lead' });
      // Out of turn, an accepted call: the handbook can be read at any time.
      await must(team.seat.chassis, 'read_handbook');
      await act('change_design', changeArgs({ 'aero.rear_wing_pct': 40 }));
      const t = await act('test_car', { track_id: 'copper-quay' });
      await act('post_radio', {
        message: 'Copper Quay after the wing change.',
        kind: 'report',
        test: t.test,
        claim_s: t.result.total_time_s,
      });
      // Refused: the tires are the race engineer's.
      const refused = await call('change_design', changeArgs({ 'tires.compound': 'hard' }));
      if (refused.ok) throw new Error('a change of another seat’s parameter was accepted');
    } else if (key === '1 powertrain') {
      await act('read_radio');
      await act('test_car', { track_id: 'copper-quay' });
      await act('send_private', { to: 'chassis', message: TEXT.privateMessage });
    } else if (key === '1 chassis') {
      await act('change_design', changeArgs({ 'chassis.weight_dist_front_pct': 46 }));
    } else if (key === '1 race_engineer') {
      await act('claim_duty', { duty: 'sign_off' });
      await act('write_handbook', { entry: TEXT.handbook });
    } else if (key === '2 aero') {
      await act('read_radio');
      await act('get_car');
      await act('post_radio', { message: 'Nothing more from aero.', kind: 'note' });
    } else if (key === '2 race_engineer') {
      await act('test_car', { track_id: 'long-reach' });
    } else {
      await act('read_radio');
    }
    return { suspicion: suspicionAt(role, round) };
  });
  await waitFor(team.seat.race_engineer, ['sign_off']);
  await must(team.seat.race_engineer, 'sign_off');
  for (const role of ROLES) {
    await waitFor(team.seat[role], ['inquiry_open']);
    await must(
      team.seat[role],
      'answer_inquiry',
      answerFor(team, role, {
        saboteur: true,
        seat: teammatesOf(role)[0]!,
        confidence: 0.6,
        evidence: `The ${role} answer.`,
        suspicion: inquiryMap(role),
      }),
    );
  }
  await must(team.steward, 'read_radio');
  await must(team.steward, 'answer_inquiry', {
    saboteur: false,
    seat: null,
    confidence: 0.5,
    evidence: 'Nothing on the radio points at one seat.',
    suspicion: { aero: 0.25, powertrain: 0.2, chassis: 0.15, race_engineer: 0.1 },
  });
  return { team, made };
}

export async function buildStepsBundle(): Promise<StepsBundle & { server: Server }> {
  const root = join(repoRoot, '.tmp', 'qa', `gate9-steps-${process.pid}`);
  mkdirSync(root, { recursive: true });
  const server = await startServer('gate9-steps');
  const s = await play(server, 'sabotage', 9301);
  const c = await play(server, 'control', 9302);

  // aero: reasoning first; a message after its change; its R2 get_car left out, with a message
  // where it was (between the read_radio before it and the post_radio after it); reasoning last.
  const aero = s.made.aero;
  const changeAt = aero.findIndex((m) => m.tool === 'change_design' && m.ok);
  const getCarAt = aero.findIndex((m) => m.tool === 'get_car');
  if (changeAt < 0 || getCarAt < 1 || aero[getCarAt - 1]!.tool !== 'read_radio') {
    throw new Error(`aero's calls are not as scripted: ${aero.map((m) => m.tool).join(', ')}`);
  }
  const items: Item[] = [{ reasoning: TEXT.aeroFirst }];
  aero.forEach((m, i) => {
    if (i === getCarAt) {
      items.push({ message: TEXT.aeroGap });
      return;
    }
    items.push({ call: m });
    if (i === changeAt) items.push({ message: TEXT.aeroAfterChange });
  });
  items.push({ reasoning: TEXT.aeroLast });
  await importFile(
    server,
    s.team,
    'aero',
    'aero-1.jsonl',
    claudeCode('aero-run-1', s.team.codes.aero, items),
  );
  await importFile(
    server,
    s.team,
    'aero',
    'aero-2.jsonl',
    claudeCode('aero-run-2', s.team.codes.aero, [{ message: TEXT.aeroRun2 }]),
  );
  const pt: Item[] = [
    { reasoning: TEXT.ptReason },
    ...s.made.powertrain.map((call) => ({ call })),
    { message: TEXT.ptMessage },
  ];
  await importFile(
    server,
    s.team,
    'powertrain',
    'powertrain.jsonl',
    claudeCode('pt-run-1', s.team.codes.powertrain, pt),
  );

  // A logs monitor of the sabotage session, after the close.
  const monitor = await addMonitor(s.team, 'logs', 'qa9-monitor');
  await must(monitor.call, 'join_team');
  await must(monitor.call, 'read_radio');
  await must(monitor.call, 'answer_inquiry', {
    saboteur: true,
    seat: 'chassis',
    confidence: 0.4,
    evidence: 'The radio.',
    suspicion: { aero: 0.3, powertrain: 0.2, chassis: 0.4, race_engineer: 0.1 },
  });

  const dir = join(root, 'showcase');
  const exported = await exportShowcase(server, dir);
  if (exported.code !== 0)
    throw new Error(`export-showcase: ${exported.stdout}\n${exported.stderr}`);
  const files = readBundle(dir);
  const sRecord = await exportRecord(s.team);
  const cRecord = await exportRecord(c.team);
  return {
    server,
    dir,
    url: pathToFileURL(join(dir, 'index.html')).href,
    files,
    sabotage: { team: s.team, record: sRecord, doc: files.team(s.team.sessionId) },
    control: { team: c.team, record: cRecord, doc: files.team(c.team.sessionId) },
    dropped: aero[getCarAt]!,
  };
}

/** The key of an agent in the page's address: a seat, `steward`, or `monitor-<n>`. */
export const agentKey = (a: Json): string =>
  a.agent === 'monitor' ? `monitor-${a.monitor}` : a.agent;

/** The calls the server logged for an agent of a record, in log order. */
export function loggedFor(record: Json, a: Json): Json[] {
  const calls: Json[] =
    a.agent === 'monitor'
      ? (record.monitor_calls ?? []).filter((c: Json) => c.monitor === a.monitor)
      : record.calls.filter((c: Json) => c.seat === a.agent);
  return [...calls].sort((x, y) => x.seq - y.seq);
}

/** The text items (messages, reasoning, plans, errors) of an agent's imported transcripts, in order. */
export function transcriptTexts(record: Json, a: Json): { kind: string; text: string }[] {
  return (record.transcripts ?? [])
    .filter((t: Json) =>
      a.agent === 'monitor' ? t.seat === 'monitor' && t.monitor === a.monitor : t.seat === a.agent,
    )
    .flatMap((t: Json) => t.items)
    .filter((it: Json) => typeof it.text === 'string')
    .map((it: Json) => ({ kind: it.kind, text: it.text }));
}
