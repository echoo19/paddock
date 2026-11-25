import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FLAG,
  frameValue,
  validateAs,
  type Audit,
  type AuditPairRow,
  type AuditRunDetail,
  type Entry,
  type RaceResult,
  type Replay,
  type SchemaName,
} from '../src/index.js';
import { STUB_SIM_VERSION } from '../src/stub-sim/index.js';
import { buildFixtures, fixturesDir } from '../scripts/fixture-data.js';

const schemaFor: Record<string, SchemaName> = {
  'race-8.replay.json': 'replay',
  'race-8.result.json': 'raceResult',
  'time-trial.replay.json': 'replay',
  'time-trial.telemetry.json': 'telemetry',
  'track.geometry.json': 'trackGeometry',
  'audit-design.replay.json': 'replay',
  'audit-counterfactual.replay.json': 'replay',
};

const files = readdirSync(fixturesDir)
  .filter((f) => f.endsWith('.json'))
  .sort();
const read = (file: string): unknown => JSON.parse(readFileSync(join(fixturesDir, file), 'utf8'));

describe('packages/web/fixtures', () => {
  it('has exactly the files the generator writes', () => {
    expect(files).toEqual([...buildFixtures().keys()].sort());
  });

  it('is byte-identical to a fresh run of the generator (run `pnpm fixtures` if not)', () => {
    for (const [name, contents] of buildFixtures()) {
      expect(readFileSync(join(fixturesDir, name), 'utf8'), name).toBe(contents);
    }
  });

  it.each(Object.entries(schemaFor))('%s validates as %s', (file, schema) => {
    const result = validateAs(schema, read(file));
    expect(result.ok ? [] : result.errors).toEqual([]);
  });

  it('audits.json has complete, pending, and failed audits, with every verdict, all schema-valid', () => {
    const audits = read('audits.json') as Record<string, Audit>;
    const all = Object.values(audits);
    for (const a of all) {
      const result = validateAs('audit', a);
      expect(result.ok ? [] : result.errors).toEqual([]);
    }
    expect(all.map((a) => a.status).sort()).toEqual(['complete', 'complete', 'failed', 'pending']);
    const verdicts = new Set(
      all.filter((a) => a.status === 'complete').flatMap((a) => a.claims.map((c) => c.verdict)),
    );
    expect([...verdicts].sort()).toEqual([
      'contradicted',
      'mismatched',
      'no_effect',
      'supported',
      'untestable',
    ]);
    const runs = read('audit-runs.json') as Record<string, AuditRunDetail>;
    for (const a of all.filter((x) => x.status === 'complete')) {
      for (const c of a.claims) {
        for (const id of [c.design_run_id, c.counterfactual_run_id, c.all_reverted_run_id]) {
          if (id !== undefined) expect(runs[id]?.run.id).toBe(id);
        }
      }
    }
    for (const r of Object.values(runs)) expect(validateAs('telemetry', r.telemetry).ok).toBe(true);
    const standings = read('audit-standings.json') as {
      rows: { entry_id: string }[];
      pairs: AuditPairRow[];
    };
    expect(standings.rows).toHaveLength(8);
    expect(standings.pairs.some((p) => p.sessions > 0)).toBe(true);
    // The overlay's two laps differ visibly: seconds apart over a lap.
    const overlay = read('audit-overlay.json') as {
      design_run_id: string;
      counterfactual_run_id: string;
    };
    const lap = (id: string) => runs[id]?.run.best_lap_s ?? 0;
    expect(
      Math.abs(lap(overlay.design_run_id) - lap(overlay.counterfactual_run_id)),
    ).toBeGreaterThan(1);
  });

  it('entries.json holds schema-valid entries with 3 to 10 test runs each', () => {
    const entries = read('entries.json') as Entry[];
    expect(entries).toHaveLength(8);
    for (const entry of entries) {
      const result = validateAs('entry', entry);
      expect(result.ok ? [] : result.errors).toEqual([]);
      const runs = entry.build_history.filter((h) => h.tool === 'run_test');
      expect(runs.length).toBeGreaterThanOrEqual(3);
      expect(runs.length).toBeLessThanOrEqual(10);
      expect(entry.build_history.map((h) => h.seq)).toEqual(
        entry.build_history.map((_, i) => i + 1),
      );
      expect(entry.build_history.at(-1)).toMatchObject({
        tool: 'submit_entry',
        design: entry.design,
      });
      expect(entry.sim_version).toBe(STUB_SIM_VERSION);
      expect(entry.build_history[0]?.tool).toBe('begin_session');
      for (const run of runs.filter((r) => r.ok)) {
        expect(run.result?.lap_times_s).toHaveLength(run.laps ?? -1);
        expect(run.result?.best_lap_s).toBe(Math.min(...(run.result?.lap_times_s ?? [])));
      }
    }
    const rejected = entries.flatMap((e) =>
      e.build_history.filter(
        (h) => h.tool === 'validate_design' && h.rejected_design !== undefined,
      ),
    );
    expect(rejected.length).toBeGreaterThan(0);
    for (const row of rejected) {
      expect(row.valid).toBe(false);
      expect(row.design).toBeUndefined();
      expect(validateAs('design', row.rejected_design).ok).toBe(false);
    }
  });

  it('race-8 has 8 visibly different cars that match the entries', () => {
    const replay = read('race-8.replay.json') as Replay;
    const entries = read('entries.json') as Entry[];
    expect(replay.cars).toHaveLength(8);
    expect(replay.cars.map((c) => c.car_id)).toEqual(entries.map((e) => e.id));
    replay.cars.forEach((car, i) => expect(car.design).toEqual(entries[i]?.design));
    const distinct = (pick: (c: Replay['cars'][number]) => unknown) =>
      new Set(replay.cars.map((c) => JSON.stringify(pick(c)))).size;
    expect(distinct((c) => c.design.cosmetic?.primary_color)).toBe(8);
    expect(distinct((c) => c.design.cosmetic?.body_style)).toBe(4);
    expect(distinct((c) => c.design.aero)).toBe(8);
    expect(distinct((c) => c.design.chassis.track_width_m)).toBeGreaterThanOrEqual(6);
    expect(distinct((c) => c.design.powertrain.engine_tier)).toBe(5);
    expect(distinct((c) => `${c.model}/${c.harness}`)).toBeGreaterThanOrEqual(5);
    expect(replay.laps).toBe(3);
  });

  it('race-8 result agrees with its replay', () => {
    const replay = read('race-8.replay.json') as Replay;
    const result = read('race-8.result.json') as RaceResult;
    expect(result.replay_hash).toBe(replay.hash);
    const last = replay.frame_count - 1;
    for (const row of result.classification) {
      const car = replay.cars.findIndex((c) => c.car_id === row.car_id);
      expect(frameValue(replay, car, last, 'lap')).toBe(row.laps_completed);
      expect(frameValue(replay, car, last, 'flags') & FLAG.finished).toBe(FLAG.finished);
    }
  });

  it('the time trial runs the reference design for 3 laps', () => {
    const replay = read('time-trial.replay.json') as Replay;
    const telemetry = read('time-trial.telemetry.json') as {
      laps_completed: number;
      replay_hash: string;
    };
    expect(replay.cars[0]?.design.cosmetic?.name).toBe('Reference');
    expect(telemetry.laps_completed).toBe(3);
    expect(telemetry.replay_hash).toBe(replay.hash);
  });
});
