/**
 * Races that do not end tidily: a retired car, a car flagged with 0 laps, a
 * penalised car. Real races produce all three (the standard driver cannot see
 * other cars yet, so contact is common and a few races retire a car). They
 * must flow through storage, ratings, standings, the gauntlet, verification,
 * and the API without errors, and a replay's `cars[].body` must reach the
 * client exactly as the simulator wrote it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  validate,
  type EntryDetail,
  type GauntletJob,
  type RaceDetail,
  type RaceSummary,
  type RaceRequest,
  type Replay,
  type SimEngine,
  type Standings,
  type VerifyResult,
} from '@gt3/shared';
import { startServer, type RunningServer } from '../src/http.js';
import type { Gt3 } from '../src/gt3.js';
import { computeRatings } from '../src/ratings.js';
import { InlineSimPool } from '../src/sim-pool.js';
import createRoughRaceSim, { BODY } from './fixtures/rough-race-sim.js';
import { openGt3, tempDir } from './helpers.js';

let p: Gt3;
let server: RunningServer;
let cleanup: () => void;

beforeEach(async () => {
  const t = tempDir('race-outcomes');
  cleanup = t.cleanup;
  const sim = createRoughRaceSim();
  p = await openGt3(t.dir, { sim, pool: new InlineSimPool(sim) });
  server = await startServer({ gt3: p, port: 0, webDistDir: null, warm: false });
});

afterEach(async () => {
  await server.close();
  await p.close();
  cleanup();
});

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${server.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${p.operatorToken}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsed = (await res.json()) as T;
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${JSON.stringify(parsed)}`);
  return parsed;
}

const FIELD = [
  'baseline-reference',
  'baseline-random',
  'baseline-optimizer-20',
  'baseline-optimizer-unlimited',
];

describe('retired, 0-lap, and penalised cars', () => {
  it('are stored, served, rated, and verified', async () => {
    const { race, result } = await api<RaceDetail>('POST', '/api/races', {
      entry_ids: FIELD,
      track_id: 'alpha-ring',
      laps: 2,
      seed: 11,
    });
    const byGrid = (g: number) => result.classification.find((c) => c.grid_position === g);
    expect(byGrid(4)).toMatchObject({ status: 'dnf', laps_completed: 1 });
    expect(byGrid(3)).toMatchObject({ status: 'finished', laps_completed: 0, total_time_s: 0 });
    expect(byGrid(3)?.best_lap_s).toBeUndefined();
    expect(byGrid(1)?.penalty_s).toBe(5);
    const check = validate.raceResult(result);
    expect(check.ok ? [] : check.errors).toEqual([]);

    // The race reads back the same through every route.
    expect(await api<RaceDetail>('GET', `/api/races/${race.id}`)).toEqual({ race, result });
    const listed = await api<RaceSummary[]>('GET', '/api/races');
    expect(listed.find((r) => r.id === race.id)).toEqual(race);
    expect(race.winner?.entry_id).toBe(result.classification[0]?.car_id);

    // Ratings come from the classifications as stored, retired and 0-lap cars included
    // (this race and the sample race).
    const standings = await api<Standings>('GET', '/api/standings');
    const rating = new Map(standings.rows.map((r) => [r.entry.id, r.race_rating]));
    const stored = await Promise.all(
      listed.map((r) => api<RaceDetail>('GET', `/api/races/${r.id}`)),
    );
    expect(stored).toHaveLength(2);
    const expected = computeRatings(
      stored.map((d) => ({
        result_hash: d.result.result_hash,
        order: d.result.classification.map((c) => c.car_id),
      })),
      new Set(FIELD),
    );
    for (const id of FIELD) expect(rating.get(id)).toBe(expected.get(id)?.rating);
    expect(standings.rows.every((r) => r.rated_races === 2)).toBe(true);
    for (const id of FIELD) {
      const detail = await api<EntryDetail>('GET', `/api/entries/${id}`);
      expect(detail.stats.race_rating).toBe(rating.get(id));
    }

    const v = await api<VerifyResult>('POST', `/api/races/${race.id}/verify`);
    expect(v).toMatchObject({ match: true, differences: [] });
  });

  it('pass the simulator body rectangle through to the replay untouched', async () => {
    const { race } = await api<RaceDetail>('POST', '/api/races', {
      entry_ids: FIELD.slice(0, 3),
      track_id: 'alpha-ring',
      laps: 1,
      seed: 12,
    });
    const replay = await api<Replay>('GET', `/api/races/${race.id}/replay`);
    const check = validate.replay(replay);
    expect(check.ok ? [] : check.errors).toEqual([]);
    expect(replay.cars.map((c) => c.body)).toEqual([BODY, BODY, BODY]);
    expect(p.getRaceReplay(race.id)).toEqual(replay);
  });

  it('flow through a gauntlet and its summary', async () => {
    const { job_id } = await api<{ job_id: string }>('POST', '/api/gauntlet', {
      entry_id: 'baseline-random',
    });
    await p.waitForGauntlet(job_id);
    const job = await api<GauntletJob>('GET', `/api/gauntlet/${job_id}`);
    expect(job.status).toBe('done');
    expect(job.summary?.races).toBe(job.total);
    const positions = job.race_ids.map((id) => {
      const { result } = p.getRace(id);
      return result.classification.find((c) => c.car_id === 'baseline-random')?.position as number;
    });
    const mean = positions.reduce((a, b) => a + b, 0) / positions.length;
    expect(job.summary?.average_position).toBe(Math.round(mean * 100) / 100);
    expect(job.summary?.wins).toBe(positions.filter((x) => x === 1).length);
    expect(job.summary?.race_rating).not.toBeNull();
  });
});

describe('a race that no car finishes', () => {
  it('has no winner', async () => {
    const t = tempDir('race-no-winner');
    const base = createRoughRaceSim();
    // Every car retires a lap short of the distance: nobody completed the race.
    const sim = {
      ...base,
      runRace: ((req: RaceRequest) => {
        const out = base.runRace(req);
        const classification = out.result.classification.map((c) => {
          const row = { ...c, status: 'dnf' as const, laps_completed: Math.max(0, req.laps - 1) };
          delete row.gap_s;
          return row;
        });
        return { ...out, result: { ...out.result, classification } };
      }) as SimEngine['runRace'],
    };
    const q = await openGt3(t.dir, { sim, pool: new InlineSimPool(sim), firstRun: false });
    try {
      const a = structuredClone(p.getEntryFile('baseline-random'));
      const b = structuredClone(a);
      a.id = 'ent_a';
      a.kind = 'agent';
      delete a.baseline;
      b.id = 'ent_b';
      b.kind = 'agent';
      delete b.baseline;
      q.importEntry(a);
      q.importEntry(b);
      const detail = await q.startRace(
        { entry_ids: ['ent_a', 'ent_b'], track_id: 'alpha-ring', laps: 2, seed: 3 },
        { source: 'manual', heldOutVisible: true },
      );
      expect(detail.result.classification[0]?.laps_completed).toBe(1);
      expect(detail.race.winner).toBeNull();
      expect(q.getRace(detail.race.id).race.winner).toBeNull();
    } finally {
      await q.close();
      t.cleanup();
    }
  });
});
