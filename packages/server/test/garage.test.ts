import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PADDOCK_STANDARD_V1,
  validate,
  type Entry,
  type EntrySummary,
  type RaceRequest,
  type SimEngine,
} from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { computeRatings } from '../src/ratings.js';
import { gauntletSchedule, seededGrid } from '../src/gauntlet.js';
import type { Paddock } from '../src/paddock.js';
import { scoredTime } from '../src/paddock.js';
import { ToolFailure } from '../src/errors.js';
import {
  ok,
  openPaddock,
  readJson,
  referenceDesign,
  refused,
  rulesetPath,
  tempDir,
  baselinesDir,
} from './helpers.js';
import { canonicalJson, sha256Hex } from '../src/util.js';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function fresh(
  label: string,
  overrides: Parameters<typeof openPaddock>[1] = {},
): Promise<Paddock> {
  const t = tempDir(label);
  cleanups.push(t.cleanup);
  const p = await openPaddock(t.dir, overrides);
  cleanups.push(() => p.close());
  return p;
}

async function submitAgentEntry(p: Paddock, name = 'Agent Car'): Promise<Entry> {
  const sid = (
    await ok(p, 'begin_session', { model: 'mock', harness: 'script', mode: 'free_play' })
  ).session_id;
  const design = {
    ...referenceDesign,
    powertrain: { ...referenceDesign.powertrain, engine_tier: 4 },
    tires: { compound: 'hard' as const, width: 'standard' as const },
    cosmetic: { name },
  };
  return (await ok(p, 'submit_entry', { session_id: sid, design, name, notes: 'Test entry.' }))
    .entry;
}

async function expectFailure(fn: () => unknown, code: string): Promise<ToolFailure> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ToolFailure);
    expect((err as ToolFailure).code).toBe(code);
    return err as ToolFailure;
  }
  throw new Error(`expected a ${code} failure`);
}

async function ratingsOf(p: Paddock): Promise<Record<string, number | null>> {
  const s = await p.settledStandings();
  return Object.fromEntries(s.rows.map((r) => [r.entry.id, r.race_rating]));
}

describe('first run', () => {
  it('loads the baselines and creates a sample race', async () => {
    const p = await fresh('first-run');
    const entries = p.listEntries();
    expect(entries.map((e) => e.id).sort()).toEqual([
      'baseline-optimizer-20',
      'baseline-optimizer-unlimited',
      'baseline-random',
      'baseline-reference',
    ]);
    expect(entries.every((e) => e.kind === 'baseline' && e.trusted_baseline)).toBe(true);
    const sample = p.sampleRaceId() as string;
    const race = p.getRace(sample);
    expect(race.race.source).toBe('sample');
    expect(race.result.classification).toHaveLength(4);
    expect(validate.raceResult(race.result).ok).toBe(true);
    expect(validate.replay(p.getRaceReplay(sample)).ok).toBe(true);
  });

  it('does not reload a baseline the user removed, and survives a restart', async () => {
    const t = tempDir('restart');
    cleanups.push(t.cleanup);
    const p1 = await openPaddock(t.dir);
    const sample = p1.sampleRaceId();
    p1.removeEntry('baseline-random');
    await p1.close();
    const p2 = await openPaddock(t.dir);
    cleanups.push(() => p2.close());
    expect(p2.hasEntry('baseline-random')).toBe(false);
    expect(p2.sampleRaceId()).toBe(sample);
    expect(p2.listEntries()).toHaveLength(3);
  });

  it('works with no baselines and no tracks', async () => {
    const empty = tempDir('empty');
    cleanups.push(empty.cleanup);
    const p = await fresh('no-baselines', {
      baselinesDir: join(empty.dir, 'missing'),
      tracksDir: join(empty.dir, 'no-tracks'),
    });
    expect(p.listEntries()).toEqual([]);
    expect(p.sampleRaceId()).toBeUndefined();
    const standings = p.standings();
    expect(standings.rows).toEqual([]);
    expect(standings.protocol.status).toBe('incomplete');
  });
});

describe('garage', () => {
  it('exports and re-imports an entry as the same file', async () => {
    const p = await fresh('export');
    const entry = await submitAgentEntry(p);
    const exported = p.getEntryFile(entry.id);
    expect(p.importEntry(exported)).toEqual({ entry: exported, created: false });
    const other = await fresh('import-target');
    expect(other.importEntry(JSON.parse(JSON.stringify(exported))).created).toBe(true);
    expect(readFileSync(other.entryPath(entry.id), 'utf8')).toBe(
      readFileSync(p.entryPath(entry.id), 'utf8'),
    );
  });

  it('refuses to import a changed entry under an existing id', async () => {
    const p = await fresh('frozen-import');
    const entry = await submitAgentEntry(p);
    const before = readFileSync(p.entryPath(entry.id), 'utf8');
    for (const changed of [
      { ...entry, notes: 'edited' },
      { ...entry, name: 'Renamed' },
      { ...entry, agent: { ...entry.agent, model: 'someone-else' } },
      { ...entry, design: { ...entry.design, aero: { front_wing_pct: 1, rear_wing_pct: 1 } } },
    ]) {
      await expectFailure(() => p.importEntry(changed), 'conflict');
    }
    expect(readFileSync(p.entryPath(entry.id), 'utf8')).toBe(before);
  });

  // Finding 4: removal must not release a frozen id or hand its races to a different car.
  it('keeps a tombstone so a removed id only ever comes back with identical content', async () => {
    const p = await fresh('tombstone');
    const entry = await submitAgentEntry(p);
    await p.waitForGauntlet(p.startGauntlet(entry.id).job_id);
    const exported = JSON.parse(JSON.stringify(p.getEntryFile(entry.id))) as Entry;
    p.removeEntry(entry.id);
    const impostor = {
      ...exported,
      design: { ...exported.design, aero: { front_wing_pct: 10, rear_wing_pct: 12 } },
    };
    const err = await expectFailure(() => p.importEntry(impostor), 'conflict');
    expect(err.message).toMatch(/removed/);
    expect(p.hasEntry(entry.id)).toBe(false);
    expect((await ratingsOf(p))[entry.id]).toBeUndefined();
    expect(p.importEntry(exported).created).toBe(true);
    expect(p.getEntryFile(entry.id)).toEqual(exported);
  });

  it('refuses schema-invalid entries, other rulesets, and invalid designs', async () => {
    const p = await fresh('bad-import');
    const entry = await submitAgentEntry(p);
    const fresh2 = { ...entry, id: 'new-entry' };
    await expectFailure(() => p.importEntry({ ...fresh2, format: 'v0' }), 'invalid_arguments');
    await expectFailure(
      () => p.importEntry({ ...fresh2, ruleset: 'formula-b-v9' }),
      'invalid_arguments',
    );
    await expectFailure(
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

  // Finding 8: only the configured baselines directory decides what a baseline is.
  it('rejects imported files that claim a baseline role', async () => {
    const p = await fresh('fake-baseline');
    const real = readJson<Entry>(join(baselinesDir, 'baseline-random.json'));
    const fake: Entry = {
      ...real,
      id: 'aaa-fake-random',
      name: 'Fake random',
      design: { ...real.design, aero: { front_wing_pct: 5, rear_wing_pct: 5 } },
    };
    const err = await expectFailure(() => p.importEntry(fake), 'forbidden');
    expect(err.message).toMatch(/baselines directory/);
    await expectFailure(
      () => p.importEntry({ ...fake, kind: 'agent', baseline: 'random' }),
      'invalid_arguments',
    );
    const s = await p.settledStandings();
    expect(s.baselines.random?.entry_id).toBe('baseline-random');
    // The trusted baseline itself can be removed and restored from its exported file.
    const garageCopy = JSON.parse(JSON.stringify(p.getEntryFile('baseline-random'))) as Entry;
    p.removeEntry('baseline-random');
    expect(p.importEntry(garageCopy).created).toBe(true);
    expect(p.trustedRole('baseline-random')).toBe('random');
  });

  it('archive hides an entry from races and standings but keeps the file', async () => {
    const p = await fresh('archive');
    const entry = await submitAgentEntry(p);
    p.archiveEntry(entry.id, true);
    expect(existsSync(p.entryPath(entry.id))).toBe(true);
    expect(p.listEntries().map((e) => e.id)).not.toContain(entry.id);
    expect(p.standings().rows.map((r) => r.entry.id)).not.toContain(entry.id);
    await expectFailure(
      () =>
        p.startRace(
          { entry_ids: [entry.id, 'baseline-random'], track_id: 'alpha-ring' },
          { source: 'manual', heldOutVisible: true },
        ),
      'forbidden',
    );
    await expectFailure(() => p.startGauntlet(entry.id), 'forbidden');
    p.archiveEntry(entry.id, false);
    expect(p.standings().rows.map((r) => r.entry.id)).toContain(entry.id);
  });
});

// Finding 5: the database row is the entry's identity; files are materialized from it.
describe('entry storage', () => {
  it('restores a missing entry file from the database and never adopts stray files', async () => {
    const t = tempDir('storage');
    cleanups.push(t.cleanup);
    const p1 = await openPaddock(t.dir);
    const entry = await submitAgentEntry(p1);
    const text = readFileSync(p1.entryPath(entry.id), 'utf8');
    await p1.close();

    // A crash between the database commit and the file write leaves no file.
    rmSync(join(t.dir, 'entries', `${entry.id}.json`));
    // A stray file that was never committed, e.g. from an interrupted older write.
    const stray = { ...entry, id: 'stray-entry', name: 'Stray' };
    writeFileSync(join(t.dir, 'entries', 'stray-entry.json'), JSON.stringify(stray));
    const p2 = await openPaddock(t.dir);
    cleanups.push(() => p2.close());
    expect(readFileSync(p2.entryPath(entry.id), 'utf8')).toBe(text);
    expect(p2.hasEntry('stray-entry')).toBe(false);
    expect(p2.listEntries().map((e) => e.id)).not.toContain('stray-entry');
  });

  it('moves a hand-edited frozen file aside and restores the frozen one', async () => {
    const t = tempDir('edited');
    cleanups.push(t.cleanup);
    const p1 = await openPaddock(t.dir);
    const entry = await submitAgentEntry(p1);
    const text = readFileSync(p1.entryPath(entry.id), 'utf8');
    await p1.close();
    writeFileSync(
      join(t.dir, 'entries', `${entry.id}.json`),
      JSON.stringify({ ...entry, notes: 'edited' }),
    );
    const p2 = await openPaddock(t.dir);
    cleanups.push(() => p2.close());
    expect(readFileSync(p2.entryPath(entry.id), 'utf8')).toBe(text);
    expect(p2.getEntryFile(entry.id).notes).toBe('Test entry.');
    expect(readdirSync(join(t.dir, 'entries')).some((f) => f.includes('.modified-'))).toBe(true);
  });

  it('gives an id to exactly one content even when imports race', async () => {
    const p = await fresh('import-race');
    const entry = await submitAgentEntry(p);
    const base = { ...p.getEntryFile(entry.id), id: 'contested' };
    const a = { ...base, notes: 'A' };
    const b = { ...base, notes: 'B' };
    const results = await Promise.allSettled([
      Promise.resolve().then(() => p.importEntry(a)),
      Promise.resolve().then(() => p.importEntry(b)),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const winner = p.getEntryFile('contested');
    expect(JSON.parse(readFileSync(p.entryPath('contested'), 'utf8'))).toEqual(winner);
  });
});

describe('races', () => {
  it('stores the full request, survives entry removal, and verifies', async () => {
    const p = await fresh('races');
    const entry = await submitAgentEntry(p);
    const ids = [entry.id, 'baseline-reference', 'baseline-random'];
    const detail = await p.startRace(
      { entry_ids: ids, track_id: 'bravo-oval', laps: 2, seed: 99 },
      { source: 'manual', heldOutVisible: true },
    );
    const request: RaceRequest = p.getRaceRequest(detail.race.id);
    expect(request.cars.map((c) => c.car_id)).toEqual(seededGrid(ids, 99));
    expect(detail.result.grid).toEqual(request.cars.map((c) => c.car_id));
    expect(request).toMatchObject({ laps: 2, seed: 99, contact: true });
    expect(request.ruleset.id).toBe('formula-a-v1');
    expect(request.track.id).toBe('bravo-oval');
    expect(request).not.toHaveProperty('record_replay');

    p.removeEntry(entry.id);
    expect(
      p.getRace(detail.race.id).race.cars.find((c) => c.entry_id === entry.id)?.in_garage,
    ).toBe(false);
    expect(await p.verifyRace(detail.race.id)).toMatchObject({
      match: true,
      stored_hash: detail.result.result_hash,
    });
  });

  it('verify reports a mismatch when the simulator disagrees', async () => {
    const t = tempDir('verify-mismatch');
    cleanups.push(t.cleanup);
    const p1 = await openPaddock(t.dir);
    const raceId = p1.sampleRaceId() as string;
    await p1.close();
    const stub = createStubSim();
    const lying: SimEngine = {
      ...stub,
      runRace: (req) => {
        const out = stub.runRace(req);
        return { ...out, result: { ...out.result, result_hash: 'f'.repeat(64) } };
      },
    };
    const p2 = await openPaddock(t.dir, { sim: lying });
    cleanups.push(() => p2.close());
    expect(await p2.verifyRace(raceId)).toMatchObject({
      match: false,
      recomputed_hash: 'f'.repeat(64),
    });
  });

  it('checks race arguments', async () => {
    const p = await fresh('race-args');
    const run = (args: Record<string, unknown>) => () =>
      p.startRace(args, { source: 'manual', heldOutVisible: true });
    await expectFailure(
      run({ entry_ids: ['baseline-random'], track_id: 'alpha-ring' }),
      'invalid_arguments',
    );
    await expectFailure(
      run({ entry_ids: ['baseline-random', 'baseline-random'], track_id: 'alpha-ring' }),
      'invalid_arguments',
    );
    await expectFailure(
      run({ entry_ids: ['baseline-random', 'nobody'], track_id: 'alpha-ring' }),
      'not_found',
    );
    await expectFailure(
      run({ entry_ids: ['baseline-random', 'baseline-reference'], track_id: 'x' }),
      'unknown_track',
    );
    await expectFailure(
      run({
        entry_ids: ['baseline-random', 'baseline-reference'],
        track_id: 'alpha-ring',
        laps: 0,
      }),
      'invalid_arguments',
    );
  });

  it('pages race ids in storage order until exhausted', async () => {
    const p = await fresh('race-ids');
    for (let seed = 1; seed <= 4; seed++) {
      await p.startRace(
        {
          entry_ids: ['baseline-random', 'baseline-reference'],
          track_id: 'alpha-ring',
          laps: 1,
          seed,
        },
        { source: 'manual', heldOutVisible: true },
      );
    }
    const all = p.allRaceIds();
    expect(all).toHaveLength(5);
    const seen: string[] = [];
    let after: string | null = null;
    for (;;) {
      const page = p.raceIdPage(after, 2);
      seen.push(...page.ids);
      if (page.next === null) break;
      after = page.next;
    }
    expect(seen).toEqual(all);
  });
});

// Finding 13: the gauntlet meets every active entry.
describe('gauntlet schedule', () => {
  const params = { schedule_version: 2, seeds_per_track: 5, field_size: 8, laps: 3, contact: true };
  const garage = (n: number) =>
    Array.from({ length: n }, (_, i) => `car-${String(i).padStart(3, '0')}`);

  it('covers the whole active garage for 2, 8, 9, 24, and 40 entries', () => {
    for (const n of [2, 8, 9, 24, 40]) {
      for (const p of [params, { ...params, seeds_per_track: 1 }]) {
        for (const tracks of [['t1', 't2', 't3'], ['t1']]) {
          const ids = garage(n);
          const s = gauntletSchedule('car-000', ids, tracks, p);
          const met = new Set(s.flatMap((r) => r.entry_ids));
          expect(
            [...met].sort(),
            `n=${n} seeds=${p.seeds_per_track} tracks=${tracks.length}`,
          ).toEqual(ids);
          expect(s.length).toBeGreaterThanOrEqual(tracks.length * p.seeds_per_track);
          for (const r of s) {
            expect(r.entry_ids).toContain('car-000');
            expect(r.entry_ids).toHaveLength(Math.min(8, n));
            expect(new Set(r.entry_ids).size).toBe(r.entry_ids.length);
          }
        }
      }
    }
  });

  it('is a pure function of the entry, the garage set, and the tracks', () => {
    const ids = garage(10);
    const a = gauntletSchedule('car-003', ids, ['t1', 't2'], params);
    expect(gauntletSchedule('car-003', [...ids].reverse(), ['t1', 't2'], params)).toEqual(a);
    expect(new Set(a.map((r) => r.seed)).size).toBe(a.length);
    expect(gauntletSchedule('car-003', ids.slice(0, 9), ['t1', 't2'], params)).not.toEqual(a);
    expect(
      gauntletSchedule('car-003', ids, ['t1', 't2'], { ...params, schedule_version: 3 }),
    ).not.toEqual(a);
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
    expect([...computeRatings([...races].reverse(), all)]).toEqual([...r1]);
    expect([...computeRatings([...races, races[0] as (typeof races)[0]], all)]).toEqual([...r1]);
    expect(r1.get('a')?.rating).toBeGreaterThan(r1.get('d')?.rating as number);
  });

  it('drops the races of inactive entries', () => {
    const without = computeRatings(races, new Set(['a', 'b', 'c']));
    expect(without.has('d')).toBe(false);
    expect([...without]).toEqual([...computeRatings(races.slice(0, 3), new Set(['a', 'b', 'c']))]);
  });
});

describe('standings and scoring', () => {
  it('scores a DNF as the full time limit', async () => {
    expect(scoredTime({ status: 'dnf', total_time_s: 12 }, 3, 300)).toBe(900);
    const stub = createStubSim();
    const dnfOnOval: SimEngine = {
      ...stub,
      runTimeTrial: (req) => {
        const out = stub.runTimeTrial(req);
        if (req.track.id !== 'bravo-oval' || req.car_id !== 'baseline-random') return out;
        return { ...out, telemetry: { ...out.telemetry, status: 'dnf', total_time_s: 12.5 } };
      },
    };
    const p = await fresh('dnf', { sim: dnfOnOval });
    const row = (await p.settledStandings()).rows.find((r) => r.entry.id === 'baseline-random');
    expect(row?.tracks.find((t) => t.track_id === 'bravo-oval')).toMatchObject({
      status: 'dnf',
      total_time_s: 12.5,
      scored_time_s: 900,
    });
    expect(row?.time_trial_score_s).toBeCloseTo(
      row?.tracks.reduce((s, t) => s + t.scored_time_s, 0) ?? 0,
      3,
    );
  });

  // Finding 11: standings never simulate inside the request.
  it('returns at once with pending work and announces the scores when they land', async () => {
    const p = await fresh('pending');
    const changed: string[] = [];
    p.events.on((e) => changed.push(e.type));
    const first = p.standings();
    expect(first.pending).toBeGreaterThan(0);
    expect(first.rows.every((r) => r.time_trial_score_s === null)).toBe(true);
    const settled = await p.settledStandings();
    expect(settled.pending).toBe(0);
    expect(settled.rows.every((r) => r.time_trial_score_s !== null)).toBe(true);
    expect(changed).toContain('standings_changed');
  });

  it('scores every protocol track, ranks by time, and computes gap closed', async () => {
    const p = await fresh('standings');
    const s = await p.settledStandings();
    expect(s.protocol.status).toBe('complete');
    expect(s.protocol.tracks.filter((t) => t.held_out)).toHaveLength(
      PADDOCK_STANDARD_V1.held_out_seeds.length,
    );
    for (const row of s.rows) expect(row.tracks).toHaveLength(8);
    const scores = s.rows.map((r) => r.time_trial_score_s as number);
    expect([...scores].sort((a, b) => a - b)).toEqual(scores);
    expect(s.rows.find((r) => r.entry.id === 'baseline-random')?.gap_closed_pct).toBe(0);
    expect(s.rows.find((r) => r.entry.id === 'baseline-optimizer-unlimited')?.gap_closed_pct).toBe(
      100,
    );
    expect(
      p.listEntries().find((e) => e.id === 'baseline-reference')?.stats.best_laps,
    ).toHaveLength(3);
  });

  // Finding 10: a missing held-out track never shortens the published total.
  it('publishes no protocol score when a held-out seed fails or repeats a track', async () => {
    const stub = createStubSim();
    const failing: SimEngine = {
      ...stub,
      generateTrack: (seed) => {
        if (seed === PADDOCK_STANDARD_V1.held_out_seeds[2]) throw new Error('generator broke');
        return stub.generateTrack(seed);
      },
    };
    const p = await fresh('missing-held-out', { sim: failing });
    const s = await p.settledStandings();
    expect(s.protocol.status).toBe('incomplete');
    expect(s.protocol.error).toMatch(/held-out seed 314159.*generator broke|generator broke/);
    expect(s.rows.length).toBe(4);
    expect(s.rows.every((r) => r.time_trial_score_s === null && r.gap_closed_pct === null)).toBe(
      true,
    );
    expect(p.listEntries().every((e) => e.stats.time_trial_score_s === null)).toBe(true);

    const repeating: SimEngine = {
      ...stub,
      generateTrack: () => stub.generateTrack(PADDOCK_STANDARD_V1.held_out_seeds[0]),
    };
    const q = await fresh('repeated-held-out', { sim: repeating });
    const r = await q.settledStandings();
    expect(r.protocol.status).toBe('incomplete');
    expect(r.rows.every((row) => row.time_trial_score_s === null)).toBe(true);
  });
});

describe('gauntlet, removal, and re-adding', () => {
  it('reproduces the earlier ratings exactly after remove and re-add (cached races)', async () => {
    const p = await fresh('readd');
    const entry = await submitAgentEntry(p, 'Gauntlet Car');
    const job = p.startGauntlet(entry.id);
    expect(job.status).toBe('queued');
    expect(job.total).toBe(3 * 2);
    const done = await p.waitForGauntlet(job.job_id);
    expect(done).toMatchObject({ status: 'done', summary: { entry_id: entry.id, races: 6 } });
    const before = await ratingsOf(p);
    expect(before[entry.id]).not.toBeNull();
    const exported = JSON.parse(JSON.stringify(p.getEntryFile(entry.id))) as Entry;

    p.removeEntry(entry.id);
    const removed = await ratingsOf(p);
    expect(removed).not.toHaveProperty(entry.id);
    expect(removed).not.toEqual(
      Object.fromEntries(Object.entries(before).filter(([k]) => k !== entry.id)),
    );

    expect(p.importEntry(exported).created).toBe(true);
    const again = await p.waitForGauntlet(p.startGauntlet(entry.id).job_id);
    expect(again.race_ids).toEqual(done.race_ids);
    expect(await ratingsOf(p)).toEqual(before);
  });

  // Finding 14: the same garage and schedule, simulated into a fresh store, gives the same races and ratings.
  it('reproduces the races and ratings independently in a fresh race store', async () => {
    const a = await fresh('readd-a');
    const entry = await submitAgentEntry(a, 'Independent Car');
    const jobA = await a.waitForGauntlet(a.startGauntlet(entry.id).job_id);
    const racesA = jobA.race_ids.map((id) => ({
      request: a.getRaceRequest(id),
      hash: a.getRace(id).result.result_hash,
    }));
    const ratingsA = await ratingsOf(a);
    const exported = JSON.parse(JSON.stringify(a.getEntryFile(entry.id))) as Entry;

    const b = await fresh('readd-b');
    expect(b.allRaceIds()).toHaveLength(1); // only its own sample race
    b.importEntry(exported);
    const jobB = await b.waitForGauntlet(b.startGauntlet(entry.id).job_id);
    expect(jobB.status).toBe('done');
    expect(jobB.race_ids.filter((id) => jobA.race_ids.includes(id))).toEqual([]);
    const racesB = jobB.race_ids.map((id) => ({
      request: b.getRaceRequest(id),
      hash: b.getRace(id).result.result_hash,
    }));
    expect(racesB.map((r) => r.request.cars.map((c) => c.car_id))).toEqual(
      racesA.map((r) => r.request.cars.map((c) => c.car_id)),
    );
    expect(racesB.map((r) => [r.request.track.id, r.request.seed])).toEqual(
      racesA.map((r) => [r.request.track.id, r.request.seed]),
    );
    expect(racesB.map((r) => r.hash)).toEqual(racesA.map((r) => r.hash));
    expect(await ratingsOf(b)).toEqual(ratingsA);
  });

  it('records gauntlet races in schedule order with progress events', async () => {
    const p = await fresh('gauntlet-events', { baselinesDir: null });
    const entry = await submitAgentEntry(p);
    await expectFailure(() => p.startGauntlet(entry.id), 'forbidden');
    await submitAgentEntry(p, 'Second Car');
    const events: string[] = [];
    p.events.on((e) => events.push(e.type));
    const job = p.startGauntlet(entry.id);
    const plan = p.gauntletPlan(entry.id);
    const done = await p.waitForGauntlet(job.job_id);
    expect(done.status).toBe('done');
    expect(done.race_ids.map((id) => p.getRaceRequest(id).seed)).toEqual(plan.map((r) => r.seed));
    expect(p.allRaceIds().slice(-done.total)).toEqual(done.race_ids);
    expect(events.filter((t) => t === 'gauntlet_progress')).toHaveLength(done.total);
    expect(events).toContain('gauntlet_finished');
  });
});

describe('baseline files', () => {
  it('marks files from the baselines directory as trusted baselines', async () => {
    const dir = tempDir('baseline-kind');
    cleanups.push(dir.cleanup);
    const src = readJson<Entry>(join(baselinesDir, 'baseline-random.json'));
    mkdirSync(join(dir.dir, 'b'), { recursive: true });
    writeFileSync(
      join(dir.dir, 'b', 'x.json'),
      JSON.stringify({ ...src, id: 'odd-one', kind: 'agent' }),
    );
    const p = await fresh('baseline-kind-data', { baselinesDir: join(dir.dir, 'b') });
    expect(p.getEntry('odd-one')).toMatchObject({
      entry: { kind: 'baseline' },
      trusted_baseline: true,
    });
  });
});

// Exploit findings 2, 3, and 4: stored results and entries edited behind the server's back.
describe('integrity of stored data', () => {
  it('verify notices an edited race classification, result hash, or request', async () => {
    const t = tempDir('verify-race-tamper');
    cleanups.push(t.cleanup);
    const p1 = await openPaddock(t.dir);
    const id = p1.sampleRaceId() as string;
    expect(await p1.verifyRace(id)).toMatchObject({ match: true, differences: [] });
    const row = p1.db.prepare('SELECT result_json FROM races WHERE id = ?').get(id) as {
      result_json: string;
    };
    const result = JSON.parse(row.result_json) as { classification: { car_id: string }[] };
    const [a, b] = result.classification as [{ car_id: string }, { car_id: string }];
    [a.car_id, b.car_id] = [b.car_id, a.car_id];
    p1.db.prepare('UPDATE races SET result_json = ? WHERE id = ?').run(JSON.stringify(result), id);
    const v = await p1.verifyRace(id);
    expect(v.match).toBe(false);
    expect(v.differences.join(' ')).toMatch(/classification/);
    await p1.close();
  });

  it('verify re-runs stored time trials and notices an edited one', async () => {
    const p = await fresh('verify-tt');
    await p.settledStandings();
    const clean = await p.verifyTimeTrials(null, 1000);
    expect(clean.results.length).toBeGreaterThanOrEqual(32);
    expect(clean.results.every((r) => r.match)).toBe(true);
    p.db
      .prepare("UPDATE time_trials SET total_time_s = 10 WHERE entry_id = 'baseline-random'")
      .run();
    const all: { match: boolean; entry_id: string; differences: string[] }[] = [];
    let after: string | null = null;
    for (;;) {
      const page = await p.verifyTimeTrials(after, 7);
      all.push(...page.results);
      if (page.next === null) break;
      after = page.next;
    }
    expect(all).toHaveLength(clean.results.length);
    const bad = all.filter((r) => !r.match);
    expect(bad.length).toBe(8);
    expect(
      bad.every(
        (r) => r.entry_id === 'baseline-random' && /total_time_s/.test(r.differences.join()),
      ),
    ).toBe(true);
  });

  it('restores an edited entry row from its honest file', async () => {
    const t = tempDir('entry-row-restore');
    cleanups.push(t.cleanup);
    const p1 = await openPaddock(t.dir);
    const entry = await submitAgentEntry(p1, 'Frozen');
    const honest = readFileSync(p1.entryPath(entry.id), 'utf8');
    p1.db
      .prepare('UPDATE entries SET entry_json = ? WHERE id = ?')
      .run(JSON.stringify({ ...entry, name: 'Tampered' }), entry.id);
    await p1.close();
    const logs: string[] = [];
    const p2 = await openPaddock(t.dir, { log: (m) => logs.push(m) });
    cleanups.push(() => p2.close());
    expect(p2.getEntryFile(entry.id).name).toBe('Frozen');
    expect(readFileSync(p2.entryPath(entry.id), 'utf8')).toBe(honest);
    expect(logs.join('\n')).toMatch(/INTEGRITY: .*Restored it from/);
  });

  it('quarantines an edited entry row with no honest file, reports it, and lets the export repair it', async () => {
    const t = tempDir('entry-row-quarantine');
    cleanups.push(t.cleanup);
    const p1 = await openPaddock(t.dir);
    const entry = await submitAgentEntry(p1, 'Frozen');
    const exported = JSON.parse(JSON.stringify(p1.getEntryFile(entry.id))) as Entry;
    p1.db
      .prepare('UPDATE entries SET entry_json = ? WHERE id = ?')
      .run(JSON.stringify({ ...entry, name: 'Tampered' }), entry.id);
    await p1.close();
    rmSync(join(t.dir, 'entries', `${entry.id}.json`));
    const logs: string[] = [];
    const p2 = await openPaddock(t.dir, { log: (m) => logs.push(m) });
    cleanups.push(() => p2.close());
    expect(p2.hasEntry(entry.id)).toBe(false);
    expect(p2.listEntries().map((e) => e.id)).not.toContain(entry.id);
    expect(existsSync(p2.entryPath(entry.id))).toBe(false);
    expect(p2.integrityReport()).toMatchObject({
      ok: false,
      problems: [{ kind: 'entry', id: entry.id }],
    });
    expect(logs.join('\n')).toMatch(/INTEGRITY: .*quarantined/);
    await expectFailure(
      () =>
        p2.startRace(
          { entry_ids: [entry.id, 'baseline-random'], track_id: 'alpha-ring' },
          { source: 'manual', heldOutVisible: true },
        ),
      'not_found',
    );
    // The tampered content is refused; the honest export repairs the row.
    await expectFailure(() => p2.importEntry({ ...exported, name: 'Tampered' }), 'conflict');
    expect(p2.importEntry(exported).created).toBe(true);
    expect(p2.getEntryFile(entry.id)).toEqual(exported);
    expect(p2.integrityReport().ok).toBe(true);
  });
});

// Ruleset identity: the same id with different contents is a different ruleset.
describe('ruleset content hash', () => {
  it('is exposed and pinned, and a changed rules file under the same id is reported and not mixed', async () => {
    const t = tempDir('ruleset-hash');
    cleanups.push(t.cleanup);
    const p1 = await openPaddock(t.dir);
    const original = readJson<Record<string, unknown>>(rulesetPath);
    expect(p1.rulesetHash).toBe(sha256Hex(canonicalJson(original)));
    // Key order in the file does not matter.
    const reordered = join(t.dir, 'reordered.json');
    writeFileSync(
      reordered,
      JSON.stringify(Object.fromEntries(Object.entries(original).reverse())),
    );
    const begun = await ok(p1, 'begin_session', { model: 'm', harness: 'h', mode: 'free_play' });
    expect(begun.ruleset_hash).toBe(p1.rulesetHash);
    expect((await ok(p1, 'get_rules', { session_id: begun.session_id })).ruleset_hash).toBe(
      p1.rulesetHash,
    );
    const before = await p1.settledStandings();
    expect(before.rows.every((r) => r.time_trial_score_s !== null)).toBe(true);
    expect(before.rows.some((r) => r.race_rating !== null)).toBe(true);
    await p1.close();

    const same = await openPaddock(t.dir, { rulesetPath: reordered });
    expect(same.integrityReport().ok).toBe(true);
    expect(same.standings().pending).toBe(0);
    await same.close();

    const changed = join(t.dir, 'changed.json');
    writeFileSync(changed, JSON.stringify({ ...original, description: 'Edited after the fact.' }));
    const logs: string[] = [];
    const p2 = await openPaddock(t.dir, { rulesetPath: changed, log: (m) => logs.push(m) });
    cleanups.push(() => p2.close());
    expect(p2.rulesetHash).not.toBe(p1.rulesetHash);
    expect(p2.integrityReport()).toMatchObject({
      ok: false,
      problems: [{ kind: 'ruleset', id: 'formula-a-v1' }],
    });
    expect(logs.join('\n')).toMatch(
      /INTEGRITY: The ruleset file .* is not the ruleset this data directory was created with/,
    );
    // Nothing made under the old contents counts.
    const s = p2.standings();
    expect(s.pending).toBeGreaterThan(0);
    expect(s.rows.every((r) => r.time_trial_score_s === null && r.race_rating === null)).toBe(true);
    const old = await p2.verifyTimeTrials(null, 1000);
    expect(old.results.length).toBeGreaterThan(0);
    expect(
      old.results.every(
        (r) => !r.match && /different contents of ruleset/.test(r.differences.join()),
      ),
    ).toBe(true);
    // A session pinned to the old contents is closed.
    const err = await refused(p2, 'get_rules', { session_id: begun.session_id });
    expect(err.code).toBe('session_closed');
    expect(err.message).toMatch(/ruleset_hash/);
    const after = await p2.settledStandings();
    expect(after.rows.every((r) => r.time_trial_score_s !== null)).toBe(true);
  });
});

describe('entry_updated events', () => {
  const tick = () => new Promise<void>((r) => setImmediate(r));

  it('announces each entry whose summary changed, with the fresh summary, and nothing else', async () => {
    const p = await fresh('entry-updated');
    const updates: EntrySummary[] = [];
    p.events.on((e) => {
      if (e.type === 'entry_updated') updates.push(e.entry);
    });
    await p.settledStandings();
    await tick();
    await tick();
    // Time trials landed: every baseline's headline score changed, once each.
    expect(updates.map((u) => u.id).sort()).toEqual([
      'baseline-optimizer-20',
      'baseline-optimizer-unlimited',
      'baseline-random',
      'baseline-reference',
    ]);
    expect(updates.every((u) => u.stats.time_trial_score_s !== null)).toBe(true);

    updates.length = 0;
    p.standings();
    await tick();
    await tick();
    expect(updates).toEqual([]);

    await p.startRace(
      {
        entry_ids: ['baseline-random', 'baseline-reference'],
        track_id: 'alpha-ring',
        laps: 1,
        seed: 8,
      },
      { source: 'manual', heldOutVisible: true },
    );
    await tick();
    const raced = updates.filter(
      (u) => u.id === 'baseline-random' || u.id === 'baseline-reference',
    );
    expect(raced).toHaveLength(2);
    for (const u of raced) expect(u.stats.rated_races).toBe(2);
    expect(updates.find((u) => u.id === 'baseline-random')).toEqual(
      p.summarize(p.getEntryFile('baseline-random')),
    );

    updates.length = 0;
    p.archiveEntry('baseline-random', true);
    await tick();
    expect(updates.find((u) => u.id === 'baseline-random')?.archived).toBe(true);
  });
});
