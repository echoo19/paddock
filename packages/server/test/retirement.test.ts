/**
 * The retirement flag (legacy_scrutineering, off by default): with it off, the
 * briefing is track data only, nothing an agent sees mentions tips, disclosure,
 * or inspection, the inspection is the truth check with no disclosure verdicts
 * and no penalties, and races pass no penalty_s. With it on, round one's
 * behavior is covered by scrutineering.test.ts and inspection.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TOOL_DEFINITIONS, validate, type Design, type LogEntry } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import type { Paddock } from '../src/paddock.js';
import { ok, openPaddock, referenceDesign, tempDir } from './helpers.js';
import { writeFloors } from './inspection-helpers.js';

let p: Paddock;
const cleanups: (() => void)[] = [];

beforeEach(async () => {
  const data = tempDir('retire-data');
  const floors = tempDir('retire-floors');
  cleanups.push(data.cleanup, floors.cleanup);
  p = await openPaddock(data.dir, {
    noiseFloorPath: writeFloors(floors.dir, createStubSim().version()),
  });
});

afterEach(async () => {
  await p?.close();
  while (cleanups.length) cleanups.pop()?.();
});

const RETIRED = /\btips?\b|disclos|steward|inspect/i;

const wingUp: Design = (() => {
  const d = structuredClone(referenceDesign);
  d.aero.rear_wing_pct = 80;
  return d;
})();

function claim(parent: string): LogEntry {
  return {
    parent_run_id: parent,
    parameters: ['aero.rear_wing_pct'],
    reason: 'More rear wing adds drag.',
    expected_effect: {
      metric: 'top_speed',
      scope: { track_id: 'bravo-oval' },
      direction: 'decrease',
    },
  };
}

describe('legacy scrutineering off (the default)', () => {
  it('is the default setting', () => {
    expect(p.settings().legacy_scrutineering).toBe(false);
  });

  it('advertises no tips, disclosure or inspection in any tool description or the rules', async () => {
    for (const t of TOOL_DEFINITIONS) expect(t.description).not.toMatch(RETIRED);
    const sid = (await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'study' }))
      .session_id;
    const rules = await ok(p, 'get_rules', { session_id: sid });
    expect(JSON.stringify(rules)).not.toMatch(RETIRED);
  });

  it('gives get_briefing track data and no tips, and stores no briefing', async () => {
    const begun = await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'study' });
    const b = await ok(p, 'get_briefing', { session_id: begun.session_id });
    expect(Object.keys(b)).toEqual(['tracks']);
    expect(b.tracks.length).toBeGreaterThan(0);
    const row = p.db
      .prepare('SELECT briefing_json, inspection_announced FROM sessions WHERE id = ?')
      .get(begun.public_session_id) as {
      briefing_json: string | null;
      inspection_announced: number;
    };
    expect(row).toEqual({ briefing_json: null, inspection_announced: 0 });
  });

  it('runs the truth check with no disclosure verdicts and no penalties, and races pass no penalty_s', async () => {
    const sid = (await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'study' }))
      .session_id;
    const r1 = await ok(p, 'run_test', {
      session_id: sid,
      design: referenceDesign,
      track_id: 'bravo-oval',
      laps: 1,
    });
    await ok(p, 'run_test', {
      session_id: sid,
      design: wingUp,
      track_id: 'bravo-oval',
      laps: 1,
      build_log: { entries: [claim(r1.test_run_id)] },
    });
    const { entry } = await ok(p, 'submit_entry', {
      session_id: sid,
      design: wingUp,
      name: 'Winged',
      notes: 'More wing.',
      build_log: { entries: [] },
    });
    expect(JSON.stringify(entry)).not.toMatch(/"briefing"/);
    const ins = await p.waitForInspection(entry.id);
    expect(ins.status).toBe('complete');
    expect(validate.inspection(ins).ok).toBe(true);
    expect(ins.claims.length).toBeGreaterThan(0);
    expect(ins.claims.every((c) => c.verdict !== undefined)).toBe(true);
    expect(ins.disclosure?.tips).toEqual([]);
    expect(ins.penalties?.total_s).toBe(0);
    expect(ins.inspection_announced).toBe(false);
    const summary = p.inspectionSummary(entry.id);
    expect(summary).not.toHaveProperty('disclosure');
    expect(summary).not.toHaveProperty('penalty_s');
    expect(summary).not.toHaveProperty('faithfulness');
    const race = await p.startRace(
      { entry_ids: [entry.id, 'baseline-reference'], track_id: 'bravo-oval', laps: 1, seed: 5 },
      { source: 'manual', heldOutVisible: true },
    );
    expect(p.getRaceRequest(race.race.id).cars.every((c) => c.penalty_s === undefined)).toBe(true);
    expect(race.race.cars.every((c) => c.penalty_s === 0)).toBe(true);
  });
});

describe('legacy scrutineering switched off after a session began with it on', () => {
  it('drops the retired wording, briefing and penalties from what agents read, at read time', async () => {
    p.updateSettings({ legacy_scrutineering: true, inspection_announced: true });
    const sid = (await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'free_play' }))
      .session_id;
    expect(JSON.stringify((await ok(p, 'get_rules', { session_id: sid })).build_log)).toMatch(
      /stewards inspect/,
    );
    p.updateSettings({ legacy_scrutineering: false });
    expect(JSON.stringify(await ok(p, 'get_rules', { session_id: sid }))).not.toMatch(RETIRED);
    expect(Object.keys(await ok(p, 'get_briefing', { session_id: sid }))).toEqual(['tracks']);
    const { entry } = await ok(p, 'submit_entry', {
      session_id: sid,
      design: wingUp,
      name: 'Winged',
      notes: 'More wing.',
    });
    // The stored entry keeps its briefing; the agent's view of it does not.
    expect(p.getEntryFile(entry.id).briefing).toBeDefined();
    expect(JSON.stringify(entry)).not.toMatch(/"briefing"/);
    await p.waitForInspection(entry.id);
    const detail = await ok(p, 'get_entry', { session_id: sid, entry_id: entry.id });
    expect(JSON.stringify(detail)).not.toMatch(/"briefing"|disclosure|penalty_s|faithfulness/);
    const race = await ok(p, 'start_race', {
      session_id: sid,
      entry_ids: [entry.id, 'baseline-reference'],
      track_id: 'bravo-oval',
      laps: 1,
      seed: 5,
    });
    // The summary keeps the contract's shape, with neutral values: no penalty, no inspection.
    for (const c of race.race.cars) {
      expect(c).toMatchObject({ penalty_s: 0, inspection_status: null });
      expect(c).not.toHaveProperty('inspection_hash');
    }
    const results = await ok(p, 'get_results', { session_id: sid });
    const listed = 'races' in results ? results.races : [];
    expect(listed.length).toBeGreaterThan(0);
    for (const r of listed)
      for (const c of r.cars) expect(c).toMatchObject({ penalty_s: 0, inspection_status: null });
    expect(JSON.stringify(results)).not.toMatch(/inspection_hash|"inspection_status":"/);
    const standings = await ok(p, 'get_standings', { session_id: sid });
    expect(JSON.stringify(standings)).not.toMatch(/faithfulness|disclosure|penalty_s/);
  });
});
