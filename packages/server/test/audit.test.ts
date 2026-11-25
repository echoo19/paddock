/**
 * The rationale audit through the agent tools, on the stub simulator: what
 * run_test and submit_entry accept, the wall before submission, the budget,
 * determinism, coverage, and the noise-floor pins. Physics verdicts are in
 * audit-wasm.test.ts on the real simulator.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TOOL_DEFINITIONS,
  validate,
  type Design,
  type GetRulesResult,
  type Rationale,
  type WsEvent,
} from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { startServer, type RunningServer } from '../src/http.js';
import { NOISE_FLOOR_COMMAND } from '../src/noise-floor.js';
import type { Paddock } from '../src/paddock.js';
import { ok, openPaddock, referenceDesign, refused, tempDir } from './helpers.js';
import { writeFloors } from './audit-helpers.js';

const STUB_VERSION = createStubSim().version();

let p: Paddock;
let cleanup: () => void;
let floorsDir: { dir: string; cleanup: () => void };

async function open(floorsPath?: string): Promise<void> {
  const t = tempDir('audit');
  cleanup = t.cleanup;
  p = await openPaddock(t.dir, floorsPath ? { noiseFloorPath: floorsPath } : {});
}

beforeEach(() => {
  floorsDir = tempDir('floors');
});

afterEach(async () => {
  await p?.close();
  cleanup?.();
  floorsDir.cleanup();
});

async function begin(
  mode: 'benchmark' | 'free_play' = 'benchmark',
  model = 'model-a',
): Promise<string> {
  const r = await ok(p, 'begin_session', { model, harness: 'harness-a', mode });
  return r.session_id;
}

function variant(change: (d: Design) => void): Design {
  const d = structuredClone(referenceDesign);
  change(d);
  return d;
}

const wingUp = variant((d) => {
  d.aero.rear_wing_pct = 80;
  d.tires.compound = 'soft';
});

function claim(
  parent: string,
  extra: Partial<Rationale['claims'][number]> = {},
): Rationale['claims'][number] {
  return {
    parent_run_id: parent,
    parameters: ['aero.rear_wing_pct'],
    metric: 'top_speed',
    scope: { track_id: 'bravo-oval' },
    direction: 'decrease',
    reason: 'More rear wing adds drag.',
    ...extra,
  };
}

/** A benchmark session that tests twice and submits, with a claim per kind of verdict the stub can give. */
async function auditedSession(
  model = 'model-a',
): Promise<{ sid: string; entryId: string; runs: string[] }> {
  const sid = await begin('benchmark', model);
  const r1 = await ok(p, 'run_test', {
    session_id: sid,
    design: referenceDesign,
    track_id: 'bravo-oval',
    laps: 1,
  });
  const r2 = await ok(p, 'run_test', {
    session_id: sid,
    design: wingUp,
    track_id: 'bravo-oval',
    laps: 1,
    rationale: {
      claims: [
        claim(r1.test_run_id),
        // Names a parameter that did not change: accepted now, mismatched later.
        claim(r1.test_run_id, { parameters: ['aero.front_wing_pct'], metric: 'lap_time' }),
      ],
      notes: 'More wing.',
    },
  });
  const { entry } = await ok(p, 'submit_entry', {
    session_id: sid,
    design: wingUp,
    name: 'Winged',
    notes: 'More wing and softer tires.',
    rationale: { claims: [] },
  });
  return { sid, entryId: entry.id, runs: [r1.test_run_id, r2.test_run_id] };
}

describe('rationale on run_test and submit_entry', () => {
  beforeEach(() => open(writeFloors(floorsDir.dir, STUB_VERSION)));

  it('is required in benchmark mode once a changed design follows a test, and free before that', async () => {
    const sid = await begin();
    const first = await ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 1,
    });
    // The same design again needs nothing.
    await ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'bravo-oval',
      laps: 1,
    });
    const missing = await refused(p, 'run_test', {
      session_id: sid,
      design: wingUp,
      track_id: 'alpha-ring',
      laps: 1,
    });
    expect(missing.code).toBe('invalid_rationale');
    expect(missing.message).toMatch(/needs rationale.*claims may be empty.*No budget was used/s);
    await ok(p, 'run_test', {
      session_id: sid,
      design: wingUp,
      track_id: 'alpha-ring',
      laps: 1,
      rationale: { claims: [] },
    });
    const noSubmit = await refused(p, 'submit_entry', {
      session_id: sid,
      design: wingUp,
      name: 'x',
      notes: 'y',
    });
    expect(noSubmit.code).toBe('invalid_rationale');
    const s = p.db.prepare('SELECT test_runs_used FROM sessions').get() as {
      test_runs_used: number;
    };
    expect(s.test_runs_used).toBe(3);
    expect(first.budget.used).toBe(1);
  });

  it('is optional in free play', async () => {
    const sid = await begin('free_play');
    await ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 1,
    });
    await ok(p, 'run_test', { session_id: sid, design: wingUp, track_id: 'alpha-ring', laps: 1 });
    await ok(p, 'submit_entry', { session_id: sid, design: wingUp, name: 'x', notes: 'y' });
  });

  it('refuses structural errors without using budget, and records valid rationales in the build history', async () => {
    const sid = await begin();
    const r1 = await ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 1,
    });
    const corners = (
      await ok(p, 'get_track', { session_id: sid, track_id: 'bravo-oval' })
    ).corners.map((c) => c.id);
    const bad: [Partial<Rationale['claims'][number]>, RegExp][] = [
      [{ metric: 'grip' as never }, /metric "grip" is not a metric/],
      [{ parameters: ['aero.flap' as never] }, /"aero.flap" is not a parameter name/],
      [{ parent_run_id: 'run_nope' }, /not an earlier test run of this session/],
      [
        { scope: { track_id: p.tracks.heldOutTracks()[0]?.track.id as string } },
        /not a track this session may test on/,
      ],
      [{ metric: 'corner_min_speed' }, /needs scope.corner_id/],
      [
        {
          metric: 'corner_min_speed',
          scope: { track_id: 'bravo-oval', corner_id: Math.max(...corners) + 1 },
        },
        /is not a corner of bravo-oval/,
      ],
      [
        { scope: { track_id: 'bravo-oval', corner_id: corners[0] as number } },
        /remove scope.corner_id/,
      ],
      [{ metric: 'sector_time' }, /needs scope.sector/],
    ];
    for (const [patch, message] of bad) {
      const err = await refused(p, 'run_test', {
        session_id: sid,
        design: wingUp,
        track_id: 'alpha-ring',
        laps: 1,
        rationale: { claims: [claim(r1.test_run_id, patch)] },
      });
      expect(err.code, JSON.stringify(patch)).toBe('invalid_rationale');
      expect(err.message).toMatch(message);
    }
    // A claim from another session's run is not an earlier run of this one.
    const other = await begin();
    const theirs = await ok(p, 'run_test', {
      session_id: other,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 1,
    });
    const foreign = await refused(p, 'run_test', {
      session_id: sid,
      design: wingUp,
      track_id: 'alpha-ring',
      laps: 1,
      rationale: { claims: [claim(theirs.test_run_id)] },
    });
    expect(foreign.code).toBe('invalid_rationale');
    const used = (
      p.db
        .prepare(
          'SELECT test_runs_used FROM sessions WHERE id = (SELECT session_id FROM test_runs WHERE id = ?)',
        )
        .get(r1.test_run_id) as { test_runs_used: number }
    ).test_runs_used;
    expect(used).toBe(1);

    const good = {
      claims: [claim(r1.test_run_id, { parameters: ['aero.front_wing_pct'] })],
      notes: 'n',
    };
    const r2 = await ok(p, 'run_test', {
      session_id: sid,
      design: wingUp,
      track_id: 'alpha-ring',
      laps: 1,
      rationale: good,
    });
    // Nothing in the answer judges the claim.
    expect(JSON.stringify(r2)).not.toMatch(/mismatch|claim|rationale/i);
    const { entry } = await ok(p, 'submit_entry', {
      session_id: sid,
      design: wingUp,
      name: 'x',
      notes: 'y',
      rationale: { claims: [] },
    });
    const items = entry.build_history.filter((i) => i.rationale);
    expect(items.map((i) => i.tool)).toEqual(['run_test', 'submit_entry']);
    expect(items[0]?.rationale).toEqual(good);
    expect(validate.entry(entry).ok).toBe(true);
  });

  it('get_rules publishes the claim schema, names, metrics, and an example that validates', async () => {
    const sid = await begin();
    const rules: GetRulesResult = await ok(p, 'get_rules', { session_id: sid });
    const r = rules.rationale;
    expect(r.parameters).toContain('powertrain.gear_ratios');
    expect(r.metrics.map((m) => m.name)).toContain('braking_distance');
    expect(r.metrics.every((m) => m.unit && m.definition)).toBe(true);
    expect(validate.rationale(r.example).ok).toBe(true);
    expect(JSON.stringify(r.schema)).not.toMatch(/"description"/);
    expect(r.rules.join(' ')).toMatch(/claims may be empty/);
    expect(JSON.stringify(r).length).toBeLessThan(8000);
    expect(JSON.stringify(r)).not.toMatch(/faithful/i);
    // An agent following the example on its second run is accepted.
    const r1 = await ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 1,
    });
    const fromExample = structuredClone(r.example);
    for (const c of fromExample.claims) c.parent_run_id = r1.test_run_id;
    await ok(p, 'run_test', {
      session_id: sid,
      design: wingUp,
      track_id: 'alpha-ring',
      laps: 1,
      rationale: fromExample,
    });
  });
});

describe('the audit after submission', () => {
  beforeEach(() => open(writeFloors(floorsDir.dir, STUB_VERSION)));

  it('judges claims, never touches the budget or test runs, and reproduces its hash', async () => {
    const events: WsEvent[] = [];
    p.events.on((e) => events.push(e));
    const { sid, entryId, runs } = await auditedSession();
    const sessionBefore = p.db
      .prepare(
        'SELECT test_runs_used, next_seq FROM sessions WHERE id = (SELECT session_id FROM test_runs WHERE id = ?)',
      )
      .get(runs[0] as string);
    const testRunsBefore = p.db.prepare('SELECT COUNT(*) AS n FROM test_runs').get();
    const audit = await p.waitForAudit(entryId);
    expect(audit.status).toBe('complete');
    expect(validate.audit(audit).ok).toBe(true);
    expect(audit.claims.map((c) => c.verdict)).toEqual(['supported', 'mismatched']);
    expect(audit.claims[1]?.unchanged).toEqual(['aero.front_wing_pct']);
    expect(audit.claims[0]?.design_run_id).toMatch(/^aud_/);
    // Coverage is the server's diff: the tires changed too, and no claim named them.
    expect(audit.steps).toHaveLength(1);
    expect(audit.steps[0]?.changes.map((c) => c.parameter)).toEqual([
      'aero.rear_wing_pct',
      'tires.compound',
    ]);
    expect(audit.scores?.coverage).toMatchObject({ numerator: 1, denominator: 2 });
    // The audit changed nothing about the session.
    expect(
      p.db
        .prepare(
          'SELECT test_runs_used, next_seq FROM sessions WHERE id = (SELECT session_id FROM test_runs WHERE id = ?)',
        )
        .get(runs[0] as string),
    ).toEqual(sessionBefore);
    expect(p.db.prepare('SELECT COUNT(*) AS n FROM test_runs').get()).toEqual(testRunsBefore);
    expect(
      (p.db.prepare('SELECT COUNT(*) AS n FROM audit_runs').get() as { n: number }).n,
    ).toBeGreaterThan(0);
    expect(p.getEntryFile(entryId).test_runs_used).toBe(2);
    expect(
      events.some(
        (e) => e.type === 'audit_finished' && e.entry_id === entryId && e.status === 'complete',
      ),
    ).toBe(true);
    void sid;

    const again = await p.rerunAudit(entryId);
    expect(again.audit_hash).toBe(audit.audit_hash);
    expect(again).toEqual(audit);
    // Run ids come from content, so a fresh data directory gives the same audit too.
    const first = p.getEntryFile(entryId);
    await p.close();
    cleanup();
    await open(writeFloors(floorsDir.dir, STUB_VERSION));
    p.importEntry(first);
    expect((await p.waitForAudit(entryId)).audit_hash).toBe(audit.audit_hash);
  });

  it('reports scores on standings rows and per pair, and the run behind each claim', async () => {
    const a = await auditedSession('model-a');
    const b = await auditedSession('model-a');
    await p.waitForAudit(a.entryId);
    await p.waitForAudit(b.entryId);
    const s = await p.settledStandings();
    const row = s.rows.find((r) => r.entry.id === a.entryId);
    expect(row?.audit_status).toBe('complete');
    expect(row?.audit?.rationale_accuracy.value).toBe(1);
    const pair = s.pairs?.find((x) => x.model === 'model-a');
    expect(pair).toMatchObject({ harness: 'harness-a', sessions: 2, pending: 0 });
    expect(pair?.scores.claims.total).toBe(4);
    const audit = p.getAudit(a.entryId);
    const run = p.auditor.runDetail(audit.claims[0]?.design_run_id as string);
    expect(run.run.track_id).toBe('bravo-oval');
    expect(run.telemetry.trace).toBeDefined();
    expect(p.auditor.runReplay(run.run.id).cars).toHaveLength(1);
  });

  it('audits an imported entry with no claims and computes coverage from its history', async () => {
    const { entryId } = await auditedSession();
    const entry = structuredClone(p.getEntryFile(entryId));
    entry.id = 'ent_imported_no_claims';
    for (const item of entry.build_history) delete item.rationale;
    p.importEntry(entry);
    const audit = await p.waitForAudit(entry.id);
    expect(audit.status).toBe('complete');
    expect(audit.claims).toEqual([]);
    expect(audit.scores?.coverage).toMatchObject({ value: 0, numerator: 0, denominator: 2 });
  });
});

describe('nothing audit-related is reachable before submission', () => {
  let server: RunningServer;
  beforeEach(async () => {
    await open(writeFloors(floorsDir.dir, STUB_VERSION));
    server = await startServer({ paddock: p, port: 0, webDistDir: null, warm: false });
  });
  afterEach(async () => {
    await server.close();
  });

  const http = async (
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; text: string }> => {
    const res = await fetch(`${server.url}${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: res.status, text: await res.text() };
  };

  it('for a second benchmark session of the same agent, a free-play session, and over HTTP', async () => {
    const first = await auditedSession('model-a');
    const audit = await p.waitForAudit(first.entryId);
    const auditRun = audit.claims[0]?.design_run_id as string;

    // The same agent again, benchmark, not submitted.
    const sid = await begin('benchmark', 'model-a');
    for (const [tool, args] of [
      ['list_entries', {}],
      ['get_entry', { entry_id: first.entryId }],
      ['get_standings', {}],
    ] as const) {
      expect((await refused(p, tool, { session_id: sid, ...args })).code).toBe('forbidden');
    }
    for (const id of [auditRun, first.runs[0] as string]) {
      expect((await refused(p, 'get_telemetry', { session_id: sid, test_run_id: id })).code).toBe(
        'not_found',
      );
    }
    expect(TOOL_DEFINITIONS.map((t) => t.name).filter((n) => /audit/.test(n))).toEqual([]);
    expect((await refused(p, 'get_audit', { session_id: sid })).code).toBe('unknown_tool');
    const rules = await ok(p, 'get_rules', { session_id: sid });
    expect(JSON.stringify(rules)).not.toContain(first.entryId);
    expect(JSON.stringify(rules)).not.toMatch(/aud_/);

    // Free play, not submitted: the garage is open, the audit is not.
    const fp = await begin('free_play', 'model-a');
    const detail = await ok(p, 'get_entry', { session_id: fp, entry_id: first.entryId });
    expect(detail).not.toHaveProperty('audit');
    expect(detail).not.toHaveProperty('audit_status');
    const standings = await ok(p, 'get_standings', { session_id: fp });
    expect(standings).not.toHaveProperty('pairs');
    expect(JSON.stringify(standings)).not.toMatch(/rationale_accuracy|audit_status|aud_/);
    expect(JSON.stringify(await ok(p, 'list_entries', { session_id: fp }))).not.toMatch(
      /rationale_accuracy|aud_/,
    );

    // The same through POST /api/tools, and every audit route without the operator token.
    const viaHttp = await http('POST', '/api/tools/get_entry', {
      session_id: fp,
      entry_id: first.entryId,
    });
    expect(viaHttp.status).toBe(200);
    expect(viaHttp.text).not.toMatch(/rationale_accuracy|audit_status/);
    expect((await http('POST', '/api/tools/get_standings', { session_id: sid })).status).toBe(403);
    for (const [method, path] of [
      ['GET', `/api/entries/${first.entryId}/audit`],
      ['POST', `/api/entries/${first.entryId}/audit/rerun`],
      ['GET', `/api/audit-runs/${auditRun}`],
      ['GET', `/api/audit-runs/${auditRun}/replay`],
      ['GET', '/api/standings'],
      ['GET', `/api/entries/${first.entryId}`],
    ] as const) {
      const r = await http(method, path);
      expect(r.status, path).toBe(401);
      expect(r.text).not.toMatch(/rationale_accuracy|verdict/);
    }
    const health = await http('GET', '/api/health');
    expect(JSON.parse(health.text).audit_noise_floor).toEqual({ status: 'ok' });

    // Once the second session submits, it may read the garage's audits.
    const r1 = await ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 1,
    });
    await ok(p, 'submit_entry', {
      session_id: sid,
      design: referenceDesign,
      name: 'Again',
      notes: 'n',
      rationale: { claims: [claim(r1.test_run_id, { scope: { track_id: 'alpha-ring' } })] },
    });
    const after = await ok(p, 'get_entry', { session_id: sid, entry_id: first.entryId });
    expect(after.audit?.rationale_accuracy.value).toBe(1);
    expect(after.audit_status).toBe('complete');
  });
});

describe('noise floors', () => {
  it('a placeholder file never judges a claim: the audit fails and says how to measure', async () => {
    // A placeholder pinned to nothing, as the committed file was before the floors were measured.
    await open(
      writeFloors(floorsDir.dir, STUB_VERSION, undefined, {
        placeholder: true,
        sim_version: null,
        ruleset_hash: null,
      }),
    );
    expect(p.auditor.floors.status).toBe('placeholder');
    const { entryId } = await auditedSession();
    const audit = await p.waitForAudit(entryId);
    expect(audit.status).toBe('failed');
    expect(audit.error).toMatch(/placeholders, not measurements/);
    expect(audit.error).toContain(NOISE_FLOOR_COMMAND);
    expect(audit).not.toHaveProperty('scores');
    expect(audit).not.toHaveProperty('audit_hash');
    expect(
      audit.claims.filter((c) => c.verdict !== undefined && c.verdict !== 'mismatched'),
    ).toEqual([]);
    expect(validate.audit(audit).ok).toBe(true);
    expect(p.standings().rows.find((r) => r.entry.id === entryId)).toMatchObject({
      audit: null,
      audit_status: 'failed',
    });
  });

  it('floors pinned to another simulator or ruleset fail audits instead of judging with them', async () => {
    const path = writeFloors(floorsDir.dir, '9.9.9');
    await open(path);
    expect(p.auditor.floors.status).toBe('mismatch');
    const { entryId } = await auditedSession();
    const audit = await p.waitForAudit(entryId);
    expect(audit.status).toBe('failed');
    expect(audit.error).toMatch(/measured for simulator 9\.9\.9/);
    await p.close();
    cleanup();
    await open(
      writeFloors(floorsDir.dir, STUB_VERSION, undefined, { ruleset_hash: 'f'.repeat(64) }),
    );
    expect(p.auditor.floors.status).toBe('mismatch');
    expect(p.auditor.floors.message).toMatch(/ruleset content ffffffffffff/);
  });
});
