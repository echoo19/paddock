import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TEAM_DEFAULTS, type Design } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { bestKnownRecord, bestKnownTime } from '../src/index.js';
import {
  BEST_KNOWN_FORMAT,
  BEST_KNOWN_PATH,
  balanceRecord,
  lookupBestKnown,
  mergeRecord,
  recordedBestKnown,
  type BestKnownFile,
  type BestKnownQuery,
  type BestKnownRecord,
} from '../src/best-known.js';
import { DATA_PATH } from '../src/files.js';
import { kitCarDesign } from '../src/kit.js';
import { contentHash, loadPublicTracks, loadRuleset } from '../src/protocol.js';

const rs = loadRuleset();
const sim = loadWasmSim();
const tracks = loadPublicTracks();
const publicIds = tracks.map((t) => t.id);
const current: BestKnownQuery = {
  trackIds: publicIds,
  laps: TEAM_DEFAULTS.laps,
  rulesetHash: contentHash(rs),
  simVersion: sim.version(),
};

function queryOf(r: BestKnownRecord): BestKnownQuery {
  return {
    trackIds: r.tracks.map((t) => t.id),
    laps: r.laps,
    rulesetHash: r.ruleset_hash,
    simVersion: r.sim_version,
  };
}

/** Every recorded result that matches a query exactly (ids as a set, and each track's content). */
function matching(q: BestKnownQuery): BestKnownRecord[] {
  const hashes = new Map(tracks.map((t) => [t.id, t.hash]));
  const want = [...q.trackIds].sort().join('\n');
  return recordedBestKnown().filter(
    (r) =>
      r.sim_version === q.simVersion &&
      r.ruleset_hash === q.rulesetHash &&
      r.laps === q.laps &&
      r.tracks
        .map((t) => t.id)
        .sort()
        .join('\n') === want &&
      r.tracks.every((t) => hashes.get(t.id) === t.hash),
  );
}

describe('best known time', () => {
  it('has a recorded result for the team sessions’ setup under this simulator and ruleset', () => {
    expect(existsSync(BEST_KNOWN_PATH())).toBe(true);
    const file = JSON.parse(readFileSync(BEST_KNOWN_PATH(), 'utf8')) as BestKnownFile;
    expect(file.format).toBe(BEST_KNOWN_FORMAT);
    const mine = file.records.filter(
      (r) => r.sim_version === current.simVersion && r.ruleset_hash === current.rulesetHash,
    );
    expect(mine.length).toBe(1);
    const r = mine[0] as BestKnownFile['records'][number];
    expect(r.laps).toBe(TEAM_DEFAULTS.laps);
    expect(r.tracks).toEqual(tracks.map((t) => ({ id: t.id, hash: t.hash })));
    expect(bestKnownTime(current)).not.toBeNull();
  });

  it('serves the recorded value for each recorded setup (the fastest when several match)', () => {
    const records = recordedBestKnown();
    expect(records.length).toBeGreaterThan(0);
    for (const r of records) {
      const q = queryOf(r);
      const all = matching(q);
      if (all.length === 0) {
        // A record for a track whose file has changed since: never served.
        expect(bestKnownTime(q)).toBeNull();
        continue;
      }
      expect(bestKnownTime(q)).toBe(Math.min(...all.map((x) => x.total_s)));
      expect(bestKnownTime({ ...q, trackIds: [...q.trackIds].reverse() })).toBe(bestKnownTime(q));
    }
  });

  it('reproduces the recorded time of the current record with this simulator', () => {
    const r = bestKnownRecord(current);
    if (!r) throw new Error('no best known record for the current setup');
    const total = tracks.reduce((s, t) => {
      const tel = sim.runTimeTrial({
        design: r.design,
        ruleset: rs,
        track: t.track,
        laps: r.laps,
        seed: 1,
        record_replay: false,
      }).telemetry;
      expect(tel.status, t.id).toBe('finished');
      return s + tel.total_time_s;
    }, 0);
    expect(Math.round(total * 1000) / 1000).toBeCloseTo(r.total_s, 6);
    expect(sim.validateDesign(r.design, rs).valid).toBe(true);
  });

  it('is null for any other ruleset hash, simulator version, track set or lap count', () => {
    for (const r of recordedBestKnown()) {
      const q = queryOf(r);
      const ids = [...q.trackIds];
      const variants: BestKnownQuery[] = [
        { ...q, rulesetHash: contentHash({ ...rs, budget_cap: rs.budget_cap + 1 }) },
        { ...q, rulesetHash: q.rulesetHash.toUpperCase() },
        { ...q, rulesetHash: '' },
        { ...q, simVersion: '0.0.0' },
        { ...q, simVersion: `${q.simVersion}-dev` },
        { ...q, laps: q.laps + 1 },
        { ...q, laps: q.laps - 1 },
        { ...q, trackIds: ids.slice(1) },
        { ...q, trackIds: ids.slice(0, 1) },
        { ...q, trackIds: [] },
        { ...q, trackIds: [...ids, 'gen-1-271828'] },
        { ...q, trackIds: [...ids, ids[0] as string] },
        { ...q, trackIds: [...ids.slice(1), 'no-such-track'] },
      ];
      for (const v of variants) expect(bestKnownTime(v), JSON.stringify(v)).toBeNull();
    }
    expect(bestKnownTime({ ...current, simVersion: '0.6.0-not-this' })).toBeNull();
  });

  it('never serves the balance data under a simulator or ruleset it was not computed for', () => {
    const data = JSON.parse(readFileSync(DATA_PATH(), 'utf8')) as {
      sim_version: string;
      ruleset_hash: string;
      winners: { public: { total_s: number } };
    };
    const rec = balanceRecord(data);
    if (!rec) throw new Error('balance.json has no public winner');
    expect(rec.laps).toBe(TEAM_DEFAULTS.laps);
    const served = bestKnownRecord(current);
    if (data.sim_version !== current.simVersion || data.ruleset_hash !== current.rulesetHash) {
      // Stale balance data (another simulator or ruleset): its number is not the current one.
      expect(served?.source).not.toBe('balance.json');
      expect(bestKnownTime(current)).not.toBe(rec.total_s);
    }
    // Under its own simulator and ruleset it is served (or beaten by a faster record).
    const own = bestKnownTime(queryOf(rec));
    expect(own).not.toBeNull();
    expect(own as number).toBeLessThanOrEqual(data.winners.public.total_s);
  });
});

describe('best known lookup', () => {
  const design: Design = kitCarDesign();
  const rec = (over: Partial<BestKnownRecord>): BestKnownRecord => ({
    source: 'test',
    sim_version: '9.9.9',
    ruleset_hash: 'abc',
    laps: 3,
    tracks: [
      { id: 'a', hash: 'ha' },
      { id: 'b', hash: 'hb' },
    ],
    total_s: 100,
    design,
    ...over,
  });
  const hashes = new Map([
    ['a', 'ha'],
    ['b', 'hb'],
  ]);
  const q: BestKnownQuery = {
    trackIds: ['b', 'a'],
    laps: 3,
    rulesetHash: 'abc',
    simVersion: '9.9.9',
  };

  it('takes the fastest exact match and treats the track ids as a set', () => {
    const got = lookupBestKnown([rec({ total_s: 101 }), rec({ total_s: 99.5 })], q, hashes);
    expect(got?.total_s).toBe(99.5);
  });

  it('ignores a record whose track file has changed or is unknown', () => {
    expect(
      lookupBestKnown(
        [rec({})],
        q,
        new Map([
          ['a', 'ha'],
          ['b', 'other'],
        ]),
      ),
    ).toBeNull();
    expect(lookupBestKnown([rec({})], q, new Map([['a', 'ha']]))).toBeNull();
  });

  it('ignores records for another setup even when they are faster', () => {
    const got = lookupBestKnown(
      [
        rec({ total_s: 50, sim_version: '9.9.8' }),
        rec({ total_s: 50, ruleset_hash: 'abd' }),
        rec({ total_s: 50, laps: 4 }),
        rec({ total_s: 50, tracks: [{ id: 'a', hash: 'ha' }] }),
        rec({ total_s: 100 }),
      ],
      q,
      hashes,
    );
    expect(got?.total_s).toBe(100);
  });

  it('keeps the faster record of a setup when a search is recorded again', () => {
    const base = { ruleset_id: 'x', run_seed: 1, per_track: [], search: {} };
    const slow = { ...rec({ total_s: 100 }), ...base };
    const fast = { ...rec({ total_s: 90 }), ...base };
    const other = { ...rec({ total_s: 120, sim_version: '9.9.8' }), ...base };
    let file: BestKnownFile = { format: BEST_KNOWN_FORMAT, records: [] };
    file = mergeRecord(file, slow);
    file = mergeRecord(file, other);
    file = mergeRecord(file, fast);
    expect(file.records.map((r) => r.total_s).sort((x, y) => x - y)).toEqual([90, 120]);
    expect(mergeRecord(file, slow)).toBe(file);
  });
});
