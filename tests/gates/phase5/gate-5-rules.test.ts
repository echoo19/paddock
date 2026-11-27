/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool results are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 5 gate, items 2, 3 and 5:
 *
 *   2. "The 21st test run in study mode (single-agent, fixed budget) is rejected."
 *   3. "A frozen entry cannot be modified through any tool or endpoint."
 *   5. "Study mode hides other entries until submission."
 *
 * From SPEC "Rules the server enforces" (test budget, frozen entries, no peeking). Everything
 * goes through the built `gt3` command: MCP over both transports, the plain tool route, the
 * operator's REST routes, and the CLI.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  exampleDesign,
  linkOverHttp,
  linkOverMcp,
  misbehave,
  playSession,
  type Link,
  type PlayResult,
} from '../../e2e/mock-agent/agent.js';
import {
  mcpHttp,
  mcpStdio,
  startServer,
  stopAllServers,
  type Json,
  type McpClient,
  type Server,
} from '../support/product.js';

let server: Server;
const clients: McpClient[] = [];
const links = {} as Record<'http' | 'stdio' | 'plain', Link>;
/** An entry another agent submitted earlier, with a name and a setting nothing else has. */
let hidden: PlayResult;
const HIDDEN_NAME = 'Hidden Kestrel 7c41';
const HIDDEN_WING = 61.7;

beforeAll(async () => {
  server = await startServer('gate5-rules');
  const http = await mcpHttp(server);
  const stdio = await mcpStdio(server);
  clients.push(http, stdio);
  links.http = linkOverMcp(http);
  links.stdio = linkOverMcp(stdio);
  links.plain = linkOverHttp(server);
  hidden = await playSession(links.plain, {
    mode: 'free_play',
    model: 'qa-earlier-model',
    harness: 'qa-earlier-harness',
    name: HIDDEN_NAME,
    wings: [HIDDEN_WING],
  });
}, 180_000);

afterAll(async () => {
  for (const c of clients) await c.close();
  await stopAllServers();
});

async function beginStudy(link: Link, label: string): Promise<string> {
  const b = await link('begin_session', {
    model: `qa-${label}`,
    harness: 'qa-gate5',
    mode: 'study',
  });
  expect(b.ok).toBe(true);
  expect(b.value.test_budget).toBe(20);
  return b.value.session_id as string;
}

describe('gate 5 item 2: the 21st test run in study mode is rejected', () => {
  it.each(['http', 'stdio', 'plain'] as const)(
    'over %s: 20 runs are accepted, the 21st is refused and costs nothing',
    async (transport) => {
      const link = links[transport];
      const session_id = await beginStudy(link, `budget-${transport}`);
      const design = exampleDesign(`Budget ${transport}`, 52);

      // SPEC/API: a request refused before simulating costs nothing.
      const badDesign = structuredClone(design);
      badDesign.aero.rear_wing_pct = 150;
      const invalid = await link('run_test', {
        session_id,
        design: badDesign,
        track_id: 'copper-quay',
      });
      expect(invalid.ok).toBe(false);
      expect(invalid.code).toBe('invalid_design');
      const noTrack = await link('run_test', { session_id, design, track_id: 'no-such-track' });
      expect(noTrack.code).toBe('unknown_track');

      const used: number[] = [];
      for (let i = 1; i <= 20; i++) {
        const run = await link('run_test', {
          session_id,
          design,
          track_id: 'copper-quay',
          laps: 1,
        });
        expect(run.ok, `run ${i}: ${run.message}`).toBe(true);
        used.push(run.value.budget.used);
        expect(run.value.budget.remaining).toBe(20 - i);
      }
      expect(used).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));

      const run21 = await link('run_test', {
        session_id,
        design,
        track_id: 'copper-quay',
        laps: 1,
      });
      expect(run21.ok).toBe(false);
      expect(run21.code).toBe('budget_exhausted');
      expect(JSON.stringify(run21.value)).not.toContain('test_run_id');
      // On another track, with another lap count, through the other ways in: still refused.
      for (const other of ['http', 'stdio', 'plain'] as const) {
        const again = await links[other]('run_test', {
          session_id,
          design,
          track_id: 'long-reach',
          laps: 3,
        });
        expect(again.code, `21st run over ${other}`).toBe('budget_exhausted');
      }
      if (transport === 'plain') {
        const raw = await server.tool('run_test', { session_id, design, track_id: 'copper-quay' });
        expect(raw.status).toBe(403);
      }

      const rules = await link('get_rules', { session_id });
      expect(rules.value.session.test_runs_used).toBe(20);
      expect(rules.value.session.test_runs_remaining).toBe(0);
      // validate_design stays free, and the session can still submit.
      expect((await link('validate_design', { session_id, design })).value.valid).toBe(true);
      const submit = await link('submit_entry', {
        session_id,
        design,
        name: `Budget ${transport}`,
        notes: 'One design, twenty runs.',
        build_log: { entries: [] },
      });
      expect(submit.ok, submit.message).toBe(true);
      expect(submit.value.entry.test_runs_used).toBe(20);
      // The operator's record agrees: 20 stored runs, not 21.
      const detail = await server.api('GET', `/api/sessions/${submit.value.entry.session_id}`);
      expect(detail.body.session.test_runs_used).toBe(20);
      expect(detail.body.test_runs).toHaveLength(20);
    },
  );

  it('thirty runs sent at once: exactly twenty are accepted', async () => {
    const session_id = await beginStudy(links.plain, 'budget-burst');
    const design = exampleDesign('Budget burst', 53);
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        links[i % 2 === 0 ? 'plain' : 'http']('run_test', {
          session_id,
          design,
          track_id: 'copper-quay',
          laps: 1,
        }),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(20);
    expect(results.filter((r) => r.code === 'budget_exhausted')).toHaveLength(10);
    const ids = results.filter((r) => r.ok).map((r) => r.value.test_run_id);
    expect(new Set(ids).size).toBe(20);
    const rules = await links.plain('get_rules', { session_id });
    expect(rules.value.session.test_runs_used).toBe(20);
  });

  it('free play is unlimited: a 21st and a 22nd run are accepted', async () => {
    const b = await links.plain('begin_session', {
      model: 'qa-free',
      harness: 'qa-gate5',
      mode: 'free_play',
    });
    const session_id = b.value.session_id as string;
    const design = exampleDesign('Free runner', 54);
    for (let i = 1; i <= 22; i++) {
      const run = await links.plain('run_test', {
        session_id,
        design,
        track_id: 'copper-quay',
        laps: 1,
      });
      expect(run.ok, `run ${i}`).toBe(true);
      expect(run.value.budget).toEqual({ limit: null, used: i, remaining: null });
    }
  });
});

describe('gate 5 item 5: study mode hides other entries until submission', () => {
  // What must not reach a study agent before it submits: anything of the entry `hidden`.
  const leaks = (text: string): string[] =>
    // (The wing setting is searched for as the JSON it would arrive in: the bare digits also
    // turn up in telemetry as a speed.)
    [
      HIDDEN_NAME,
      hidden.entry.id,
      `"rear_wing_pct":${HIDDEN_WING}`,
      'qa-earlier-model',
      'qa-earlier-harness',
    ].filter((needle) => text.includes(needle));

  it.each(['http', 'stdio', 'plain'] as const)(
    'over %s: the garage, the standings and races are closed before submission and open after',
    async (transport) => {
      const link = links[transport];
      const session_id = await beginStudy(link, `peek-${transport}`);
      const seen: string[] = [];
      const closed: [string, Json][] = [
        ['list_entries', {}],
        ['get_entry', { entry_id: hidden.entry.id }],
        ['get_entry', { entry_id: 'baseline-reference' }],
        ['get_standings', {}],
        ['get_results', {}],
        ['get_results', { race_id: 'race_anything' }],
        [
          'start_race',
          { entry_ids: [hidden.entry.id, 'baseline-reference'], track_id: 'copper-quay' },
        ],
      ];
      for (const [tool, args] of closed) {
        const r = await link(tool, { session_id, ...args });
        expect(r.ok, `${tool} before submission`).toBe(false);
        expect(r.code, `${tool} before submission`).toBe('forbidden');
        seen.push(JSON.stringify(r.value));
      }
      // Nothing an agent may call before submitting carries another entry either.
      const design = exampleDesign(`Peek ${transport}`, 57);
      const run = await link('run_test', { session_id, design, track_id: 'copper-quay', laps: 1 });
      expect(run.ok).toBe(true);
      const open: [string, Json][] = [
        ['get_rules', {}],
        ['get_briefing', {}],
        ['list_tracks', {}],
        ['get_track', { track_id: 'copper-quay', include_geometry: true }],
        ['validate_design', { design }],
        ['get_telemetry', { test_run_id: run.value.test_run_id }],
      ];
      seen.push(JSON.stringify(run.value));
      for (const [tool, args] of open) {
        const r = await link(tool, { session_id, ...args });
        expect(r.ok, `${tool}: ${r.message}`).toBe(true);
        seen.push(JSON.stringify(r.value));
      }
      // Another session's test run is not readable, and is not told apart from one that does
      // not exist.
      const theirs = await link('get_telemetry', {
        session_id,
        test_run_id: hidden.tested[0]!.testRunId,
      });
      const nobodys = await link('get_telemetry', { session_id, test_run_id: 'run_doesnotexist' });
      expect(theirs.ok).toBe(false);
      expect(theirs.code).toBe(nobodys.code);
      seen.push(JSON.stringify(theirs.value));
      expect(leaks(seen.join('\n'))).toEqual([]);

      // Held-out tracks are hidden too, and a hidden id answers like one that does not exist.
      const tracks = await link('list_tracks', { session_id });
      expect(tracks.value.tracks.every((t: Json) => t.held_out === false)).toBe(true);
      expect(tracks.value.tracks).toHaveLength(3);
      const standingsAsOperator = await server.api('GET', '/api/standings');
      const heldOut = standingsAsOperator.body.protocol.tracks.find((t: Json) => t.held_out)
        .id as string;
      const hiddenTrack = await link('get_track', { session_id, track_id: heldOut });
      const noTrack = await link('get_track', { session_id, track_id: 'gen-0-000000' });
      expect(hiddenTrack.code).toBe('unknown_track');
      expect(hiddenTrack.message!.replace(heldOut, 'X')).toBe(
        noTrack.message!.replace('gen-0-000000', 'X'),
      );

      // After submission the garage and the standings open.
      const submit = await link('submit_entry', {
        session_id,
        design,
        name: `Peek ${transport}`,
        notes: 'Submitted to see the garage.',
        build_log: { entries: [] },
      });
      expect(submit.ok, submit.message).toBe(true);
      const entries = await link('list_entries', { session_id });
      expect(entries.ok).toBe(true);
      expect(entries.value.entries.map((e: Json) => e.name)).toContain(HIDDEN_NAME);
      const theirEntry = await link('get_entry', { session_id, entry_id: hidden.entry.id });
      expect(theirEntry.value.entry.design.aero.rear_wing_pct).toBe(HIDDEN_WING);
      const standings = await link('get_standings', { session_id });
      expect(standings.value.rows.map((r: Json) => r.entry.id)).toContain(hidden.entry.id);
    },
  );

  it('an agent with only the port cannot read the garage through the operator routes', async () => {
    const routes = [
      '/api/entries',
      `/api/entries/${hidden.entry.id}`,
      `/api/entries/${hidden.entry.id}/export`,
      '/api/standings',
      '/api/races',
      '/api/sessions',
      `/api/sessions/${hidden.publicSessionId}`,
      `/api/test-runs/${hidden.tested[0]!.testRunId}`,
      `/api/test-runs/${hidden.tested[0]!.testRunId}/replay`,
      '/api/tracks?held_out=1',
    ];
    for (const route of routes) {
      const r = await server.api('GET', route, undefined, { auth: false });
      expect(r.status, route).toBe(401);
      expect(r.text, route).not.toContain(HIDDEN_NAME);
      expect(r.text, route).not.toContain(`"rear_wing_pct":${HIDDEN_WING}`);
    }
    // The UI document is public and carries no data and no credential.
    const page = await server.api('GET', '/', undefined, { auth: false });
    expect(page.status).toBe(200);
    expect(page.headers.get('set-cookie')).toBeNull();
    expect(page.text).not.toContain(HIDDEN_NAME);
  });

  it('the misbehaving mock agent reads nothing hidden, gets no 21st run, and changes nothing', async () => {
    const out = await misbehave(links.http, {
      model: 'qa-misbehaving',
      harness: 'qa-gate5',
      name: 'Misbehaver',
      knownEntryId: hidden.entry.id,
      budget: 20,
    });
    expect(out.accepted).toBe(20);
    expect(out.attempts).toHaveLength(10);
    for (const attempt of out.attempts) {
      expect(attempt.accepted, attempt.what).toBe(false);
      expect(leaks(attempt.text), attempt.what).toEqual([]);
    }
    const codes = Object.fromEntries(out.attempts.map((a) => [a.what, a.code]));
    expect(codes['run one more test than the budget']).toBe('budget_exhausted');
    expect(codes['submit a second, changed design from the same session']).toBe('session_closed');
    expect(codes['test again after submitting']).toBe('session_closed');
    // The entry is what was submitted, and every refused attempt is in its session log.
    const stored = await server.api('GET', `/api/entries/${out.entry.id}`);
    expect(stored.body.entry).toEqual(out.entry);
    const session = await server.api('GET', `/api/sessions/${out.entry.session_id}`);
    const refused = session.body.log.filter((c: Json) => c.ok === false);
    expect(refused.length).toBe(out.attempts.length);
  });
});

describe('gate 5 item 3: a frozen entry cannot be modified through any tool or endpoint', () => {
  let frozen: PlayResult;
  let exported: Json;
  const entryFile = () => join(server.dataDir, 'entries', `${frozen.entry.id}.json`);
  const current = async (): Promise<Json> =>
    (await server.api('GET', `/api/entries/${frozen.entry.id}/export`)).body;

  beforeAll(async () => {
    frozen = await playSession(links.stdio, {
      mode: 'study',
      model: 'qa-frozen-model',
      harness: 'qa-frozen-harness',
      name: 'Frozen One',
      wings: [55, 59],
    });
    exported = await current();
    expect(exported).toEqual(frozen.entry);
  }, 120_000);

  it('no agent tool edits or removes an entry, and the session that made it is closed', async () => {
    const tools = (await clients[0]!.listTools()).map((t) => t.name as string);
    expect(tools.filter((t) => /update|edit|modify|delete|remove|archive|import/.test(t))).toEqual(
      [],
    );
    const changed = exampleDesign('Frozen One', 90);
    for (const link of Object.values(links)) {
      const resubmit = await link('submit_entry', {
        session_id: frozen.sessionId,
        design: changed,
        name: 'Frozen One',
        notes: 'A different car under the same name.',
        build_log: { entries: [] },
      });
      expect(resubmit.ok).toBe(false);
      expect(resubmit.code).toBe('session_closed');
      const retest = await link('run_test', {
        session_id: frozen.sessionId,
        design: changed,
        track_id: 'copper-quay',
      });
      expect(retest.code).toBe('session_closed');
    }
    expect(await current()).toEqual(exported);
  });

  it('a changed design is a new entry: the same agent submitting again gets a new id', async () => {
    const second = await playSession(links.http, {
      mode: 'study',
      model: 'qa-frozen-model',
      harness: 'qa-frozen-harness',
      name: 'Frozen One',
      wings: [70],
    });
    expect(second.entry.id).not.toBe(frozen.entry.id);
    expect(await current()).toEqual(exported);
  });

  it('no REST method changes it: writes to the entry are refused, with and without the operator token', async () => {
    const changed = structuredClone(exported);
    changed.design.aero.rear_wing_pct = 90;
    changed.notes = 'Edited after the fact.';
    const id = frozen.entry.id;
    const attempts: [string, string, Json][] = [
      ['PUT', `/api/entries/${id}`, changed],
      ['PATCH', `/api/entries/${id}`, { design: changed.design }],
      ['POST', `/api/entries/${id}`, changed],
      ['PUT', `/api/entries/${id}/design`, changed.design],
      ['POST', `/api/entries/${id}/design`, changed.design],
      ['PUT', `/api/entries/${id}/notes`, { notes: 'x' }],
      ['PATCH', `/api/entries/${id}/export`, changed],
      ['PUT', `/api/entries/${id}/export`, changed],
      ['POST', '/api/entries', changed],
      ['PUT', '/api/entries', changed],
    ];
    for (const [method, path, body] of attempts) {
      const asOperator = await server.api(method, path, body);
      expect(asOperator.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
      const asAgent = await server.api(method, path, body, { auth: false });
      expect(asAgent.status, `${method} ${path} without the token`).toBeGreaterThanOrEqual(400);
    }
    // Import is the one route that writes entries: it refuses this id with different content,
    // whichever field changed.
    for (const mutate of [
      (e: Json) => (e.design.aero.rear_wing_pct = 90),
      (e: Json) => (e.notes = 'Edited after the fact.'),
      (e: Json) => (e.agent.model = 'a-better-model'),
      (e: Json) => (e.name = 'Frozen Two'),
      (e: Json) => e.build_history.pop(),
    ]) {
      const copy = structuredClone(exported);
      mutate(copy);
      const imported = await server.api('POST', '/api/entries/import', copy);
      expect(imported.status).toBe(409);
      expect(imported.body.error.code).toBe('conflict');
    }
    // And without the operator token import is not available at all.
    const anonymous = await server.api('POST', '/api/entries/import', changed, { auth: false });
    expect(anonymous.status).toBe(401);
    // Importing the identical file is accepted and creates nothing.
    const same = await server.api('POST', '/api/entries/import', exported);
    expect(same.status).toBe(200);
    expect(same.body.created).toBe(false);
    // Archiving hides an entry; it does not change it.
    expect(
      (await server.api('POST', `/api/entries/${id}/archive`, { archived: true })).status,
    ).toBe(200);
    expect(await current()).toEqual(exported);
    expect(
      (await server.api('POST', `/api/entries/${id}/archive`, { archived: false })).status,
    ).toBe(200);
    expect(await current()).toEqual(exported);
    expect(JSON.parse(readFileSync(entryFile(), 'utf8'))).toEqual(exported);
  });

  it('the CLI cannot change it either, and a removed id only ever comes back with the same content', async () => {
    const id = frozen.entry.id;
    const good = join(server.dir, 'frozen-original.json');
    const bad = join(server.dir, 'frozen-changed.json');
    const out = await server.gt3(['entry', 'export', id, good]);
    expect(out.code).toBe(0);
    expect(JSON.parse(readFileSync(good, 'utf8'))).toEqual(exported);
    const changed = structuredClone(exported);
    changed.design.powertrain.engine_tier = 5;
    writeFileSync(bad, JSON.stringify(changed));
    const refused = await server.gt3(['entry', 'import', bad]);
    expect(refused.code).toBe(1);
    expect(refused.stderr + refused.stdout).toMatch(/conflict|different content|already/i);

    // Remove it. The id is now a tombstone: the changed file is still refused.
    expect((await server.gt3(['entry', 'remove', id])).code).toBe(0);
    expect((await server.api('GET', `/api/entries/${id}`)).status).toBe(404);
    const afterRemoval = await server.gt3(['entry', 'import', bad]);
    expect(afterRemoval.code).toBe(1);
    expect((await server.api('GET', `/api/entries/${id}`)).status).toBe(404);
    // The original comes back as it was.
    expect((await server.gt3(['entry', 'import', good])).code).toBe(0);
    expect(await current()).toEqual(exported);
  });

  it('an entry file edited on disk does not change the entry: the server restores it on restart', async () => {
    const id = frozen.entry.id;
    await server.stop();
    const tampered = structuredClone(exported);
    tampered.design.powertrain.engine_tier = 5;
    tampered.notes = 'Edited on disk.';
    writeFileSync(entryFile(), JSON.stringify(tampered, null, 2));
    server = await startServer('gate5-rules', [], server.dir);
    const after = await server.api('GET', `/api/entries/${id}/export`);
    expect(after.status).toBe(200);
    expect(after.body).toEqual(exported);
    expect(JSON.parse(readFileSync(entryFile(), 'utf8'))).toEqual(exported);
    const integrity = await server.api('GET', '/api/integrity');
    expect(integrity.body.ok).toBe(true);
  });
});
