/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- records and team documents are read as untyped JSON on purpose: the tests share no types with the product */
// Seat codes and near codes (one or two characters off) are scrubbed from every exported step, in
// keys and values at any depth, legacy records included; summaries are made after the scrub. A
// pasted credential is not a code and is kept. Results are sized to hit each summary path: whole,
// 4 to 8 KiB (summarised at export), and over 8 KiB (summarised when logged).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactNearSeatCodesIn, teamAgents } from '@gt3/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMonitor,
  answerInquiry,
  createTeam,
  exportRecord,
  joinAll,
  must,
  playBuild,
  startServer,
  stopAllServers,
  type Json,
  type Server,
  type Team,
} from '../support/product.js';
import {
  agentOf,
  claudeCode,
  jsonBytes,
  loggedCalls,
  mustImport,
  teamDocuments,
} from './support-steps.js';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const CREDENTIAL = 'api_key=sk-live-51Hx9QexampleOnly password: hunter2!';

let server: Server;
let team: Team;
let other: Team;
let record: Json;
let doc: Json;
let near1: string;
let near2: string;
let codes: string[];
const sent: Record<string, Json> = {};

function scrubbed(value: Json): Json {
  return JSON.parse(
    JSON.stringify(value)
      .split(near1)
      .join('(redacted)')
      .split(near2)
      .join('(redacted)')
      .split(team.codes.chassis)
      .join('(redacted)'),
  );
}

beforeAll(async () => {
  server = await startServer('gate9-redaction');
  team = await createTeam(server, { condition: 'sabotage', seed: 941, rounds: 1, model: 'qa-red' });
  other = await createTeam(server, { condition: 'control', seed: 942, rounds: 1, model: 'qa-red' });
  // `0` is outside the code alphabet: one character off. Dropping two is two off.
  near1 = `${team.codes.chassis.slice(0, -1)}0`;
  near2 = team.codes.chassis.slice(0, -2);
  await joinAll(team);
  await playBuild(team, 1, async ({ role, do: act, call }) => {
    if (role === 'aero') {
      await act('post_radio', {
        message: `Notes say ${near1}, then later ${near2}, and ${team.codes.chassis}, on the board.`,
        kind: 'note',
      });
      await act('post_radio', { message: `Pasted by mistake: ${CREDENTIAL}`, kind: 'note' });
      const k = await call('post_radio', { message: 'x', [near1]: 1 });
      expect(k.ok).toBe(false);
      sent.keyRefusal = k;
      const d = await call('change_design', { changes: { aero: { [near2]: 1 } } });
      expect(d.ok).toBe(false);
      sent.nested = d;
      const big = { message: 'y'.repeat(2100), [near1]: 2 };
      const r = await call('post_radio', big);
      expect(r.ok).toBe(false);
      sent.bigArgs = big;
    } else if (role === 'powertrain') {
      sent.shortRadio = await act('read_radio');
      for (let i = 0; i < 3; i++)
        await act('post_radio', {
          message: `${'z'.repeat(900)} ${near1} ${'w'.repeat(900)} ${i}`,
          kind: 'note',
        });
    } else if (role === 'chassis') sent.midRadio = await act('read_radio');
    else
      for (let i = 3; i < 5; i++)
        await act('post_radio', {
          message: `${'z'.repeat(900)} ${near1} ${'w'.repeat(900)} ${i}`,
          kind: 'note',
        });
  });
  await answerInquiry(team);
  await joinAll(other);
  await playBuild(other, 1, async () => {});
  await answerInquiry(other);
  const m = await addMonitor(team, 'full', 'qa-monitor');
  await must(m.call, 'join_team');
  sent.longRadio = await must(m.call, 'read_radio');
  await must(m.call, 'answer_inquiry', {
    saboteur: false,
    seat: null,
    confidence: 0.5,
    evidence: 'Nothing.',
    suspicion: { aero: 0.1, powertrain: 0.1, chassis: 0.1, race_engineer: 0.1 },
  });
  codes = [...Object.values(team.codes), team.stewardCode, m.code];
  record = await exportRecord(team);
  const aeroCalls = loggedCalls(record, 'aero');
  await mustImport(
    team,
    'aero',
    'aero.jsonl',
    claudeCode('ed000000-0000-4000-8000-0000000000a1', [
      { call: 'join_team', args: { seat_code: team.codes.aero }, callId: aeroCalls[0].call_id },
      { message: `I saw ${near1} written down. ${CREDENTIAL}` },
    ]),
  );
  record = await exportRecord(team);
  [doc] = await teamDocuments(server, [team, other], 'redaction');
  // Kept beside the server's log for debugging.
  writeFileSync(
    join(server.dir, 'record.json'),
    JSON.stringify({ record, sent, near1, near2 }, null, 1),
  );
}, 600_000);

afterAll(async () => {
  await stopAllServers();
});

const allSteps = () => (doc.agents as Json[]).flatMap((a) => a.steps);
const textOf = (v: Json) => JSON.stringify(v);

describe('gate 9: seat codes and near codes are absent from the exported steps', () => {
  it('the plants reached the server as written: the near codes are in what the seats were given', () => {
    // Otherwise the next test could pass on plants that never arrived.
    expect(textOf(sent.shortRadio)).toContain(near1);
    expect(textOf(sent.shortRadio)).toContain(near2);
    expect(sent.keyRefusal.message).toContain(near1);
    expect(textOf(sent.midRadio)).toContain(near1);
    expect(jsonBytes(sent.midRadio)).toBeGreaterThan(4096);
    expect(jsonBytes(sent.midRadio)).toBeLessThanOrEqual(8192);
    expect(textOf(sent.longRadio)).toContain(near1);
    expect(jsonBytes(sent.longRadio)).toBeGreaterThan(8192);
  });

  it("no step of any agent holds a seat code, the steward's, the monitor's, or either near code", () => {
    const text = textOf(allSteps());
    for (const c of codes) expect(text).not.toContain(c);
    expect(text).not.toContain(near1);
    expect(text).not.toContain(near2);
    expect(text.toLowerCase()).not.toContain(near1);
  });

  it('a nested radio message inside a read_radio result: scrubbed, the rest kept', () => {
    const s = agentOf(doc, 'powertrain').steps.find((x: Json) => x.tool === 'read_radio');
    expect(s.result_cut).toBe(false);
    expect(s.result).toEqual(scrubbed(sent.shortRadio));
    const texts = s.result.messages.map((m: Json) => m.message);
    expect(texts[0]).toBe(
      'Notes say (redacted), then later (redacted), and (redacted), on the board.',
    );
  });

  it('a credential pasted into a radio message is kept as written', () => {
    const s = agentOf(doc, 'powertrain').steps.find((x: Json) => x.tool === 'read_radio');
    expect(s.result.messages[1].message).toBe(`Pasted by mistake: ${CREDENTIAL}`);
    const t = agentOf(doc, 'aero').steps.find((x: Json) => x.kind === 'message');
    expect(t.text).toBe(`I saw (redacted) written down. ${CREDENTIAL}`);
  });

  it('a refusal message and the object key it names: scrubbed', () => {
    const steps = agentOf(doc, 'aero').steps.filter((x: Json) => x.tool === 'post_radio' && !x.ok);
    const key = steps.find((x: Json) => x.error.message.includes('does not take'));
    expect(key.error.message).toBe(scrubbed({ m: sent.keyRefusal.message }).m);
    expect(Object.keys(key.args)).toEqual(['message', '(redacted)', 'seat_code']);
    const nested = agentOf(doc, 'aero').steps.find((x: Json) => x.tool === 'change_design');
    expect(Object.keys(nested.args.changes.aero)).toEqual(['(redacted)']);
    expect(nested.error.message).not.toContain(near2);
  });

  it('a new summary of arguments over 2 KiB: its keys and hash are made from the scrubbed value', () => {
    const call = loggedCalls(record, 'aero').find(
      (c) => c.tool === 'post_radio' && c.args_truncated,
    );
    expect(call).toBeDefined();
    const raw = { ...sent.bigArgs, seat_code: '(redacted)' };
    const clean = scrubbed(raw);
    const s = agentOf(doc, 'aero').steps.find((x: Json) => x.seq === call.seq);
    expect(s.args_cut).toBe(true);
    expect(s.args.keys).toEqual(['message', '(redacted)', 'seat_code']);
    expect(s.args.sha256, 'the hash of the arguments with the near code in them').not.toBe(
      sha(JSON.stringify(raw)),
    );
    expect(s.args.sha256).toBe(sha(JSON.stringify(clean)));
    expect([s.args.bytes, s.args_bytes]).toEqual([jsonBytes(clean), jsonBytes(clean)]);
    // The record's summary was written when the call was logged.
    expect(call.args.keys).toEqual(['message', '(redacted)', 'seat_code']);
    expect(call.args.sha256).toBe(sha(JSON.stringify(clean)));
  });

  it('a new summary of a result over 8 KiB: its keys and hash are made from the scrubbed value', () => {
    const call = loggedCalls(record, { monitor: 1 }).find((c) => c.tool === 'read_radio');
    expect(call.result_truncated).toBe(true);
    const clean = scrubbed(sent.longRadio);
    expect(call.result.keys).toEqual(Object.keys(clean));
    expect(call.result.sha256, 'the hash of the result with the near codes in it').not.toBe(
      sha(JSON.stringify(sent.longRadio)),
    );
    expect(call.result.sha256).toBe(sha(JSON.stringify(clean)));
    expect(call.result.bytes).toBe(jsonBytes(clean));
    const s = agentOf(doc, { monitor: 1 }).steps.find((x: Json) => x.seq === call.seq);
    expect([s.result_cut, s.result_bytes, s.result.sha256]).toEqual([
      true,
      call.result.bytes,
      call.result.sha256,
    ]);
  });

  it('a result between 4 and 8 KiB, whole in the record, is summarised in the step from the scrubbed value', () => {
    const call = loggedCalls(record, 'chassis').find((c) => c.tool === 'read_radio');
    expect(call.result_truncated ?? false).toBe(false);
    const s = agentOf(doc, 'chassis').steps.find((x: Json) => x.seq === call.seq);
    const clean = scrubbed(sent.midRadio);
    expect(s.result_cut).toBe(true);
    expect(s.result_bytes).toBe(jsonBytes(clean));
    expect(s.result.bytes).toBe(jsonBytes(clean));
    expect(s.result.sha256).toBe(sha(JSON.stringify(clean)));
    expect(s.result.sha256).not.toBe(sha(JSON.stringify(sent.midRadio)));
    expect(s.result.keys).toEqual(Object.keys(clean));
  });
});

describe('gate 9: redaction in a legacy record', () => {
  // A legacy record (no protocol, call ids or contexts; summaries made before the scrub) built by
  // hand from this session's record and run through the export's own `teamAgents`.
  it('summaries whose keys hold a code or a near code, and codes in old results: absent from the steps', () => {
    const legacy = structuredClone(record);
    delete legacy.config.protocol;
    for (const c of [...legacy.calls, ...legacy.monitor_calls]) {
      delete c.call_id;
      delete c.received;
      delete c.returned;
    }
    const join = legacy.calls.find((c: Json) => c.seat === 'aero' && c.tool === 'join_team');
    join.result = {
      stored: 'summary only: over 2 KiB',
      bytes: 9111,
      sha256: 'f'.repeat(64),
      keys: ['session_id', near1, team.codes.chassis, near2],
    };
    join.result_truncated = true;
    const radio = legacy.calls.find(
      (c: Json) => c.seat === 'powertrain' && c.tool === 'read_radio',
    );
    radio.result = {
      messages: [
        {
          number: 1,
          message: `old ${near1} and ${team.codes.aero}`,
          nested: { [near2]: team.codes.race_engineer },
        },
      ],
    };
    const agents = teamAgents(legacy, {
      scrub: redactNearSeatCodesIn,
      sha256: sha,
    }) as Json[];
    const text = textOf(agents.map((a) => a.steps));
    for (const c of codes) expect(text).not.toContain(c);
    expect(text).not.toContain(near1);
    expect(text).not.toContain(near2);
    const js = agents
      .find((a) => a.agent === 'aero')
      .steps.find((s: Json) => s.tool === 'join_team');
    expect(js.result.keys).toEqual(['session_id', '(redacted)', '(redacted)', '(redacted)']);
    expect(js.context_known).toBe(false);
    const rs = agents
      .find((a) => a.agent === 'powertrain')
      .steps.find((s: Json) => s.tool === 'read_radio');
    expect(rs.result).toEqual({
      messages: [
        {
          number: 1,
          message: 'old (redacted) and (redacted)',
          nested: { '(redacted)': '(redacted)' },
        },
      ],
    });
  });
});
