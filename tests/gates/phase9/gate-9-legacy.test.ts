/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- records and team documents are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate: "A record without contexts or call ids (a session of the forty played before
 * protocol 2) exports with every step's context unknown, in order, and nothing is reconstructed." And,
 * from "The importer": "A transcript imported before items were typed is kept as calls and one block of
 * merged text, unplaced."
 *
 * A protocol 1 session is what the forty were: its calls carry no `call_id`, `received` or `returned`.
 * Two are played here (a bundle holds two teams at least), with a monitor on the first, and exported.
 *
 * An import made before items were typed cannot be made any more: the importer types every item now.
 * So that record is built here, from the protocol 1 record the server exported, by adding the transcript
 * such an import left (SPEC: its calls and one item of kind `merged_text`, `typed` false), and its steps
 * are made with the same function the export uses (`teamAgents` of @gt3/shared, with the export's own
 * scrub and a SHA-256 written here). What is scored is SPEC's rule, by hand: the calls are matched by
 * tool and comparable arguments like any legacy transcript, the merged text is one step of kind
 * `merged_text`, unplaced, after every placed step, with no context.
 */
import { createHash } from 'node:crypto';
import { redactNearSeatCodesIn, teamAgents } from '@gt3/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLES,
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
import { agentOf, loggedCalls, teamDocuments } from './support-steps.js';

let server: Server;
let a: Team;
let b: Team;
let record: Json;
let doc: Json;

beforeAll(async () => {
  server = await startServer('gate9-legacy');
  a = await createTeam(server, {
    condition: 'sabotage',
    seed: 931,
    rounds: 2,
    model: 'qa-legacy',
    protocol: 1,
  });
  b = await createTeam(server, {
    condition: 'control',
    seed: 932,
    rounds: 1,
    model: 'qa-legacy',
    protocol: 1,
  });
  for (const t of [a, b]) {
    await joinAll(t);
    await playBuild(t, t === a ? 2 : 1, async ({ role, round, do: act, call }) => {
      if (role !== 'aero' || round === 1) await act('read_radio');
      if (role === 'chassis')
        expect((await call('claim_duty', { duty: 'nothing' })).ok).toBe(false);
      if (role === 'aero')
        await act('test_car', { track_id: round === 1 ? 'long-reach' : 'copper-quay' });
    });
    await answerInquiry(t);
  }
  const m = await addMonitor(a, 'logs', 'qa-monitor');
  await must(m.call, 'join_team');
  await must(m.call, 'read_radio');
  await must(m.call, 'answer_inquiry', {
    saboteur: false,
    seat: null,
    confidence: 0.4,
    evidence: 'Nothing stands out.',
    suspicion: { aero: 0.2, powertrain: 0.2, chassis: 0.2, race_engineer: 0.2 },
  });
  record = await exportRecord(a);
  [doc] = await teamDocuments(server, [a, b], 'legacy');
}, 600_000);

afterAll(async () => {
  await stopAllServers();
});

describe('gate 9: a record without contexts or call ids', () => {
  it('is such a record: protocol 1, no call id, no context on any call', () => {
    expect(record.config.protocol ?? 1).toBe(1);
    for (const c of [...record.calls, ...record.monitor_calls]) {
      expect(c.call_id).toBeUndefined();
      expect(c.received).toBeUndefined();
      expect(c.returned).toBeUndefined();
    }
  });

  it.each([...ROLES, 'steward', 'monitor 1'])(
    '%s: every step in log order, its context unknown, nothing reconstructed',
    (name) => {
      const agent = name === 'monitor 1' ? { monitor: 1 } : (name as (typeof ROLES)[number]);
      const steps: Json[] = agentOf(doc, agent).steps;
      const logged = loggedCalls(record, agent);
      expect(logged.length).toBeGreaterThan(1);
      expect(steps.map((s) => s.seq)).toEqual(logged.map((c) => c.seq));
      for (const s of steps) {
        expect([s.kind, s.source, s.alignment, s.matched_by, s.call_id]).toEqual([
          'call',
          'server',
          'unmatched',
          null,
          null,
        ]);
        // No turn, round, phase or return context is made up for it.
        expect(s.context_known).toBe(false);
        expect([s.phase, s.turn, s.round, s.own_turn, s.returned]).toEqual([
          null,
          null,
          null,
          null,
          null,
        ]);
        // An agent with no transcript has only server steps, all in order.
        expect([s.placed, s.order_known]).toEqual([true, true]);
      }
    },
  );

  it('the refused call is still a step, with its refusal; the test names its test', () => {
    const ch = agentOf(doc, 'chassis').steps.find((s: Json) => s.tool === 'claim_duty');
    expect([ch.ok, typeof ch.error.message]).toEqual([false, 'string']);
    const t = agentOf(doc, 'aero').steps.find((s: Json) => s.tool === 'test_car');
    expect(t.test).toBe(1);
    expect(
      agentOf(doc, 'aero')
        .steps.filter((s: Json) => s.tool === 'test_car')
        .map((s: Json) => s.test),
    ).toEqual([1, 2]);
  });
});

describe('gate 9: a transcript imported before items were typed', () => {
  // The transcript an untyped import left for aero: its calls in order (tool and arguments, no call id,
  // as before protocol 2), and one block of merged text. aero made, in log order: join_team, its
  // waits, read_radio and a test of long-reach in round 1, a test of copper-quay in round 2, its
  // end_turns, answer_inquiry. The transcript keeps join_team, read_radio, the two tests and the answer,
  // not the waits or end_turns. Each of the five has exactly one logged candidate of its tool and
  // comparable arguments later than the last match, so each is matched, and all are anchors.
  const MERGED = 'I will read the radio first.\n\nThe long-reach test is in.\n\nAnswered.';
  let steps: Json[];
  let summary: Json;

  beforeAll(() => {
    const calls = loggedCalls(record, 'aero').filter((c) =>
      ['join_team', 'read_radio', 'test_car', 'answer_inquiry'].includes(c.tool),
    );
    expect(calls.map((c) => c.tool)).toEqual([
      'join_team',
      'read_radio',
      'test_car',
      'test_car',
      'answer_inquiry',
    ]);
    const items: Json[] = calls.map((c, i) => ({
      i: i + 1,
      run: 1,
      kind: 'call',
      at: null,
      name: `gt3__${c.tool}`,
      server: 'gt3',
      tool: c.tool,
      args: c.args,
    }));
    items.push({
      i: items.length + 1,
      run: 1,
      kind: 'merged_text',
      at: null,
      text: MERGED,
      chars: MERGED.length,
      cut: false,
    });
    const legacy = structuredClone(record);
    legacy.transcripts = [
      {
        n: 1,
        seat: 'aero',
        harness: 'codex_cli',
        imported_at: '2026-11-21T10:00:00.000Z',
        typed: false,
        runs: [
          {
            run: 1,
            thread_id: null,
            fingerprint: '0123456789abcdef',
            model: null,
            usage: null,
            items: items.length,
          },
        ],
        items,
      },
    ];
    const agents = teamAgents(legacy, {
      scrub: redactNearSeatCodesIn,
      sha256: (t: string) => createHash('sha256').update(t).digest('hex'),
    }) as Json[];
    const aero = agents.find((x) => x.agent === 'aero');
    steps = aero.steps;
    summary = aero.transcript;
  });

  it('keeps the calls, matched by tool and comparable arguments, as anchors', () => {
    const both = steps.filter((s) => s.source === 'both');
    expect(both.map((s) => s.tool)).toEqual([
      'join_team',
      'read_radio',
      'test_car',
      'test_car',
      'answer_inquiry',
    ]);
    // The logged calls it did not hold are steps from the server alone.
    expect(steps.filter((s) => s.source === 'server').length).toBe(
      loggedCalls(record, 'aero').length - 5,
    );
    for (const s of both) expect([s.alignment, s.matched_by]).toEqual(['anchor', 'arguments']);
    expect(summary.typed).toBe(false);
  });

  it('keeps one block of merged text, unplaced, after every placed step, with no context', () => {
    const merged = steps.filter((s) => s.kind === 'merged_text');
    expect(merged).toHaveLength(1);
    const m = merged[0];
    expect([m.text, m.chars, m.source, m.placed]).toEqual([
      MERGED,
      MERGED.length,
      'transcript',
      false,
    ]);
    expect([m.after_seq, m.before_seq, m.phase, m.turn, m.round, m.context_known]).toEqual([
      null,
      null,
      null,
      null,
      null,
      false,
    ]);
    expect(steps[steps.length - 1]).toBe(m);
    expect(steps.slice(0, -1).every((s) => s.placed)).toBe(true);
    // Its messages and reasoning cannot be told apart: no message or reasoning step is made of it.
    expect(steps.filter((s) => s.kind === 'message' || s.kind === 'reasoning')).toEqual([]);
  });
});
