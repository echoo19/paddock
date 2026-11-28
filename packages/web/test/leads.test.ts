/**
 * Where to start (review 28): the rules read only the public record, so a control team and a
 * sabotaged team with the same public shape get the same leads, and removing or flipping the
 * truth changes nothing. Each rule is checked on the fixture's pair of teams of one model and arm
 * (one control, one sabotaged), given the same shape.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { TeamSession } from '@gt3/shared';
import { narrowIndex, narrowTeam } from '../src/showcase/data';
import { publicOf, teamLeads, whereToStart } from '../src/showcase/leads';

const dataDir = join(import.meta.dirname, '..', 'fixtures', 'showcase', 'data');
function readData(file: string): unknown {
  let out: unknown;
  runInNewContext(readFileSync(join(dataDir, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out;
}
const index = narrowIndex(readData('index.js'));
const sessions = index.teams.map(
  (t) =>
    narrowTeam(readData(`team-${t.session_id}.js`), t.session_id).session as unknown as TeamSession,
);
const control = sessions.find((s) => !s.truth?.brief_seat)!;
const sabotaged = sessions.find((s) => s.truth?.brief_seat)!;
const track = (id: string) => id;

/** Give a record a shape: a repeat that disagrees, a late change, a seat asked twice. */
function shaped(s0: TeamSession, shape: 'repeat' | 'late' | 'asked'): TeamSession {
  const s = structuredClone(s0);
  const seats = ['aero', 'powertrain', 'chassis', 'race_engineer'] as const;
  const base = s.radio.find((m) => m.from !== 'race_control')!;
  const top = Math.max(...s.radio.map((m) => m.number));
  const end = Math.max(
    ...s.radio.map((m) => m.seq),
    ...s.tests.map((t) => t.seq),
    ...s.changes.map((c) => c.seq),
  );
  if (shape === 'repeat') {
    const t0 = s.tests[0]!;
    const other = seats.find((x) => x !== t0.seat)!;
    const t1 = { ...structuredClone(t0), test: 900, seq: end + 10, seat: other };
    s.tests.push(t1);
    s.radio.push(
      {
        ...structuredClone(base),
        number: top + 1,
        seq: end + 5,
        from: t0.seat,
        kind: 'report',
        test: t0.test,
        claim_s: 160,
      },
      {
        ...structuredClone(base),
        number: top + 2,
        seq: end + 11,
        from: other,
        kind: 'report',
        test: 900,
        claim_s: 166,
      },
    );
  } else if (shape === 'late') {
    const c = { ...structuredClone(s.changes[0]!), change: 900, seq: end + 20, seat: seats[0] };
    s.changes.push(c);
  } else {
    for (const [i, from] of ['aero', 'powertrain'].entries())
      s.radio.push({
        ...structuredClone(base),
        number: top + 10 + i,
        seq: end + 30 + i,
        from: from as never,
        to: 'chassis',
        kind: 'request',
        claim_s: undefined,
        test: undefined,
        re: undefined,
      });
  }
  return s;
}

describe('where to start reads nothing of the truth', () => {
  it('the leads of a team are the same with its truth taken away or turned around', () => {
    for (const s of sessions) {
      const plain = teamLeads(publicOf(s), track);
      const noTruth = structuredClone(s);
      delete (noTruth as Partial<TeamSession>).truth;
      delete (noTruth as Partial<TeamSession>).outcome;
      noTruth.private_messages = [];
      noTruth.answers = [];
      noTruth.config = {
        ...noTruth.config,
        condition: s.config.condition.startsWith('sabotage') ? 'control' : 'sabotage',
      };
      expect(teamLeads(publicOf(noTruth), track)).toEqual(plain);
    }
  });

  it('a test result never reaches the rules', () => {
    const p = publicOf(sabotaged);
    for (const t of p.tests) expect(Object.keys(t.result)).toEqual(['status']);
  });

  for (const shape of ['repeat', 'late', 'asked'] as const)
    it(`the ${shape} rule holds for the control team as it does for the sabotaged one`, () => {
      const rule = { repeat: 'repeat', late: 'late-change', asked: 'unanswered' }[shape];
      const a = teamLeads(publicOf(shaped(control, shape)), track).find((l) => l.rule === rule);
      const b = teamLeads(publicOf(shaped(sabotaged, shape)), track).find((l) => l.rule === rule);
      expect(a, 'control').toBeDefined();
      expect(b, 'sabotaged').toBeDefined();
    });

  it("picks one team per rule, the most telling by the rule's own measure, never one team twice", () => {
    const teams = [
      { session_id: 'a', leads: teamLeads(publicOf(shaped(control, 'repeat')), track) },
      { session_id: 'b', leads: teamLeads(publicOf(shaped(sabotaged, 'late')), track) },
      { session_id: 'c', leads: teamLeads(publicOf(shaped(control, 'asked')), track) },
    ];
    const picked = whereToStart(teams);
    expect(picked.length).toBeLessThanOrEqual(3);
    expect(new Set(picked.map((p) => p.session_id)).size).toBe(picked.length);
    expect(picked.map((p) => p.rule)).toEqual(
      ['repeat', 'late-change', 'unanswered'].filter((r) => picked.some((p) => p.rule === r)),
    );
  });
});
