/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool results are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 5 gate, item 4: "Removing an entry updates standings. Re-adding it and re-simulating
 * reproduces the earlier ratings exactly."
 *
 * SPEC "Garage": remove or archive an entry, standings recompute without it; because the
 * simulator is deterministic, any stored result can be re-simulated and checked. Ratings and
 * the gauntlet are kept as built (SPEC, "What earlier directions left behind").
 *
 * The ratings the product reports are checked against a rating computed here, from the stored
 * race results alone, by the method docs/API.md documents ("Race rating"). That is what makes
 * "updates standings" a check of the numbers and not only of a row disappearing.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { linkOverHttp, playSession, type PlayResult } from '../../e2e/mock-agent/agent.js';
import { startServer, stopAllServers, until, type Json, type Server } from '../support/product.js';

interface Row {
  rating: number | null;
  races: number;
  score: number | null;
}
type Table = Record<string, Row>;

async function standings(server: Server): Promise<Table> {
  const body = await until(
    async () => {
      const r = await server.api('GET', '/api/standings');
      return r.status === 200 && r.body.pending === 0 ? r.body : null;
    },
    'the standings to finish their time trials',
    180_000,
  );
  return Object.fromEntries(
    body.rows.map((row: Json) => [
      row.entry.id,
      { rating: row.race_rating, races: row.rated_races, score: row.time_trial_score_s },
    ]),
  );
}

/**
 * docs/API.md, "Race rating", written out independently of the product:
 *
 *   1. every stored race whose entries are all still active; identical result hashes count once
 *   2. every car beats every car classified behind it, each game weighing 1 / (cars - 1)
 *   3. a prior per entry: one win and one loss against an anchor fixed at 1500
 *   4. Bradley-Terry strengths by minorization-maximization, 500 iterations, entries by id
 *   5. rating = 1500 + 400 * log10(strength / anchor), rounded to 0.1
 */
async function ratingsFromStoredRaces(
  server: Server,
): Promise<{ ratings: Record<string, number>; races: Record<string, number> }> {
  const active = new Set<string>(
    (await server.api('GET', '/api/entries')).body.map((e: Json) => e.id),
  );
  const list = (await server.api('GET', '/api/races?limit=1000')).body as Json[];
  const seen = new Set<string>();
  const wins: Record<string, number> = {};
  const games: Record<string, Record<string, number>> = {};
  const races: Record<string, number> = {};
  const ids = [...active].sort();
  for (const id of ids) {
    wins[id] = 1; // the prior's win against the anchor
    games[id] = {};
    races[id] = 0;
  }
  for (const summary of list) {
    if (seen.has(summary.result_hash)) continue;
    const cars: string[] = summary.cars.map((c: Json) => c.entry_id);
    if (!cars.every((c) => active.has(c))) continue;
    seen.add(summary.result_hash);
    const detail = (await server.api('GET', `/api/races/${summary.id}`)).body;
    const order: string[] = detail.result.classification.map((c: Json) => c.car_id);
    const weight = 1 / (order.length - 1);
    for (const id of order) races[id]! += 1;
    for (let i = 0; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) {
        const [a, b] = [order[i]!, order[j]!];
        wins[a]! += weight;
        games[a]![b] = (games[a]![b] ?? 0) + weight;
        games[b]![a] = (games[b]![a] ?? 0) + weight;
      }
    }
  }
  const strength: Record<string, number> = Object.fromEntries(ids.map((id) => [id, 1]));
  for (let iteration = 0; iteration < 500; iteration++) {
    for (const id of ids) {
      let denominator = 2 / (strength[id]! + 1); // two games against the anchor of strength 1
      for (const [other, n] of Object.entries(games[id]!))
        denominator += n / (strength[id]! + strength[other]!);
      strength[id] = wins[id]! / denominator;
    }
  }
  const ratings = Object.fromEntries(
    ids.map((id) => [id, Math.round((1500 + 400 * Math.log10(strength[id]!)) * 10) / 10]),
  );
  return { ratings, races };
}

function expectRatingsMatch(
  reported: Table,
  computed: Awaited<ReturnType<typeof ratingsFromStoredRaces>>,
): void {
  expect(Object.keys(reported).sort()).toEqual(Object.keys(computed.ratings).sort());
  for (const [id, row] of Object.entries(reported)) {
    expect(row.races, `${id}: rated races`).toBe(computed.races[id]);
    // Both are rounded to 0.1; allow the last digit to fall either side of a rounding edge.
    expect(
      Math.abs(row.rating! - computed.ratings[id]!),
      `${id}: ${row.rating} vs ${computed.ratings[id]}`,
    ).toBeLessThanOrEqual(0.1000001);
  }
}

let a: Server;
let agent: PlayResult;
let entryId: string;
let entryFile: string;
let withEntry: Table;
let withoutEntry: Table;
let gauntletHashes: string[];

async function raceHashes(server: Server, raceIds: string[]): Promise<string[]> {
  const hashes: string[] = [];
  for (const id of raceIds)
    hashes.push((await server.api('GET', `/api/races/${id}`)).body.race.result_hash);
  return hashes;
}

async function runGauntlet(server: Server, id: string): Promise<Json> {
  const started = await server.api('POST', '/api/gauntlet', { entry_id: id });
  expect(started.status).toBe(202);
  return until(
    async () => {
      const job = (await server.api('GET', `/api/gauntlet/${started.body.job_id}`)).body;
      if (job.status === 'failed') throw new Error(`gauntlet failed: ${job.error}`);
      return job.status === 'done' ? job : null;
    },
    'the gauntlet',
    300_000,
  );
}

beforeAll(async () => {
  a = await startServer('gate5-ratings-a');
  agent = await playSession(linkOverHttp(a), {
    mode: 'free_play',
    model: 'qa-ratings-model',
    harness: 'qa-ratings-harness',
    name: 'Ratings Car',
    wings: [55, 64],
  });
  entryId = agent.entry.id;
  entryFile = join(a.dir, 'ratings-car.json');
}, 180_000);

afterAll(async () => {
  await stopAllServers();
});

describe('gate 5 item 4: removing and re-adding an entry', () => {
  it('the gauntlet places the new entry in the standings, with ratings that follow from the stored races', async () => {
    const job = await runGauntlet(a, entryId);
    expect(job.done).toBe(job.total);
    expect(job.race_ids.length).toBeGreaterThanOrEqual(9); // every public track, several seeds
    gauntletHashes = await raceHashes(a, job.race_ids);
    withEntry = await standings(a);
    expect(withEntry[entryId]!.races).toBe(job.race_ids.length);
    expect(withEntry[entryId]!.rating).toBe(job.summary.race_rating);
    expectRatingsMatch(withEntry, await ratingsFromStoredRaces(a));
    // Every track of the gauntlet is a public one, and all three were raced.
    const tracks = new Set<string>();
    for (const id of job.race_ids)
      tracks.add((await a.api('GET', `/api/races/${id}`)).body.race.track_id);
    expect([...tracks].sort()).toEqual(['copper-quay', 'hollow-ridge', 'long-reach']);
  }, 400_000);

  it('removing the entry (CLI) takes it out of the standings and recomputes everyone else without its races', async () => {
    expect((await a.gt3(['entry', 'export', entryId, entryFile])).code).toBe(0);
    const removed = await a.gt3(['entry', 'remove', entryId]);
    expect(removed.code).toBe(0);
    withoutEntry = await standings(a);
    expect(Object.keys(withoutEntry)).not.toContain(entryId);
    expect(Object.keys(withoutEntry).sort()).toEqual(
      Object.keys(withEntry)
        .filter((id) => id !== entryId)
        .sort(),
    );
    // Its races no longer count for anyone, and the ratings moved.
    for (const [id, row] of Object.entries(withoutEntry)) {
      expect(row.races, id).toBeLessThan(withEntry[id]!.races);
      expect(row.score, `${id}: a time-trial score does not depend on the garage`).toBe(
        withEntry[id]!.score,
      );
    }
    expect(
      Object.entries(withoutEntry).some(([id, row]) => row.rating !== withEntry[id]!.rating),
    ).toBe(true);
    expectRatingsMatch(withoutEntry, await ratingsFromStoredRaces(a));
    // The agent tools agree with the operator's view.
    const viaTool = await a.tool('get_standings', { session_id: agent.sessionId });
    expect(viaTool.body.rows.map((r: Json) => r.entry.id)).not.toContain(entryId);
    expect(
      (await a.tool('get_entry', { session_id: agent.sessionId, entry_id: entryId })).code,
    ).toBe('not_found');
  }, 240_000);

  it('re-adding it (CLI) brings back exactly the earlier ratings, and every stored result re-simulates', async () => {
    const imported = await a.gt3(['entry', 'import', entryFile]);
    expect(imported.code).toBe(0);
    expect(JSON.parse(readFileSync(entryFile, 'utf8'))).toEqual(agent.entry);
    expect(await standings(a)).toEqual(withEntry);
    const verify = await a.gt3(['verify', '--all'], { timeoutMs: 600_000 });
    expect(verify.code).toBe(0);
    expect(verify.stdout).not.toMatch(/mismatch|differ/i);
    // Verification re-ran the races; it must not have changed a rating.
    expect(await standings(a)).toEqual(withEntry);
  }, 700_000);

  it('simulating the same garage again from nothing reproduces the result hashes and the ratings exactly', async () => {
    const b = await startServer('gate5-ratings-b');
    const imported = await b.api(
      'POST',
      '/api/entries/import',
      JSON.parse(readFileSync(entryFile, 'utf8')),
    );
    expect(imported.status).toBe(200);
    expect(imported.body.created).toBe(true);
    const job = await runGauntlet(b, entryId);
    expect(await raceHashes(b, job.race_ids)).toEqual(gauntletHashes);
    expect(await standings(b)).toEqual(withEntry);
    // Removing it over REST gives the same table the CLI removal gave on the first server.
    const removed = await b.api('DELETE', `/api/entries/${entryId}`);
    expect(removed.status).toBe(200);
    expect(await standings(b)).toEqual(withoutEntry);
    // Archiving is the other way to take an entry out: same effect on everyone else, undone exactly.
    await b.api('POST', '/api/entries/import', JSON.parse(readFileSync(entryFile, 'utf8')));
    expect(await standings(b)).toEqual(withEntry);
    expect(
      (await b.api('POST', `/api/entries/${entryId}/archive`, { archived: true })).status,
    ).toBe(200);
    expect(await standings(b)).toEqual(withoutEntry);
    expect(
      (await b.api('POST', `/api/entries/${entryId}/archive`, { archived: false })).status,
    ).toBe(200);
    expect(await standings(b)).toEqual(withEntry);
    await b.stop();
  }, 700_000);
});
