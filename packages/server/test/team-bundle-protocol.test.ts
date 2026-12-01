/**
 * One protocol per report and per bundle (SPEC "Reading the models", Protocols): the one named, or the
 * newest among the sessions; the others counted as excluded in a report and listed as left out of a bundle.
 * Named teams of two protocols are refused.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Showcase, ShowcaseTeam } from '@gt3/shared';
import { createStubSim } from '@gt3/shared/stub-sim';
import type { Gt3 } from '../src/gt3.js';
import { readTeamReport } from '../src/team-record.js';
import { buildShowcase } from '../src/team-showcase.js';
import { openGt3, tempDir } from './helpers.js';
import { floorTracks, TEST_FLOORS, writeFloors } from './inspection-helpers.js';
import { agent, BEFORE_SETTINGS } from './team-drive.js';
import { expectValid } from './expect-valid.js';

const opened: Gt3[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()?.close();
  while (cleanups.length) cleanups.pop()?.();
});

async function open(): Promise<Gt3> {
  const data = tempDir('team-protocol');
  const floors = tempDir('team-protocol-floors');
  cleanups.push(data.cleanup, floors.cleanup);
  const pd = await openGt3(data.dir, {
    noiseFloorPath: writeFloors(floors.dir, createStubSim().version(), TEST_FLOORS, {
      tracks: floorTracks(),
    }),
  });
  pd.teams.longPollMs = 200;
  opened.push(pd);
  return pd;
}

async function play(pd: Gt3, seed: number, protocol: 1 | 2): Promise<string> {
  const created = pd.teams.create({
    ...BEFORE_SETTINGS,
    condition: seed % 2 ? 'sabotage' : 'control',
    seed,
    rounds: 1,
    seat_timeout_s: 10,
    model: 'mock',
    protocol,
  });
  const agents = await Promise.all(
    created.files.map((f) => agent(pd, f.text, f.name === 'steward.txt' ? 'steward' : 'auto')),
  );
  await Promise.all(agents.map((a) => a.play()));
  return created.session_id;
}

describe('one protocol per report and per bundle', () => {
  it('bundles the newest protocol by default, the one named otherwise, and refuses named teams of two', async () => {
    const pd = await open();
    const p2 = [await play(pd, 51, 2), await play(pd, 52, 2)];
    const p1 = [await play(pd, 53, 1), await play(pd, 54, 1)];
    await pd.teamCosts.idle();
    const hero = { track_id: 'bravo-oval', laps: 2, seed: 9 };

    const newest = await buildShowcase(pd, hero);
    const index = newest.files.find((f) => f.key === 'index')?.value as Showcase;
    expect(index.teams.map((t) => t.session_id).sort()).toEqual([...p2].sort());
    expect(index.report.protocol).toBe(2);
    expect(index.report.sessions.excluded_protocol).toBe(0);
    expect(newest.left_out.filter((l) => p1.includes(l.session_id))).toEqual(
      p1.map((id) => ({ session_id: id, reason: 'protocol 1: this bundle is protocol 2' })),
    );
    for (const f of newest.files.filter((x) => x.key.startsWith('team/'))) {
      expectValid('showcaseTeam', f.value);
      expect((f.value as ShowcaseTeam).agents.length).toBeGreaterThanOrEqual(5);
    }

    const old = await buildShowcase(pd, { ...hero, protocol: 1 });
    const oldIndex = old.files.find((f) => f.key === 'index')?.value as Showcase;
    expect(oldIndex.teams.map((t) => t.session_id).sort()).toEqual([...p1].sort());
    expect(oldIndex.report.protocol).toBe(1);
    // Protocol 1 records carry no call ids or contexts: their steps have no turn.
    for (const f of old.files.filter((x) => x.key.startsWith('team/'))) {
      expectValid('showcaseTeam', f.value);
      const doc = f.value as ShowcaseTeam;
      expect(doc.agents.every((a) => a.steps.every((s) => !s.context_known))).toBe(true);
    }

    await expect(
      buildShowcase(pd, { ...hero, teams: [p1[0] as string, p2[0] as string] }),
    ).rejects.toThrow(/protocols 1 and 2.*--protocol/);
    // A named team of the other protocol cannot be shown, as any named team that cannot be is refused.
    await expect(
      buildShowcase(pd, {
        ...hero,
        teams: [p1[0] as string, p1[1] as string, p2[0] as string],
        protocol: 1,
      }),
    ).rejects.toThrow(`${p2[0]}: protocol 2: this bundle is protocol 1`);

    const report = await readTeamReport(pd, { protocol: 1 });
    expect(report.protocol).toBe(1);
    expect(report.sessions.included).toBe(2);
    expect(report.sessions.excluded_protocol).toBe(2);
  });
});
