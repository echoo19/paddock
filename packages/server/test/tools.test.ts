import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PADDOCK_STANDARD_V1,
  validate,
  type Design,
  type Entry,
  type SimEngine,
  type WsEvent,
} from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { DataDirLocked } from '../src/lock.js';
import type { Paddock } from '../src/paddock.js';
import { getSessionDetail, listSessions } from '../src/sessions.js';
import { callTool } from '../src/tools.js';
import { gunzipSync } from 'node:zlib';
import { minimalDesign, ok, openPaddock, referenceDesign, refused, tempDir } from './helpers.js';

let p: Paddock;
let cleanup: () => void;

beforeEach(async () => {
  const t = tempDir('tools');
  cleanup = t.cleanup;
  p = await openPaddock(t.dir);
});

afterEach(async () => {
  await p.close();
  cleanup();
});

async function begin(mode: 'benchmark' | 'free_play' = 'benchmark'): Promise<string> {
  return (await ok(p, 'begin_session', { model: 'mock-model', harness: 'mock-harness', mode }))
    .session_id;
}

const overBudget: Design = {
  ...referenceDesign,
  powertrain: { ...referenceDesign.powertrain, engine_tier: 5, drivetrain: 'AWD' },
  tires: { compound: 'soft', width: 'wide' },
};

describe('sessions and budget', () => {
  it('begin_session returns the budget, ruleset, and protocol', async () => {
    const bench = await ok(p, 'begin_session', {
      model: 'm',
      harness: 'h',
      harness_version: '1.2',
      mode: 'benchmark',
    });
    // "benchmark" is accepted as the old name of study mode; the answer uses the new name.
    expect(bench).toMatchObject({
      mode: 'study',
      verification: 'self_declared',
      test_budget: 20,
      ruleset: 'formula-a-v1',
      protocol: PADDOCK_STANDARD_V1.id,
      sim_version: '0.0.0-stub',
    });
    const free = await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'free_play' });
    expect(free.test_budget).toBeNull();
    expect(
      await refused(p, 'begin_session', { model: 'm', harness: 'h', mode: 'ranked' }),
    ).toMatchObject({ code: 'invalid_arguments', message: expect.stringContaining('mode') });
    expect(
      (await refused(p, 'begin_session', { harness: 'h', mode: 'free_play' })).message,
    ).toMatch(/model/);
  });

  it('every other tool needs a known session_id', async () => {
    expect((await refused(p, 'get_rules', {})).code).toBe('invalid_arguments');
    expect((await refused(p, 'get_rules', { session_id: 'ses_nope' })).code).toBe(
      'unknown_session',
    );
    expect((await refused(p, 'fly_car', { session_id: 'ses_nope' })).code).toBe('unknown_tool');
    const orphans = p.db
      .prepare('SELECT COUNT(*) AS n FROM calls WHERE session_id IS NULL')
      .get() as { n: number };
    expect(orphans.n).toBe(3);
  });

  it('get_rules returns the ruleset, design schema, cost table, and session rules', async () => {
    const sid = await begin();
    const rules = await ok(p, 'get_rules', { session_id: sid });
    expect(rules.ruleset.id).toBe('formula-a-v1');
    expect(rules.design_schema.$id).toMatch(/design\.schema\.json$/);
    expect(rules.cost_table.budget_cap).toBe(100);
    expect(rules.session).toMatchObject({
      mode: 'study',
      test_budget: 20,
      test_runs_used: 0,
      test_runs_remaining: 20,
    });
  });

  it('validate_design is free and returns the cost breakdown', async () => {
    const sid = await begin();
    expect(
      (await ok(p, 'validate_design', { session_id: sid, design: referenceDesign })).valid,
    ).toBe(true);
    const bad = await ok(p, 'validate_design', { session_id: sid, design: overBudget });
    expect(bad.valid).toBe(false);
    expect(bad.errors.some((e) => e.code === 'over_budget')).toBe(true);
    expect(bad.cost.breakdown.length).toBeGreaterThan(0);
    expect((await ok(p, 'get_rules', { session_id: sid })).session.test_runs_used).toBe(0);
  });

  it('rejected run_test calls cost nothing and the 21st simulated run is refused', async () => {
    const sid = await begin();
    const invalid = await refused(p, 'run_test', {
      session_id: sid,
      design: overBudget,
      track_id: 'alpha-ring',
    });
    expect(invalid.code).toBe('invalid_design');
    expect(invalid.details).toMatchObject({ valid: false, cost: { cap: 100 } });
    expect(
      (
        await refused(p, 'run_test', {
          session_id: sid,
          design: { nope: 1 },
          track_id: 'alpha-ring',
        })
      ).code,
    ).toBe('invalid_design');
    expect(
      await refused(p, 'run_test', {
        session_id: sid,
        design: referenceDesign,
        track_id: 'nowhere',
      }),
    ).toMatchObject({ code: 'unknown_track', message: expect.stringContaining('alpha-ring') });
    for (const laps of [0, 11, 2.5, '3']) {
      expect(
        (
          await refused(p, 'run_test', {
            session_id: sid,
            design: referenceDesign,
            track_id: 'alpha-ring',
            laps,
          })
        ).code,
      ).toBe('invalid_arguments');
    }
    expect((await refused(p, 'run_test', { session_id: sid, track_id: 'alpha-ring' })).code).toBe(
      'invalid_arguments',
    );
    expect((await ok(p, 'get_rules', { session_id: sid })).session.test_runs_used).toBe(0);

    for (let i = 1; i <= 20; i++) {
      const run = await ok(p, 'run_test', {
        session_id: sid,
        design: referenceDesign,
        track_id: i % 2 ? 'alpha-ring' : 'bravo-oval',
        laps: 1,
      });
      expect(run.budget).toEqual({ limit: 20, used: i, remaining: 20 - i });
    }
    const err = await refused(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 1,
    });
    expect(err.code).toBe('budget_exhausted');
    expect(err.message).toMatch(/20 of 20/);
    expect(
      (await ok(p, 'validate_design', { session_id: sid, design: referenceDesign })).valid,
    ).toBe(true);
  });

  it('free play has no budget', async () => {
    const sid = await begin('free_play');
    for (let i = 0; i < 22; i++) {
      const run = await ok(p, 'run_test', {
        session_id: sid,
        design: minimalDesign,
        track_id: 'alpha-ring',
        laps: 1,
      });
      expect(run.budget).toEqual({ limit: null, used: i + 1, remaining: null });
    }
  });

  it('assigns test seeds from the public session id and call sequence', async () => {
    const begun = await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'benchmark' });
    await ok(p, 'get_rules', { session_id: begun.session_id }); // seq 2
    const run = await ok(p, 'run_test', {
      session_id: begun.session_id,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 1,
    }); // seq 3
    // Test runs use the protocol time-trial seed, so a 3-lap public test is exactly the scored run.
    expect(run.telemetry.seed).toBe(PADDOCK_STANDARD_V1.time_trial.seed);
  });

  it('run_test returns a summary without trace, with time lost against the reference', async () => {
    const sid = await begin();
    const run = await ok(p, 'run_test', {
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

    const full = await ok(p, 'get_telemetry', { session_id: sid, test_run_id: run.test_run_id });
    expect(full.telemetry.trace).toBeDefined();
    expect(full.telemetry.reference).toEqual(run.telemetry.reference);
    expect(full.design).toEqual(minimalDesign);
    expect(run.reference_note).toBeUndefined();
    expect(full.reference_note).toBeUndefined();

    const other = await begin();
    expect(
      (await refused(p, 'get_telemetry', { session_id: other, test_run_id: run.test_run_id })).code,
    ).toBe('not_found');
  });

  it('leaves time_lost_s and reference out when there is no reference baseline', async () => {
    p.removeEntry('baseline-reference');
    const sid = await begin();
    const run = await ok(p, 'run_test', {
      session_id: sid,
      design: minimalDesign,
      track_id: 'charlie-loop',
      laps: 1,
    });
    expect(run.telemetry.reference).toBeUndefined();
    for (const c of run.telemetry.corners) expect(c.time_lost_s).toBeUndefined();
    expect(run.reference_note).toMatch(/No reference lap is available yet/);
    const tel = await ok(p, 'get_telemetry', { session_id: sid, test_run_id: run.test_run_id });
    expect(tel.reference_note).toBe(run.reference_note);
  });

  it('get_rules says what the score is, without naming held-out tracks', async () => {
    const begun = await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'benchmark' });
    const rules = await ok(p, 'get_rules', { session_id: begun.session_id });
    expect(rules.scoring).toMatchObject({
      time_trial: { laps: 3, standing_start: true, alone_on_track: true, contact: false },
      tracks: { public: 3, held_out: 5, total: 8, held_out_visible_before_submission: false },
      dnf_seconds_per_lap: 300,
      track_limits: {
        penalty_s_per_excursion: p.ruleset.components.environment.track_limits_penalty_s,
        included_in_score: true,
      },
      public_test_reproduces_score: true,
      test_runs: { budget: 20, unused_runs_earn_nothing: true, carry_over: false },
    });
    expect(rules.scoring.summary.join(' ')).toMatch(/3-lap time trial from a standing start/);
    expect(begun.message).toMatch(
      /Your score is the total of 3-lap standing-start time trials on 8 tracks/,
    );
    expect(begun.message).toMatch(/verification is self_declared/);
    expect(begun).not.toHaveProperty('benchmark_run');
    // Nothing an agent sees before submitting names a held-out track or its seed.
    const run = await ok(p, 'run_test', {
      session_id: begun.session_id,
      design: referenceDesign,
      track_id: 'alpha-ring',
    });
    const tel = await ok(p, 'get_telemetry', {
      session_id: begun.session_id,
      test_run_id: run.test_run_id,
    });
    const seen = JSON.stringify([begun, rules, run, tel]);
    for (const lt of p.tracks.heldOutTracks()) expect(seen).not.toContain(lt.track.id);
    for (const seed of PADDOCK_STANDARD_V1.held_out_seeds) expect(seen).not.toContain(String(seed));
  });

  it('a 3-lap public run_test is exactly the time the entry scores on that track', async () => {
    const sid = await begin();
    const runs = new Map<string, number>();
    for (const track of ['alpha-ring', 'bravo-oval', 'charlie-loop']) {
      const r = await ok(p, 'run_test', {
        session_id: sid,
        design: referenceDesign,
        track_id: track,
      });
      expect(r.result.lap_times_s).toHaveLength(3);
      expect(r.result.total_time_s).toBe(r.telemetry.total_time_s);
      expect(r.result.lap_penalties_s).toHaveLength(3);
      runs.set(track, r.result.total_time_s);
      const v = await ok(p, 'validate_design', { session_id: sid, design: referenceDesign });
      expect(r.design).toEqual({
        cost_total: v.cost.total,
        cost_cap: v.cost.cap,
        points_remaining: v.cost.remaining,
        mass_kg: v.mass_kg ?? null,
      });
    }
    const { entry } = await ok(p, 'submit_entry', {
      session_id: sid,
      build_log: { entries: [] },
      design: referenceDesign,
      name: 'Same',
      notes: 'n',
    });
    const row = (await p.settledStandings()).rows.find((x) => x.entry.id === entry.id);
    for (const [track, total] of runs) {
      expect(row?.tracks.find((t) => t.track_id === track)?.scored_time_s).toBe(total);
    }
  });

  it('get_telemetry returns a compact view by default and selects sections on request', async () => {
    const sid = await begin('free_play');
    const run = await ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'bravo-oval',
    });
    const compact = await ok(p, 'get_telemetry', { session_id: sid, test_run_id: run.test_run_id });
    const full = await ok(p, 'get_telemetry', {
      session_id: sid,
      test_run_id: run.test_run_id,
      trace_step_m: 0,
    });
    const size = (x: unknown) => JSON.stringify(x).length;
    expect(compact.sections).toEqual(['laps', 'corners', 'incidents', 'trace']);
    expect(compact.trace_step_m).toBeGreaterThanOrEqual(20);
    expect(full.trace_step_m).toBeLessThan(compact.trace_step_m as number);
    expect(size(compact)).toBeLessThan(size(full) / 2);
    expect(size(compact)).toBeLessThan(12_000);
    expect(compact.telemetry.trace?.speed_kph.length).toBeLessThan(
      full.telemetry.trace?.speed_kph.length ?? 0,
    );
    // Deterministic: the same request gives the same bytes.
    expect(await ok(p, 'get_telemetry', { session_id: sid, test_run_id: run.test_run_id })).toEqual(
      compact,
    );
    const lapsOnly = await ok(p, 'get_telemetry', {
      session_id: sid,
      test_run_id: run.test_run_id,
      sections: ['laps'],
    });
    expect(lapsOnly.telemetry.laps).toBeDefined();
    expect(lapsOnly.telemetry).not.toHaveProperty('trace');
    expect(lapsOnly.telemetry).not.toHaveProperty('corners');
    expect(lapsOnly.telemetry.total_time_s).toBe(run.telemetry.total_time_s);
    expect(
      (
        await refused(p, 'get_telemetry', {
          session_id: sid,
          test_run_id: run.test_run_id,
          sections: ['x'],
        })
      ).code,
    ).toBe('invalid_arguments');
  });
});

describe('visibility', () => {
  it('benchmark mode hides held-out tracks and the garage until submission', async () => {
    const sid = await begin();
    const tracks = (await ok(p, 'list_tracks', { session_id: sid })).tracks;
    expect(tracks.map((t) => t.id)).toEqual(['alpha-ring', 'bravo-oval', 'charlie-loop']);

    const heldOutId = p.tracks.heldOutTracks()[0]?.track.id as string;
    expect(heldOutId).toBeTruthy();
    const hidden = await refused(p, 'get_track', { session_id: sid, track_id: heldOutId });
    const missing = await refused(p, 'get_track', { session_id: sid, track_id: 'gen-999' });
    expect(hidden.code).toBe('unknown_track');
    expect(hidden.message.replace(heldOutId, 'X')).toBe(missing.message.replace('gen-999', 'X'));
    expect(
      (
        await refused(p, 'run_test', {
          session_id: sid,
          design: referenceDesign,
          track_id: heldOutId,
        })
      ).code,
    ).toBe('unknown_track');

    for (const tool of ['list_entries', 'get_standings']) {
      expect(await refused(p, tool, { session_id: sid })).toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining('submit'),
      });
    }
    expect(
      (await refused(p, 'get_entry', { session_id: sid, entry_id: 'baseline-reference' })).code,
    ).toBe('forbidden');
    expect(
      (
        await refused(p, 'start_race', {
          session_id: sid,
          entry_ids: ['baseline-reference', 'baseline-random'],
          track_id: 'alpha-ring',
        })
      ).code,
    ).toBe('forbidden');
    expect((await refused(p, 'get_results', { session_id: sid })).code).toBe('forbidden');

    await ok(p, 'submit_entry', {
      session_id: sid,
      build_log: { entries: [] },
      design: referenceDesign,
      name: 'Mock',
      notes: 'Reference copy.',
    });
    const after = (await ok(p, 'list_tracks', { session_id: sid })).tracks;
    expect(after.filter((t) => t.held_out)).toHaveLength(5);
    expect(
      (await ok(p, 'get_track', { session_id: sid, track_id: heldOutId })).track.held_out,
    ).toBe(true);
    expect((await ok(p, 'list_entries', { session_id: sid })).entries.length).toBe(5);
    expect((await ok(p, 'get_standings', { session_id: sid })).rows.length).toBe(5);
    expect((await refused(p, 'get_results', { session_id: sid })).code).toBe('forbidden');
  });

  it('free play sees every track and can race once it has submitted', async () => {
    const sid = await begin('free_play');
    expect((await ok(p, 'list_tracks', { session_id: sid })).tracks).toHaveLength(8);
    const track = await ok(p, 'get_track', { session_id: sid, track_id: 'alpha-ring' });
    expect(track.geometry).toBeUndefined();
    expect(track.corners.length).toBe(track.track.corner_count);
    const field = {
      session_id: sid,
      entry_ids: ['baseline-reference', 'baseline-random', 'baseline-optimizer-20'],
      track_id: 'bravo-oval',
      laps: 2,
      seed: 42,
    };
    // Every car carries its stewards' penalty, so races wait until this session has submitted.
    const early = await refused(p, 'start_race', field);
    expect(early.code).toBe('forbidden');
    expect(early.message).toMatch(/once you have submitted/);
    expect((await refused(p, 'get_results', { session_id: sid })).code).toBe('forbidden');
    await ok(p, 'submit_entry', {
      session_id: sid,
      design: referenceDesign,
      name: 'Free',
      notes: 'Reference copy.',
    });
    const race = await ok(p, 'start_race', {
      session_id: sid,
      entry_ids: ['baseline-reference', 'baseline-random', 'baseline-optimizer-20'],
      track_id: 'bravo-oval',
      laps: 2,
      seed: 42,
    });
    expect(race.result.classification).toHaveLength(3);
    expect(race.race.source).toBe('agent');
    expect(await ok(p, 'get_results', { session_id: sid, race_id: race.race.id })).toEqual(race);
  });
});

describe('submission and the build history', () => {
  it('freezes the entry, writes the file, and closes the session', async () => {
    const begun = await ok(p, 'begin_session', {
      model: 'mock-model',
      harness: 'mock-harness',
      mode: 'benchmark',
    });
    const sid = begun.session_id;
    await ok(p, 'get_rules', { session_id: sid });
    await refused(p, 'validate_design', { session_id: sid });
    await ok(p, 'validate_design', { session_id: sid, design: { engine: 'big' } });
    await ok(p, 'validate_design', { session_id: sid, design: overBudget });
    const run = await ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 2,
    });
    await refused(p, 'run_test', { session_id: sid, design: 'fast car', track_id: 'alpha-ring' });
    await refused(p, 'submit_entry', {
      session_id: sid,
      build_log: { entries: [] },
      design: referenceDesign,
      name: '',
      notes: 'x',
    });
    const { entry } = await ok(p, 'submit_entry', {
      session_id: sid,
      build_log: { entries: [] },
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
      session_id: begun.public_session_id,
      test_runs_used: 1,
      test_budget: 20,
    });
    expect(file.build_history.map((i) => [i.seq, i.tool, i.ok])).toEqual([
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
    const h = file.build_history;
    expect(h[3]).toMatchObject({ rejected_design: { engine: 'big' }, valid: false });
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

    expect(
      (
        await refused(p, 'run_test', {
          session_id: sid,
          design: referenceDesign,
          track_id: 'alpha-ring',
        })
      ).code,
    ).toBe('session_closed');
    expect(
      (
        await refused(p, 'submit_entry', {
          session_id: sid,
          build_log: { entries: [] },
          design: minimalDesign,
          name: 'Second',
          notes: 'Another one.',
        })
      ).code,
    ).toBe('session_closed');
    const detail = getSessionDetail(p, begun.public_session_id);
    expect(detail.session).toMatchObject({ status: 'submitted', entry_id: entry.id });
    expect(detail.log.length).toBe(11);
  });

  it('refuses an invalid final design with the validation details', async () => {
    const sid = await begin();
    const err = await refused(p, 'submit_entry', {
      session_id: sid,
      build_log: { entries: [] },
      design: overBudget,
      name: 'Too much',
      notes: 'Everything maxed.',
    });
    expect(err.code).toBe('invalid_design');
    expect(err.details).toMatchObject({ valid: false });
  });

  it('rejects unknown arguments with the list of accepted ones', async () => {
    const sid = await begin();
    const err = await refused(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'alpha-ring',
      seed: 7,
    });
    expect(err.code).toBe('invalid_arguments');
    expect(err.message).toMatch(/"seed"/);
  });

  // Finding 7: a submit racing a charged run of the same session must not freeze
  // a history that omits that run.
  it('serializes calls of one session so a submit never freezes a partial history', async () => {
    const sid = await begin();
    const calls = [
      callTool(p, 'run_test', {
        session_id: sid,
        design: referenceDesign,
        track_id: 'alpha-ring',
        laps: 1,
      }),
      callTool(p, 'run_test', {
        session_id: sid,
        design: minimalDesign,
        track_id: 'bravo-oval',
        laps: 2,
        build_log: { entries: [] },
      }),
      callTool(p, 'submit_entry', {
        session_id: sid,
        build_log: { entries: [] },
        design: referenceDesign,
        name: 'Race',
        notes: 'n',
      }),
      callTool(p, 'run_test', {
        session_id: sid,
        design: referenceDesign,
        track_id: 'alpha-ring',
        laps: 1,
      }),
    ];
    const outcomes = await Promise.all(calls);
    expect(outcomes.map((o) => o.ok)).toEqual([true, true, true, false]);
    const entry = (outcomes[2] as { ok: true; result: { entry: Entry } }).result.entry;
    const runs = entry.build_history.filter((i) => i.tool === 'run_test' && i.ok);
    expect(runs).toHaveLength(2);
    expect(entry.test_runs_used).toBe(2);
    for (const r of runs) expect(r.test_run_id).toBeTruthy();
    expect(entry.build_history.map((i) => i.seq)).toEqual([1, 2, 3, 4]);
  });
});

// Finding 2: the id that authorizes a session is a secret, separate from the public id.
describe('session secret and public id', () => {
  it('keeps the secret out of every public surface', async () => {
    const events: WsEvent[] = [];
    p.events.on((e) => events.push(e));
    const begun = await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'free_play' });
    const secret = begun.session_id;
    const publicId = begun.public_session_id;
    expect(secret).not.toBe(publicId);
    expect(secret.length).toBeGreaterThanOrEqual(40);
    await ok(p, 'run_test', {
      session_id: secret,
      design: referenceDesign,
      track_id: 'alpha-ring',
      laps: 1,
    });
    const { entry } = await ok(p, 'submit_entry', {
      session_id: secret,
      design: referenceDesign,
      name: 'S',
      notes: 'n',
    });

    // The public id does not authorize anything.
    expect((await refused(p, 'get_rules', { session_id: publicId })).code).toBe('unknown_session');

    expect(listSessions(p).map((s) => s.id)).toContain(publicId);
    expect(entry.session_id).toBe(publicId);
    const surfaces = [
      JSON.stringify(events),
      JSON.stringify(listSessions(p)),
      JSON.stringify(getSessionDetail(p, publicId)),
      readFileSync(p.entryPath(entry.id), 'utf8'),
      JSON.stringify(p.db.prepare('SELECT * FROM calls').all()),
      JSON.stringify(p.db.prepare('SELECT * FROM sessions').all()),
      ...readdirSync(join(p.dataDir, 'telemetry')).map((f) =>
        gunzipSync(readFileSync(join(p.dataDir, 'telemetry', f))).toString('utf8'),
      ),
    ];
    for (const text of surfaces) expect(text).not.toContain(secret);
  });
});

// Finding 3: a client cannot grant itself free play while a benchmark is locked.
describe('benchmark lock and run tokens', () => {
  it('requires an unused operator run token and forces benchmark mode', async () => {
    const earlier = await begin('free_play');
    p.setBenchmarkLock(true);

    expect(
      await refused(p, 'begin_session', { model: 'm', harness: 'h', mode: 'free_play' }),
    ).toMatchObject({
      code: 'forbidden',
      message: expect.stringContaining('run_token'),
    });
    expect(
      (await refused(p, 'begin_session', { model: 'm', harness: 'h', mode: 'benchmark' })).code,
    ).toBe('forbidden');
    // A session opened before the lock is shut out.
    expect(
      (
        await refused(p, 'run_test', {
          session_id: earlier,
          design: referenceDesign,
          track_id: 'alpha-ring',
        })
      ).code,
    ).toBe('forbidden');

    const { run_token, token } = p.createRunToken({
      model: 'fixed-model',
      harness: 'fixed-harness',
    });
    expect(
      (
        await refused(p, 'begin_session', {
          run_token,
          mode: 'free_play',
          model: 'x',
          harness: 'y',
        })
      ).code,
    ).toBe('forbidden');
    const begun = await ok(p, 'begin_session', { run_token, model: 'claimed', harness: 'claimed' });
    expect(begun).toMatchObject({
      mode: 'study',
      verification: 'operator_locked',
      benchmark_run: true,
      test_budget: 20,
    });
    expect((await refused(p, 'begin_session', { run_token })).code).toBe('forbidden');
    expect(p.listRunTokens()).toEqual([
      expect.objectContaining({ id: token.id, session_id: begun.public_session_id }),
    ]);

    const sid = begun.session_id;
    expect((await ok(p, 'list_tracks', { session_id: sid })).tracks.every((t) => !t.held_out)).toBe(
      true,
    );
    expect(
      (
        await refused(p, 'start_race', {
          session_id: sid,
          entry_ids: ['baseline-random', 'baseline-reference'],
          track_id: 'alpha-ring',
        })
      ).code,
    ).toBe('forbidden');
    const { entry } = await ok(p, 'submit_entry', {
      session_id: sid,
      build_log: { entries: [] },
      design: referenceDesign,
      name: 'Locked',
      notes: 'n',
    });
    expect(entry.agent).toMatchObject({ model: 'fixed-model', harness: 'fixed-harness' });
    expect(p.getEntry(entry.id).verification).toBe('operator_locked');
    expect(p.summarize(entry).verification).toBe('operator_locked');
    // The deprecated flag is no longer sent anywhere but begin_session.
    expect(p.getEntry(entry.id)).not.toHaveProperty('benchmark_run');
    expect(p.summarize(entry)).not.toHaveProperty('benchmark_run');
    expect(getSessionDetail(p, begun.public_session_id).session).toMatchObject({
      verification: 'operator_locked',
    });
    expect(getSessionDetail(p, begun.public_session_id).session).not.toHaveProperty(
      'benchmark_run',
    );

    p.setBenchmarkLock(false);
    expect(
      (await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'free_play' })).mode,
    ).toBe('free_play');
  });

  it('hides held-out tracks from free play sessions while locked', async () => {
    const free = await begin('free_play');
    expect((await ok(p, 'list_tracks', { session_id: free })).tracks).toHaveLength(8);
    p.setBenchmarkLock(true);
    const { run_token } = p.createRunToken();
    const sid = (await ok(p, 'begin_session', { run_token, model: 'm', harness: 'h' })).session_id;
    const heldOut = p.tracks.heldOutTracks()[0]?.track.id as string;
    expect((await refused(p, 'get_track', { session_id: sid, track_id: heldOut })).code).toBe(
      'unknown_track',
    );
  });
});

// Finding 12: a session never spans two simulator, ruleset, or protocol versions.
describe('session version pins', () => {
  it('expires a session when the server simulator changes', async () => {
    const begun = await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'benchmark' });
    const dir = p.dataDir;
    await p.close();
    const stub = createStubSim();
    const newer: SimEngine = { ...stub, version: () => '9.9.9' };
    p = await openPaddock(dir, { sim: newer });
    const err = await refused(p, 'run_test', {
      session_id: begun.session_id,
      design: referenceDesign,
      track_id: 'alpha-ring',
    });
    expect(err.code).toBe('session_closed');
    expect(err.message).toMatch(/sim_version 0\.0\.0-stub.*sim_version 9\.9\.9/);
    expect(getSessionDetail(p, begun.public_session_id).session).toMatchObject({
      status: 'expired',
      sim_version: '0.0.0-stub',
    });
    expect(
      (
        await refused(p, 'submit_entry', {
          session_id: begun.session_id,
          design: referenceDesign,
          name: 'x',
          notes: 'n',
        })
      ).code,
    ).toBe('session_closed');
  });
});

// Finding 6: one process owns a data directory.
describe('data directory ownership', () => {
  it('refuses a second owner and clears a stale lock', async () => {
    await expect(openPaddock(p.dataDir)).rejects.toBeInstanceOf(DataDirLocked);
    const dir = p.dataDir;
    await p.close();
    // A lock left by a process that no longer exists.
    const { writeFileSync } = await import('node:fs');
    writeFileSync(
      join(dir, 'paddock.lock'),
      JSON.stringify({ pid: 2147483646, port: 1, started_at: '', nonce: 'x' }),
    );
    p = await openPaddock(dir);
    expect(p.lock.port).toBeNull();
  });
});

// Exploit findings 5, 6, and 8: argument checks at the tool boundary.
describe('tool boundary checks', () => {
  it('rejects control and direction characters in labels, names, and notes, naming the field', async () => {
    for (const [field, value] of [
      ['model', 'm\u001b[2J'],
      ['harness', 'h\u0007'],
      ['harness_version', '1‮0'],
      ['model', 'm\u0085'],
      ['harness', 'line\nbreak'],
    ] as const) {
      const err = await refused(p, 'begin_session', {
        model: 'm',
        harness: 'h',
        mode: 'free_play',
        [field]: value,
      });
      expect(err.code).toBe('invalid_arguments');
      expect(err.message).toContain(field);
    }
    const sid = await begin('free_play');
    const badName = await refused(p, 'submit_entry', {
      session_id: sid,
      build_log: { entries: [] },
      design: referenceDesign,
      name: 'Evil\u001b[31m\nFAKE ROW',
      notes: 'n',
    });
    expect(badName).toMatchObject({
      code: 'invalid_arguments',
      message: expect.stringContaining('name'),
    });
    const badNotes = await refused(p, 'submit_entry', {
      session_id: sid,
      build_log: { entries: [] },
      design: referenceDesign,
      name: 'Fine',
      notes: 'ok\u001b[2J',
    });
    expect(badNotes.message).toContain('notes');
    // Newlines and tabs are fine in notes.
    const { entry } = await ok(p, 'submit_entry', {
      session_id: sid,
      build_log: { entries: [] },
      design: referenceDesign,
      name: 'Fine',
      notes: 'Line one.\n\tLine two.',
    });
    expect(entry.notes).toBe('Line one.\n\tLine two.');
    expect(() => p.importEntry({ ...entry, id: 'ctrl-import', name: 'X\u001b' })).toThrow(/name/);
    expect(() => p.createRunToken({ model: 'a\u0007' })).toThrow(/model/);
  });

  it('answers deeply nested arguments with invalid_arguments, not an internal error', async () => {
    const sid = await begin('free_play');
    let deep: unknown = [];
    for (let i = 0; i < 100000; i++) deep = [deep];
    for (const [tool, args] of [
      ['validate_design', { session_id: sid, design: deep }],
      ['run_test', { session_id: sid, design: deep, track_id: 'alpha-ring' }],
      ['get_track', { session_id: sid, track_id: deep }],
    ] as const) {
      expect((await refused(p, tool, args)).code).toBe('invalid_arguments');
    }
    expect((await ok(p, 'get_rules', { session_id: sid })).session.test_runs_used).toBe(0);
  });

  it('does not use up a run token when begin_session fails', async () => {
    p.setBenchmarkLock(true);
    const { run_token } = p.createRunToken();
    expect((await refused(p, 'begin_session', { run_token })).code).toBe('invalid_arguments');
    expect(p.listRunTokens()[0]?.used_at).toBeNull();
    const begun = await ok(p, 'begin_session', { run_token, model: 'm', harness: 'h' });
    expect(p.listRunTokens()[0]?.session_id).toBe(begun.public_session_id);
    expect((await refused(p, 'begin_session', { run_token, model: 'm', harness: 'h' })).code).toBe(
      'forbidden',
    );
  });
});
