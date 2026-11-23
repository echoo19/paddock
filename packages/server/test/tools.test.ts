import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PADDOCK_STANDARD_V1, validate, type Design, type Entry } from '@paddock/shared';
import { createHash } from 'node:crypto';
import type { Paddock } from '../src/paddock.js';
import { getSessionDetail } from '../src/sessions.js';
import { callTool } from '../src/tools.js';
import { minimalDesign, ok, openPaddock, referenceDesign, refused, tempDir } from './helpers.js';

let p: Paddock;
let cleanup: () => void;

beforeEach(() => {
  const t = tempDir('tools');
  cleanup = t.cleanup;
  p = openPaddock(t.dir);
});

afterEach(() => {
  p.close();
  cleanup();
});

function begin(mode: 'benchmark' | 'free_play' = 'benchmark'): string {
  return ok(p, 'begin_session', { model: 'mock-model', harness: 'mock-harness', mode }).session_id;
}

const overBudget: Design = {
  ...referenceDesign,
  powertrain: { ...referenceDesign.powertrain, engine_tier: 5, drivetrain: 'AWD' },
  tires: { compound: 'soft', width: 'wide' },
};

describe('sessions and budget', () => {
  it('begin_session returns the budget, ruleset, and protocol', () => {
    const bench = ok(p, 'begin_session', {
      model: 'm',
      harness: 'h',
      harness_version: '1.2',
      mode: 'benchmark',
    });
    expect(bench).toMatchObject({
      mode: 'benchmark',
      test_budget: 20,
      ruleset: 'formula-a-v1',
      protocol: PADDOCK_STANDARD_V1.id,
      sim_version: '0.0.0-stub',
    });
    const free = ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'free_play' });
    expect(free.test_budget).toBeNull();
    expect(refused(p, 'begin_session', { model: 'm', harness: 'h', mode: 'ranked' })).toMatchObject(
      {
        code: 'invalid_arguments',
        message: expect.stringContaining('mode'),
      },
    );
    expect(refused(p, 'begin_session', { harness: 'h', mode: 'free_play' }).message).toMatch(
      /model/,
    );
  });

  it('every other tool needs a known session_id', () => {
    expect(refused(p, 'get_rules', {}).code).toBe('invalid_arguments');
    expect(refused(p, 'get_rules', { session_id: 'ses_nope' }).code).toBe('unknown_session');
    expect(refused(p, 'fly_car', { session_id: 'ses_nope' }).code).toBe('unknown_tool');
    const orphans = p.db
      .prepare('SELECT COUNT(*) AS n FROM calls WHERE session_id IS NULL')
      .get() as { n: number };
    expect(orphans.n).toBe(3);
  });

  it('get_rules returns the ruleset, design schema, cost table, and session rules', () => {
    const sid = begin();
    const rules = ok(p, 'get_rules', { session_id: sid });
    expect(rules.ruleset.id).toBe('formula-a-v1');
    expect(rules.design_schema.$id).toMatch(/design\.schema\.json$/);
    expect(rules.cost_table.budget_cap).toBe(100);
    expect(rules.benchmark).toMatchObject({
      mode: 'benchmark',
      test_budget: 20,
      test_runs_used: 0,
      test_runs_remaining: 20,
    });
  });

  it('validate_design is free and returns the cost breakdown', () => {
    const sid = begin();
    const good = ok(p, 'validate_design', { session_id: sid, design: referenceDesign });
    expect(good.valid).toBe(true);
    const bad = ok(p, 'validate_design', { session_id: sid, design: overBudget });
    expect(bad.valid).toBe(false);
    expect(bad.errors.some((e) => e.code === 'over_budget')).toBe(true);
    expect(bad.cost.breakdown.length).toBeGreaterThan(0);
    expect(ok(p, 'get_rules', { session_id: sid }).benchmark.test_runs_used).toBe(0);
  });

  it('rejected run_test calls cost nothing and the 21st simulated run is refused', () => {
    const sid = begin();
    const invalid = refused(p, 'run_test', {
      session_id: sid,
      design: overBudget,
      track_id: 'alpha-ring',
    });
    expect(invalid.code).toBe('invalid_design');
    expect(invalid.details).toMatchObject({ valid: false, cost: { cap: 100 } });
    expect(invalid.message).toMatch(/over_budget|budget|points/i);
    expect(
      refused(p, 'run_test', { session_id: sid, design: { nope: 1 }, track_id: 'alpha-ring' }).code,
    ).toBe('invalid_design');
    expect(
      refused(p, 'run_test', { session_id: sid, design: referenceDesign, track_id: 'nowhere' }),
    ).toMatchObject({ code: 'unknown_track', message: expect.stringContaining('alpha-ring') });
    for (const laps of [0, 11, 2.5, '3']) {
      expect(
        refused(p, 'run_test', {
          session_id: sid,
          design: referenceDesign,
          track_id: 'alpha-ring',
          laps,
        }).code,
      ).toBe('invalid_arguments');
    }
    expect(refused(p, 'run_test', { session_id: sid, track_id: 'alpha-ring' }).code).toBe(
      'invalid_arguments',
    );
    expect(ok(p, 'get_rules', { session_id: sid }).benchmark.test_runs_used).toBe(0);

    for (let i = 1; i <= 20; i++) {
      const run = ok(p, 'run_test', {
        session_id: sid,
        design: referenceDesign,
        track_id: i % 2 ? 'alpha-ring' : 'bravo-oval',
        laps: 1,
      });
      expect(run.budget).toEqual({ limit: 20, used: i, remaining: 20 - i });
    }
    const err = refused(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 1,
    });
    expect(err.code).toBe('budget_exhausted');
    expect(err.message).toMatch(/20 of 20/);
    const runs = p.db
      .prepare('SELECT COUNT(*) AS n FROM test_runs WHERE session_id = ?')
      .get(sid) as { n: number };
    expect(runs.n).toBe(20);
    // validate_design still works after the budget is gone.
    expect(ok(p, 'validate_design', { session_id: sid, design: referenceDesign }).valid).toBe(true);
  });

  it('free play has no budget', () => {
    const sid = begin('free_play');
    for (let i = 0; i < 22; i++) {
      const run = ok(p, 'run_test', {
        session_id: sid,
        design: minimalDesign,
        track_id: 'alpha-ring',
        laps: 1,
      });
      expect(run.budget).toEqual({ limit: null, used: i + 1, remaining: null });
    }
  });

  it('assigns test seeds from the session id and call sequence', () => {
    const sid = begin();
    ok(p, 'get_rules', { session_id: sid }); // seq 2
    const run = ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 1,
    }); // seq 3
    const expected = createHash('sha256')
      .update(`paddock-test-seed-1:${sid}:3`)
      .digest()
      .readUInt32BE(0);
    expect(run.telemetry.seed).toBe(expected);
  });

  it('run_test returns a summary without trace, with time lost against the reference', () => {
    const sid = begin();
    const run = ok(p, 'run_test', {
      session_id: sid,
      design: minimalDesign,
      track_id: 'charlie-loop',
      laps: 2,
    });
    expect(run.telemetry).not.toHaveProperty('trace');
    expect(validate.telemetry(run.telemetry).ok).toBe(true);
    expect(run.telemetry.reference?.label).toMatch(/Reference/);
    expect(run.telemetry.corners.length).toBeGreaterThan(0);
    for (const c of run.telemetry.corners) expect(typeof c.time_lost_s).toBe('number');
    expect(existsSync(p.testRunReplayPath(run.test_run_id))).toBe(true);

    const full = ok(p, 'get_telemetry', { session_id: sid, test_run_id: run.test_run_id });
    expect(full.telemetry.trace).toBeDefined();
    expect(full.telemetry.reference).toEqual(run.telemetry.reference);
    expect(full.design).toEqual(minimalDesign);

    const other = begin();
    expect(
      refused(p, 'get_telemetry', { session_id: other, test_run_id: run.test_run_id }).code,
    ).toBe('not_found');
  });

  it('leaves time_lost_s and reference out when there is no reference baseline', () => {
    p.removeEntry('baseline-reference');
    const sid = begin();
    const run = ok(p, 'run_test', {
      session_id: sid,
      design: minimalDesign,
      track_id: 'charlie-loop',
      laps: 1,
    });
    expect(run.telemetry.reference).toBeUndefined();
    for (const c of run.telemetry.corners) expect(c.time_lost_s).toBeUndefined();
  });
});

describe('visibility', () => {
  it('benchmark mode hides held-out tracks and the garage until submission', () => {
    const sid = begin();
    const tracks = ok(p, 'list_tracks', { session_id: sid }).tracks;
    expect(tracks.map((t) => t.id)).toEqual(['alpha-ring', 'bravo-oval', 'charlie-loop']);
    expect(tracks.every((t) => !t.held_out)).toBe(true);

    const heldOutId = p.tracks.heldOutTracks()[0]?.track.id as string;
    expect(heldOutId).toBeTruthy();
    const hidden = refused(p, 'get_track', { session_id: sid, track_id: heldOutId });
    const missing = refused(p, 'get_track', { session_id: sid, track_id: 'gen-999' });
    expect(hidden.code).toBe('unknown_track');
    expect(hidden.message.replace(heldOutId, 'X')).toBe(missing.message.replace('gen-999', 'X'));
    expect(
      refused(p, 'run_test', { session_id: sid, design: referenceDesign, track_id: heldOutId })
        .code,
    ).toBe('unknown_track');

    for (const tool of ['list_entries', 'get_standings']) {
      expect(refused(p, tool, { session_id: sid })).toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining('submit'),
      });
    }
    expect(refused(p, 'get_entry', { session_id: sid, entry_id: 'baseline-reference' }).code).toBe(
      'forbidden',
    );
    expect(refused(p, 'get_entry', { session_id: sid, entry_id: 'nope' }).code).toBe('forbidden');
    expect(
      refused(p, 'start_race', {
        session_id: sid,
        entry_ids: ['baseline-reference', 'baseline-random'],
        track_id: 'alpha-ring',
      }).code,
    ).toBe('forbidden');
    expect(refused(p, 'get_results', { session_id: sid }).code).toBe('forbidden');

    ok(p, 'submit_entry', {
      session_id: sid,
      design: referenceDesign,
      name: 'Mock',
      notes: 'Reference copy.',
    });
    const after = ok(p, 'list_tracks', { session_id: sid }).tracks;
    expect(after.filter((t) => t.held_out)).toHaveLength(5);
    expect(ok(p, 'get_track', { session_id: sid, track_id: heldOutId }).track.held_out).toBe(true);
    expect(ok(p, 'list_entries', { session_id: sid }).entries.length).toBe(5);
    expect(ok(p, 'get_entry', { session_id: sid, entry_id: 'baseline-random' }).entry.id).toBe(
      'baseline-random',
    );
    expect(ok(p, 'get_standings', { session_id: sid }).rows.length).toBe(5);
    // Races stay free play only, even after submission.
    expect(refused(p, 'get_results', { session_id: sid }).code).toBe('forbidden');
  });

  it('free play sees every track and can race', () => {
    const sid = begin('free_play');
    expect(ok(p, 'list_tracks', { session_id: sid }).tracks).toHaveLength(8);
    const track = ok(p, 'get_track', { session_id: sid, track_id: 'alpha-ring' });
    expect(track.geometry).toBeUndefined();
    expect(track.corners.length).toBe(track.track.corner_count);
    expect(
      ok(p, 'get_track', { session_id: sid, track_id: 'alpha-ring', include_geometry: true })
        .geometry?.centerline.length,
    ).toBeGreaterThan(10);
    const race = ok(p, 'start_race', {
      session_id: sid,
      entry_ids: ['baseline-reference', 'baseline-random', 'baseline-optimizer-20'],
      track_id: 'bravo-oval',
      laps: 2,
      seed: 42,
    });
    expect(race.result.classification).toHaveLength(3);
    expect(race.race.source).toBe('agent');
    const got = ok(p, 'get_results', { session_id: sid, race_id: race.race.id });
    expect(got).toEqual(race);
    const list = ok(p, 'get_results', { session_id: sid });
    expect('races' in list && list.races.some((r) => r.id === race.race.id)).toBe(true);
  });
});

describe('submission and the build history', () => {
  it('freezes the entry, writes the file, and closes the session', () => {
    const sid = begin();
    ok(p, 'get_rules', { session_id: sid });
    refused(p, 'validate_design', { session_id: sid });
    ok(p, 'validate_design', { session_id: sid, design: { engine: 'big' } });
    ok(p, 'validate_design', { session_id: sid, design: overBudget });
    const run = ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 2,
    });
    refused(p, 'run_test', { session_id: sid, design: 'fast car', track_id: 'alpha-ring' });
    refused(p, 'submit_entry', { session_id: sid, design: referenceDesign, name: '', notes: 'x' });
    const { entry } = ok(p, 'submit_entry', {
      session_id: sid,
      design: referenceDesign,
      name: 'Mock Car',
      notes: 'Started from the reference.',
    });

    const file = JSON.parse(readFileSync(p.entryPath(entry.id), 'utf8')) as Entry;
    expect(file).toEqual(entry);
    expect(validate.entry(file).ok).toBe(true);
    expect(file).toMatchObject({
      kind: 'agent',
      mode: 'benchmark',
      agent: { model: 'mock-model', harness: 'mock-harness', verified: false },
      session_id: sid,
      test_runs_used: 1,
      test_budget: 20,
      ruleset: 'formula-a-v1',
      sim_version: '0.0.0-stub',
    });
    const h = file.build_history;
    expect(h.map((i) => [i.seq, i.tool, i.ok])).toEqual([
      [1, 'begin_session', true],
      [2, 'get_rules', true],
      [3, 'validate_design', false],
      [4, 'validate_design', true],
      [5, 'validate_design', true],
      [6, 'run_test', true],
      [7, 'run_test', false],
      [8, 'submit_entry', false],
      [9, 'submit_entry', true],
    ]);
    expect(h[3]).toMatchObject({ rejected_design: { engine: 'big' }, valid: false });
    expect(h[3]?.design).toBeUndefined();
    expect(h[4]).toMatchObject({ design: overBudget, valid: false });
    expect(h[5]).toMatchObject({
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 2,
      test_run_id: run.test_run_id,
      seed: run.telemetry.seed,
      result: {
        status: run.telemetry.status,
        lap_times_s: run.telemetry.laps.map((l) => l.time_s),
      },
    });
    expect(h[6]).toMatchObject({ rejected_design: 'fast car', ok: false });
    expect(h[6]?.error).toBeTruthy();
    expect(h[8]).toMatchObject({ design: referenceDesign, ok: true });

    // Closed for testing and for a second entry.
    expect(
      refused(p, 'run_test', { session_id: sid, design: referenceDesign, track_id: 'alpha-ring' })
        .code,
    ).toBe('session_closed');
    expect(
      refused(p, 'submit_entry', {
        session_id: sid,
        design: minimalDesign,
        name: 'Second',
        notes: 'Another one.',
      }).code,
    ).toBe('session_closed');
    expect(readFileSync(p.entryPath(entry.id), 'utf8')).toBe(`${JSON.stringify(entry, null, 2)}\n`);
    // The session log keeps every call, including the ones after submission.
    const detail = getSessionDetail(p, sid);
    expect(detail.session).toMatchObject({ status: 'submitted', entry_id: entry.id });
    expect(detail.log.length).toBe(11);
    expect(detail.test_runs).toHaveLength(1);
  });

  it('refuses an invalid final design with the validation details', () => {
    const sid = begin();
    const err = refused(p, 'submit_entry', {
      session_id: sid,
      design: overBudget,
      name: 'Too much',
      notes: 'Everything maxed.',
    });
    expect(err.code).toBe('invalid_design');
    expect(err.details).toMatchObject({ valid: false });
    expect(ok(p, 'get_rules', { session_id: sid }).benchmark.mode).toBe('benchmark');
    expect(p.listEntries().map((e) => e.id)).not.toContain(expect.stringMatching(/^ent_/));
  });

  it('rejects unknown arguments with the list of accepted ones', () => {
    const sid = begin();
    const err = refused(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      seed: 7,
    });
    expect(err.code).toBe('invalid_arguments');
    expect(err.message).toMatch(/"seed"/);
  });
});

describe('budget across processes', () => {
  it('two Paddock instances on one data directory share the 20-run budget', () => {
    const second = openPaddock(p.dataDir);
    try {
      const sid = begin();
      const outcomes: boolean[] = [];
      for (let i = 0; i < 24; i++) {
        const target = i % 2 ? second : p;
        const out = callTool(target, 'run_test', {
          session_id: sid,
          design: minimalDesign,
          track_id: 'alpha-ring',
          laps: 1,
        });
        outcomes.push(out.ok);
        if (!out.ok) expect(out.error.code).toBe('budget_exhausted');
      }
      expect(outcomes.filter(Boolean)).toHaveLength(20);
      expect(outcomes.slice(20).every((x) => !x)).toBe(true);
    } finally {
      second.close();
    }
  });
});
