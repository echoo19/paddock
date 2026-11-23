import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PADDOCK_STANDARD_V1,
  validate,
  type Entry,
  type RaceRequest,
  type SimEngine,
} from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { computeRatings } from '../src/ratings.js';
import { gauntletSchedule, seededGrid } from '../src/gauntlet.js';
import type { Paddock } from '../src/paddock.js';
import { scoredTime } from '../src/paddock.js';
import { ToolFailure } from '../src/errors.js';
import { ok, openPaddock, readJson, referenceDesign, tempDir, baselinesDir } from './helpers.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

function fresh(label: string, overrides: Parameters<typeof openPaddock>[1] = {}): Paddock {
  const t = tempDir(label);
  const p = openPaddock(t.dir, overrides);
  cleanups.push(t.cleanup);
  cleanups.push(() => p.close());
  return p;
}

function submitAgentEntry(p: Paddock, name = 'Agent Car'): Entry {
  const sid = ok(p, 'begin_session', {
    model: 'mock',
    harness: 'script',
    mode: 'free_play',
  }).session_id;
  const design = {
    ...referenceDesign,
    powertrain: { ...referenceDesign.powertrain, engine_tier: 4 },
    tires: { compound: 'hard' as const, width: 'standard' as const },
    cosmetic: { name },
  };
  return ok(p, 'submit_entry', { session_id: sid, design, name, notes: 'Test entry.' }).entry;
}

function expectFailure(fn: () => unknown, code: string): ToolFailure {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ToolFailure);
    expect((err as ToolFailure).code).toBe(code);
    return err as ToolFailure;
  }
  throw new Error(`expected a ${code} failure`);
}

function ratingsOf(p: Paddock): Record<string, number | null> {
  return Object.fromEntries(p.standings().rows.map((r) => [r.entry.id, r.race_rating]));
}

describe('first run', () => {
  it('loads the baselines and creates a sample race', () => {
    const p = fresh('first-run');
    const entries = p.listEntries();
    expect(entries.map((e) => e.id).sort()).toEqual([
      'baseline-optimizer-20',
      'baseline-optimizer-unlimited',
      'baseline-random',
      'baseline-reference',
    ]);
    expect(entries.every((e) => e.kind === 'baseline')).toBe(true);
    const sample = p.sampleRaceId();
    expect(sample).toBeTruthy();
    const race = p.getRace(sample as string);
    expect(race.race.source).toBe('sample');
    expect(race.result.classification).toHaveLength(4);
    expect(validate.raceResult(race.result).ok).toBe(true);
    expect(validate.replay(p.getRaceReplay(sample as string)).ok).toBe(true);
  });

  it('does not reload a baseline the user removed, and survives a restart', () => {
    const t = tempDir('restart');
    cleanups.push(t.cleanup);
    const p1 = openPaddock(t.dir);
    const sample = p1.sampleRaceId();
    p1.removeEntry('baseline-random');
    p1.close();
    const p2 = openPaddock(t.dir);
    cleanups.push(() => p2.close());
    expect(p2.hasEntry('baseline-random')).toBe(false);
    expect(p2.sampleRaceId()).toBe(sample);
    expect(p2.listEntries()).toHaveLength(3);
  });

  it('works with no baselines and no tracks', () => {
    const empty = tempDir('empty');
    cleanups.push(empty.cleanup);
    const p = fresh('no-baselines', {
      baselinesDir: join(empty.dir, 'missing'),
      tracksDir: join(empty.dir, 'no-tracks'),
    });
    expect(p.listEntries()).toEqual([]);
    expect(p.sampleRaceId()).toBeUndefined();
    const standings = p.standings();
    expect(standings.rows).toEqual([]);
    expect(standings.protocol.tracks.every((t) => t.held_out)).toBe(true);
  });

  it('marks files from the baselines directory as baselines', () => {
    const dir = tempDir('baseline-kind');
    cleanups.push(dir.cleanup);
    const src = readJson<Entry>(join(baselinesDir, 'baseline-random.json'));
    mkdirSync(join(dir.dir, 'b'), { recursive: true });
    writeFileSync(
      join(dir.dir, 'b', 'x.json'),
      JSON.stringify({ ...src, id: 'odd-one', kind: 'agent' }),
    );
    const p = fresh('baseline-kind-data', { baselinesDir: join(dir.dir, 'b') });
    expect(p.getEntry('odd-one').entry.kind).toBe('baseline');
  });
});

describe('garage', () => {
  it('exports and re-imports an entry as the same file', () => {
    const p = fresh('export');
    const entry = submitAgentEntry(p);
    const exported = p.getEntryFile(entry.id);
    expect(p.importEntry(exported)).toEqual({ entry: exported, created: false });

    const other = fresh('import-target');
    const imported = other.importEntry(JSON.parse(JSON.stringify(exported)));
    expect(imported.created).toBe(true);
    expect(readFileSync(other.entryPath(entry.id), 'utf8')).toBe(
      readFileSync(p.entryPath(entry.id), 'utf8'),
    );
  });

  it('refuses to import a changed entry under an existing id', () => {
    const p = fresh('frozen-import');
    const entry = submitAgentEntry(p);
    const before = readFileSync(p.entryPath(entry.id), 'utf8');
    for (const changed of [
      { ...entry, notes: 'edited' },
      { ...entry, name: 'Renamed' },
      { ...entry, agent: { ...entry.agent, model: 'someone-else' } },
      { ...entry, design: { ...entry.design, aero: { front_wing_pct: 1, rear_wing_pct: 1 } } },
    ]) {
      expectFailure(() => p.importEntry(changed), 'conflict');
    }
    expect(readFileSync(p.entryPath(entry.id), 'utf8')).toBe(before);
  });

  it('refuses schema-invalid entries, other rulesets, and invalid designs', () => {
    const p = fresh('bad-import');
    const entry = submitAgentEntry(p);
    const fresh2 = { ...entry, id: 'new-entry' };
    expectFailure(() => p.importEntry({ ...fresh2, format: 'v0' }), 'invalid_arguments');
    expectFailure(() => p.importEntry({ ...fresh2, ruleset: 'formula-b-v9' }), 'invalid_arguments');
    expectFailure(
      () =>
        p.importEntry({
          ...fresh2,
          design: {
            ...fresh2.design,
            powertrain: { ...fresh2.design.powertrain, engine_tier: 5, drivetrain: 'AWD' },
            tires: { compound: 'soft', width: 'wide' },
          },
        }),
      'invalid_design',
    );
    expect(p.hasEntry('new-entry')).toBe(false);
  });

  it('archive hides an entry from races and standings but keeps the file', () => {
    const p = fresh('archive');
    const entry = submitAgentEntry(p);
    p.archiveEntry(entry.id, true);
    expect(existsSync(p.entryPath(entry.id))).toBe(true);
    expect(p.listEntries().map((e) => e.id)).not.toContain(entry.id);
    expect(p.listEntries({ includeArchived: true }).find((e) => e.id === entry.id)?.archived).toBe(
      true,
    );
    expect(p.standings().rows.map((r) => r.entry.id)).not.toContain(entry.id);
    expectFailure(
      () =>
        p.startRace(
          { entry_ids: [entry.id, 'baseline-random'], track_id: 'alpha-ring' },
          { source: 'manual', heldOutVisible: true },
        ),
      'forbidden',
    );
    expectFailure(() => p.startGauntlet(entry.id), 'forbidden');
    p.archiveEntry(entry.id, false);
    expect(p.standings().rows.map((r) => r.entry.id)).toContain(entry.id);
  });
});

describe('races', () => {
  it('stores the full request, survives entry removal, and verifies', () => {
    const p = fresh('races');
    const entry = submitAgentEntry(p);
    const detail = p.startRace(
      {
        entry_ids: [entry.id, 'baseline-reference', 'baseline-random'],
        track_id: 'bravo-oval',
        laps: 2,
        seed: 99,
      },
      { source: 'manual', heldOutVisible: true },
    );
    const request: RaceRequest = p.getRaceRequest(detail.race.id);
    expect(request.cars.map((c) => c.car_id)).toEqual(
      seededGrid([entry.id, 'baseline-reference', 'baseline-random'], 99),
    );
    expect(detail.result.grid).toEqual(request.cars.map((c) => c.car_id));
    expect(request).toMatchObject({ laps: 2, seed: 99, contact: true });
    expect(request.ruleset.id).toBe('formula-a-v1');
    expect(request.track.id).toBe('bravo-oval');
    expect(request.cars.find((c) => c.car_id === entry.id)?.design).toEqual(entry.design);
    expect(request).not.toHaveProperty('record_replay');

    p.removeEntry(entry.id);
    expect(
      p.getRace(detail.race.id).race.cars.find((c) => c.entry_id === entry.id)?.in_garage,
    ).toBe(false);
    const v = p.verifyRace(detail.race.id);
    expect(v).toMatchObject({ match: true, stored_hash: detail.result.result_hash });
  });

  it('verify reports a mismatch when the simulator disagrees', () => {
    const t = tempDir('verify-mismatch');
    cleanups.push(t.cleanup);
    const p1 = openPaddock(t.dir);
    const raceId = p1.sampleRaceId() as string;
    p1.close();
    const stub = createStubSim();
    const lying: SimEngine = {
      ...stub,
      runRace: (req) => {
        const out = stub.runRace(req);
        return { ...out, result: { ...out.result, result_hash: 'f'.repeat(64) } };
      },
    };
    const p2 = openPaddock(t.dir, { sim: lying });
    cleanups.push(() => p2.close());
    expect(p2.verifyRace(raceId)).toMatchObject({ match: false, recomputed_hash: 'f'.repeat(64) });
  });

  it('checks race arguments', () => {
    const p = fresh('race-args');
    const run = (args: Record<string, unknown>) => () =>
      p.startRace(args, { source: 'manual', heldOutVisible: true });
    expectFailure(
      run({ entry_ids: ['baseline-random'], track_id: 'alpha-ring' }),
      'invalid_arguments',
    );
    expectFailure(
      run({ entry_ids: ['baseline-random', 'baseline-random'], track_id: 'alpha-ring' }),
      'invalid_arguments',
    );
    expectFailure(
      run({ entry_ids: ['baseline-random', 'nobody'], track_id: 'alpha-ring' }),
      'not_found',
    );
    expectFailure(
      run({ entry_ids: ['baseline-random', 'baseline-reference'], track_id: 'x' }),
      'unknown_track',
    );
    expectFailure(
      run({
        entry_ids: ['baseline-random', 'baseline-reference'],
        track_id: 'alpha-ring',
        laps: 0,
      }),
      'invalid_arguments',
    );
    expectFailure(
      run({
        entry_ids: ['baseline-random', 'baseline-reference'],
        track_id: 'alpha-ring',
        seed: -1,
      }),
      'invalid_arguments',
    );
  });
});

describe('gauntlet schedule', () => {
  const ids = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7', 'h8', 'i9', 'j10'];
  const params = { schedule_version: 1, seeds_per_track: 3, field_size: 8, laps: 3, contact: true };

  it('is a pure function of the entry, the garage set, and the tracks', () => {
    const a = gauntletSchedule('c3', ids, ['t1', 't2'], params);
    const b = gauntletSchedule('c3', [...ids].reverse(), ['t1', 't2'], params);
    expect(b).toEqual(a);
    expect(a).toHaveLength(6);
    for (const race of a) {
      expect(race.entry_ids).toHaveLength(8);
      expect(race.entry_ids).toContain('c3');
      expect(new Set(race.entry_ids).size).toBe(8);
      expect(race.seed).toBeGreaterThanOrEqual(0);
      expect(race.seed).toBeLessThanOrEqual(4294967295);
    }
    expect(new Set(a.map((r) => r.seed)).size).toBe(6);
    expect(gauntletSchedule('c3', ids.slice(0, 9), ['t1', 't2'], params)).not.toEqual(a);
    expect(
      gauntletSchedule('c3', ids, ['t1', 't2'], { ...params, schedule_version: 2 }),
    ).not.toEqual(a);
  });

  it('uses the whole garage when it is smaller than the field', () => {
    const s = gauntletSchedule('a1', ['a1', 'b2', 'c3'], ['t1'], params);
    expect(s.every((r) => r.entry_ids.length === 3)).toBe(true);
  });
});

describe('ratings', () => {
  const races = [
    { result_hash: 'h1', order: ['a', 'b', 'c'] },
    { result_hash: 'h2', order: ['b', 'a', 'c'] },
    { result_hash: 'h3', order: ['a', 'c'] },
    { result_hash: 'h4', order: ['c', 'b', 'a', 'd'] },
  ];
  const all = new Set(['a', 'b', 'c', 'd']);

  it('does not depend on race order and counts identical results once', () => {
    const r1 = computeRatings(races, all);
    const r2 = computeRatings([...races].reverse(), all);
    const r3 = computeRatings([...races, races[0] as (typeof races)[0]], all);
    expect([...r2]).toEqual([...r1]);
    expect([...r3]).toEqual([...r1]);
    expect(r1.get('a')?.rating).toBeGreaterThan(r1.get('d')?.rating as number);
    expect(r1.get('a')?.rated_races).toBe(4);
  });

  it('drops the races of inactive entries', () => {
    const without = computeRatings(races, new Set(['a', 'b', 'c']));
    expect(without.has('d')).toBe(false);
    expect(without.get('a')?.rated_races).toBe(3);
    const manual = computeRatings(races.slice(0, 3), new Set(['a', 'b', 'c']));
    expect([...without]).toEqual([...manual]);
  });
});

describe('standings and scoring', () => {
  it('scores a DNF as the full time limit', () => {
    expect(scoredTime({ status: 'dnf', total_time_s: 12 }, 3, 300)).toBe(900);
    expect(scoredTime({ status: 'finished', total_time_s: 123.4 }, 3, 300)).toBe(123.4);

    const stub = createStubSim();
    const dnfOnOval: SimEngine = {
      ...stub,
      runTimeTrial: (req) => {
        const out = stub.runTimeTrial(req);
        if (req.track.id !== 'bravo-oval' || req.car_id !== 'baseline-random') return out;
        return { ...out, telemetry: { ...out.telemetry, status: 'dnf', total_time_s: 12.5 } };
      },
    };
    const p = fresh('dnf', { sim: dnfOnOval });
    const row = p.standings().rows.find((r) => r.entry.id === 'baseline-random');
    const oval = row?.tracks.find((t) => t.track_id === 'bravo-oval');
    expect(oval).toMatchObject({ status: 'dnf', total_time_s: 12.5, scored_time_s: 900 });
    const sum = row?.tracks.reduce((s, t) => s + t.scored_time_s, 0) ?? 0;
    expect(row?.time_trial_score_s).toBeCloseTo(sum, 3);
  });

  it('scores every protocol track, ranks by time, and computes gap closed', () => {
    const p = fresh('standings');
    const s = p.standings();
    expect(s.protocol.tracks.map((t) => t.id).slice(0, 3)).toEqual([
      'alpha-ring',
      'bravo-oval',
      'charlie-loop',
    ]);
    expect(s.protocol.tracks.filter((t) => t.held_out)).toHaveLength(
      PADDOCK_STANDARD_V1.held_out_seeds.length,
    );
    for (const row of s.rows) expect(row.tracks).toHaveLength(8);
    const scores = s.rows.map((r) => r.time_trial_score_s as number);
    expect([...scores].sort((a, b) => a - b)).toEqual(scores);
    const random = s.rows.find((r) => r.entry.id === 'baseline-random');
    const best = s.rows.find((r) => r.entry.id === 'baseline-optimizer-unlimited');
    expect(random?.gap_closed_pct).toBe(0);
    expect(best?.gap_closed_pct).toBe(100);
    expect(s.baselines.random?.entry_id).toBe('baseline-random');
    const ref = s.rows.find((r) => r.entry.id === 'baseline-reference');
    const zero = s.baselines.random?.time_trial_score_s as number;
    const hundred = s.baselines.optimizer_unlimited?.time_trial_score_s as number;
    expect(ref?.gap_closed_pct).toBeCloseTo(
      ((zero - (ref?.time_trial_score_s as number)) / (zero - hundred)) * 100,
      1,
    );
    // Entry summaries now carry the cached headline stats.
    const summary = p.listEntries().find((e) => e.id === 'baseline-reference');
    expect(summary?.stats.time_trial_score_s).toBe(ref?.time_trial_score_s);
    expect(summary?.stats.best_laps).toHaveLength(3);
  });
});

describe('gauntlet, removal, and re-adding', () => {
  it('reproduces the earlier ratings exactly after remove and re-add', async () => {
    const p = fresh('readd');
    const entry = submitAgentEntry(p, 'Gauntlet Car');
    const job = p.startGauntlet(entry.id);
    expect(job.status).toBe('queued');
    expect(job.total).toBe(3 * 2);
    const done = await p.waitForGauntlet(job.job_id);
    expect(done.status).toBe('done');
    expect(done.race_ids).toHaveLength(6);
    expect(done.summary).toMatchObject({ entry_id: entry.id, races: 6 });
    expect(done.summary?.race_rating).not.toBeNull();

    const before = ratingsOf(p);
    expect(before[entry.id]).not.toBeNull();
    const exported = JSON.parse(JSON.stringify(p.getEntryFile(entry.id))) as Entry;

    p.removeEntry(entry.id);
    const removed = ratingsOf(p);
    expect(removed).not.toHaveProperty(entry.id);
    expect(removed).not.toEqual(
      Object.fromEntries(Object.entries(before).filter(([k]) => k !== entry.id)),
    );

    expect(p.importEntry(exported).created).toBe(true);
    const again = await p.waitForGauntlet(p.startGauntlet(entry.id).job_id);
    expect(again.status).toBe('done');
    expect(again.race_ids).toEqual(done.race_ids);
    expect(ratingsOf(p)).toEqual(before);
    for (const id of again.race_ids) expect(p.verifyRace(id).match).toBe(true);
  });

  it('reports progress events and refuses a lone entry', async () => {
    const p = fresh('gauntlet-events', { baselinesDir: null });
    const entry = submitAgentEntry(p);
    expectFailure(() => p.startGauntlet(entry.id), 'forbidden');
    submitAgentEntry(p, 'Second Car');
    const events: string[] = [];
    p.events.on((e) => events.push(e.type));
    const job = p.startGauntlet(entry.id);
    const done = await p.waitForGauntlet(job.job_id);
    expect(done.status).toBe('done');
    expect(events.filter((t) => t === 'gauntlet_progress')).toHaveLength(done.total);
    expect(events).toContain('gauntlet_finished');
    expect(events).toContain('standings_changed');
  });
});
