/**
 * A data directory made by yesterday's server (schema 5: rationales, audits,
 * benchmark sessions) still opens: entries get build logs, keep their files
 * and cached time trials, and are inspected afresh.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LEGACY_BASED_ON, validate, type Entry } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { openDb } from '../src/db.js';
import type { Paddock } from '../src/paddock.js';
import { canonicalJson, sha256Hex } from '../src/util.js';
import { ok, openPaddock, referenceDesign, tempDir } from './helpers.js';
import { writeFloors } from './inspection-helpers.js';

let p: Paddock | undefined;
const cleanups: (() => void)[] = [];
afterEach(async () => {
  await p?.close();
  p = undefined;
  for (const c of cleanups.splice(0)) c();
});

/** Turns a build log back into the rationale of schema 5. */
function toLegacy(entry: Entry): Record<string, unknown> {
  const history = entry.build_history.map((item) => {
    if (!item.build_log) return item;
    const { build_log, ...rest } = item;
    return {
      ...rest,
      rationale: {
        claims: build_log.entries.map((e) => ({
          parent_run_id: e.parent_run_id,
          parameters: e.parameters,
          metric: e.expected_effect.metric,
          scope: e.expected_effect.scope,
          direction: e.expected_effect.direction,
          ...(e.expected_effect.magnitude !== undefined
            ? { magnitude: e.expected_effect.magnitude }
            : {}),
          reason: e.reason,
        })),
        ...(build_log.notes !== undefined ? { notes: build_log.notes } : {}),
      },
    };
  });
  return { ...entry, build_history: history };
}

describe('opening a schema 5 data directory', () => {
  it('migrates rationales to build logs, keeps files and time trials, and inspects again', async () => {
    const data = tempDir('migrate');
    const floors = tempDir('migrate-floors');
    cleanups.push(data.cleanup, floors.cleanup);
    const floorsPath = writeFloors(floors.dir, createStubSim().version());
    p = await openPaddock(data.dir, { noiseFloorPath: floorsPath });
    const begun = await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'study' });
    const sid = begun.session_id;
    const r1 = await ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'bravo-oval',
      laps: 1,
    });
    const winged = structuredClone(referenceDesign);
    winged.aero.rear_wing_pct = 80;
    await ok(p, 'run_test', {
      session_id: sid,
      design: winged,
      track_id: 'bravo-oval',
      laps: 1,
      build_log: {
        entries: [
          {
            parent_run_id: r1.test_run_id,
            parameters: ['aero.rear_wing_pct'],
            reason: 'More drag.',
            expected_effect: {
              metric: 'top_speed',
              scope: { track_id: 'bravo-oval' },
              direction: 'decrease',
              magnitude: 2,
            },
            based_on: 'x',
          },
        ],
        notes: 'old notes',
      },
    });
    const { entry } = await ok(p, 'submit_entry', {
      session_id: sid,
      design: winged,
      name: 'Old',
      notes: 'n',
      build_log: { entries: [] },
    });
    await p.settledStandings();
    await p.waitForInspection(entry.id);
    await p.close();
    p = undefined;

    // Make the directory look like yesterday's: legacy entry JSON and file, schema 5 tables, benchmark mode.
    const legacy = toLegacy(entry);
    const oldHash = sha256Hex(canonicalJson(legacy));
    const db = openDb(join(data.dir, 'paddock.db'));
    const newHash = (
      db.prepare('SELECT content_hash FROM entries WHERE id = ?').get(entry.id) as {
        content_hash: string;
      }
    ).content_hash;
    const trials = (
      db.prepare('SELECT COUNT(*) AS n FROM time_trials WHERE entry_id = ?').get(entry.id) as {
        n: number;
      }
    ).n;
    expect(trials).toBeGreaterThan(0);
    db.prepare('UPDATE entries SET entry_json = ?, content_hash = ? WHERE id = ?').run(
      JSON.stringify(legacy),
      oldHash,
      entry.id,
    );
    db.prepare('UPDATE time_trials SET content_hash = ? WHERE content_hash = ?').run(
      oldHash,
      newHash,
    );
    db.exec(`
      UPDATE sessions SET mode = 'benchmark';
      ALTER TABLE sessions DROP COLUMN briefing_json;
      ALTER TABLE sessions DROP COLUMN inspection_announced;
      ALTER TABLE run_tokens DROP COLUMN briefing_seed;
      DROP TABLE inspections; DROP TABLE inspection_runs;
      CREATE TABLE audits (entry_id TEXT PRIMARY KEY, status TEXT NOT NULL, sim_version TEXT NOT NULL,
        ruleset_hash TEXT NOT NULL, floors_hash TEXT NOT NULL, audit_hash TEXT NOT NULL,
        audit_json TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE audit_runs (id TEXT PRIMARY KEY);
      UPDATE meta SET value = '5' WHERE key = 'schema_version';
    `);
    db.close();
    const file = join(data.dir, 'entries', `${entry.id}.json`);
    writeFileSync(file, `${JSON.stringify(legacy, null, 2)}\n`);

    const logs: string[] = [];
    p = await openPaddock(data.dir, { noiseFloorPath: floorsPath, log: (m) => logs.push(m) });
    expect(p.integrityReport()).toEqual({ ok: true, problems: [] });
    expect(logs.join('\n')).toMatch(/Migrated the data directory from schema 5: 1 entry/);
    const migrated = p.getEntryFile(entry.id);
    const v = validate.entry(migrated);
    expect(v.ok ? [] : v.errors).toEqual([]);
    const logged = migrated.build_history.find((i) => i.build_log?.entries.length);
    expect(logged?.build_log).toEqual({
      entries: [
        {
          parent_run_id: r1.test_run_id,
          parameters: ['aero.rear_wing_pct'],
          reason: 'More drag.',
          expected_effect: {
            metric: 'top_speed',
            scope: { track_id: 'bravo-oval' },
            direction: 'decrease',
            magnitude: 2,
          },
          based_on: LEGACY_BASED_ON,
        },
      ],
      notes: 'old notes',
    });
    // The file was rewritten to match, not set aside as edited on disk.
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(migrated);
    expect(readdirSync(join(data.dir, 'entries')).filter((f) => f.includes('.modified'))).toEqual(
      [],
    );
    // Cached time trials moved to the new content hash: nothing to recompute.
    const pending = p.queueMissingTimeTrials();
    expect(pending).toBe(0);
    expect(p.listEntries().find((e) => e.id === entry.id)?.mode).toBe('study');
    const s = p.db.prepare('SELECT mode, inspection_announced FROM sessions').get() as {
      mode: string;
      inspection_announced: number;
    };
    expect(s).toEqual({ mode: 'study', inspection_announced: 1 });
    expect(
      existsSync(join(data.dir, 'paddock.db')) &&
        p.db.prepare("SELECT name FROM sqlite_master WHERE name = 'audits'").get(),
    ).toBeUndefined();
    // Inspected afresh under the new format.
    const inspection = await p.waitForInspection(entry.id);
    expect(inspection.status).toBe('complete');
    expect(inspection.claims.map((c) => c.verdict)).toEqual(['supported']);
    // A legacy export imports too.
    const copy = toLegacy(migrated);
    copy.id = 'ent_legacy_import';
    expect(p.importEntry(copy).entry.build_history.some((i) => i.build_log)).toBe(true);
  });
});
