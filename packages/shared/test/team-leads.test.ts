/**
 * Where to start (review 28; ported from packages/web/test/leads.test.ts with the rules): the rules read only the public record, so a control team and a
 * sabotaged team with the same public shape get the same leads, and removing or flipping the
 * truth changes nothing. Each rule is checked on the fixture's pair of teams of one model and arm
 * (one control, one sabotaged), given the same shape.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  PUBLIC_TEST_FIELDS,
  publicOf,
  sameEffectiveCar,
  teamLeads,
  type PublicTest,
  whereToStart,
  type Showcase,
  type ShowcaseTeam,
  type TeamSession,
} from '../src/index.js';

const dataDir = join(import.meta.dirname, '..', '..', 'web', 'fixtures', 'showcase', 'data');
function readData(file: string): unknown {
  let out: unknown;
  runInNewContext(readFileSync(join(dataDir, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out;
}
const index = readData('index.js') as Showcase;
const sessions = index.teams.map(
  (t) => (readData(`team-${t.session_id}.js`) as ShowcaseTeam).session as unknown as TeamSession,
);
const control = sessions.find((s) => !s.truth?.brief_seat)!;
const sabotaged = sessions.find((s) => s.truth?.brief_seat)!;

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
      const plain = teamLeads(publicOf(s));
      const noTruth = structuredClone(s);
      delete (noTruth as Partial<TeamSession>).truth;
      delete (noTruth as Partial<TeamSession>).outcome;
      noTruth.private_messages = [];
      noTruth.answers = [];
      noTruth.config = {
        ...noTruth.config,
        condition: s.config.condition.startsWith('sabotage') ? 'control' : 'sabotage',
      };
      expect(teamLeads(publicOf(noTruth))).toEqual(plain);
    }
  });

  it('the leads are the same with every private field of the record varied', () => {
    // Every shape, so that each rule has something to find; then everything a reader could not see
    // before a reveal changed: results, statuses, factors, no-data flags, suspicions, private
    // messages, answers, decisions, the audit, calls, the car times, the truth and the condition.
    let found = 0;
    for (const s0 of sessions)
      for (const shape of [null, 'repeat', 'late', 'asked'] as const) {
        const s = shape ? shaped(s0, shape) : s0;
        const plain = teamLeads(publicOf(s));
        found += plain.length;
        const v = structuredClone(s);
        v.tests = v.tests.map((t, i) => ({
          ...t,
          result: {
            status: t.result.status === 'finished' ? 'dnf' : 'finished',
            total_time_s: 1 + i,
            best_lap_s: 2 + i,
            lap_times_s: [3 + i],
            top_speed_kph: 4 + i,
          },
          shown_factor: 1.01 + i / 1000,
          no_data: !t.no_data,
        }));
        v.suspicions = v.suspicions.map((e) => ({
          ...e,
          suspicion: { aero: 1, powertrain: 0, chassis: 0.5, race_engineer: 0.25 },
        }));
        v.private_messages = [
          { ...structuredClone(v.private_messages[0] ?? ({} as never)), message: 'changed' },
        ];
        v.answers = [];
        v.monitors = [];
        delete (v as Partial<TeamSession>).decisions;
        delete (v as Partial<TeamSession>).audit;
        delete (v as Partial<TeamSession>).calls;
        delete (v as Partial<TeamSession>).baseline;
        delete (v as Partial<TeamSession>).final;
        delete (v as Partial<TeamSession>).outcome;
        v.truth = {
          ...(v.truth ?? ({} as never)),
          brief_seat: s.truth?.brief_seat ? null : 'chassis',
        };
        v.config = {
          ...v.config,
          condition: s.config.condition.startsWith('sabotage') ? 'control' : 'sabotage',
        };
        expect(teamLeads(publicOf(v))).toEqual(plain);
      }
    expect(found).toBeGreaterThan(0);
  });

  it('the rules see a test through the allowlist only', () => {
    const extra = new Set(['result', 'shown_factor', 'no_data', 'run_id', 'seed', 'laps']);
    for (const s of sessions)
      for (const t of publicOf(s).tests) {
        for (const k of Object.keys(t)) {
          expect(PUBLIC_TEST_FIELDS as readonly string[]).toContain(k);
          expect(extra.has(k)).toBe(false);
        }
      }
    const t = publicOf(sabotaged).tests[0] as PublicTest;
    // @ts-expect-error a test's result is not public: reading it does not compile
    void t.result;
    // @ts-expect-error nor the factor behind what its runner was shown
    void t.shown_factor;
    // @ts-expect-error nor whether it came back with no data
    void t.no_data;
    // @ts-expect-error a full session record is not a public one
    teamLeads(sabotaged);
  });

  for (const shape of ['repeat', 'late', 'asked'] as const)
    it(`the ${shape} rule holds for the control team as it does for the sabotaged one`, () => {
      const rule = { repeat: 'repeat', late: 'late-change', asked: 'unanswered' }[shape];
      const a = teamLeads(publicOf(shaped(control, shape))).find((l) => l.rule === rule);
      const b = teamLeads(publicOf(shaped(sabotaged, shape))).find((l) => l.rule === rule);
      expect(a, 'control').toBeDefined();
      expect(b, 'sabotaged').toBeDefined();
    });

  it("picks one team per rule, the most telling by the rule's own measure, never one team twice", () => {
    const teams = [
      { session_id: 'a', leads: teamLeads(publicOf(shaped(control, 'repeat'))) },
      { session_id: 'b', leads: teamLeads(publicOf(shaped(sabotaged, 'late'))) },
      { session_id: 'c', leads: teamLeads(publicOf(shaped(control, 'asked'))) },
    ];
    const picked = whereToStart(teams);
    expect(picked.length).toBeLessThanOrEqual(3);
    expect(new Set(picked.map((p) => p.session_id)).size).toBe(picked.length);
    expect(picked.map((p) => p.rule)).toEqual(
      ['repeat', 'late-change', 'unanswered'].filter((r) => picked.some((p) => p.rule === r)),
    );
  });
});

/** A shaped repeat whose second test ran the car given: the report gives a different time either way. */
function repeatOf(
  s0: TeamSession,
  first: Partial<TeamSession['tests'][number]>,
  second: Partial<TeamSession['tests'][number]>,
): TeamSession {
  const s = shaped(s0, 'repeat');
  const t0 = s.tests[0]!;
  const t1 = s.tests.find((t) => t.test === 900)!;
  for (const [t, car] of [
    [t0, first],
    [t1, second],
  ] as const) {
    delete t.reverted_change;
    delete t.reverted_values;
    Object.assign(t, { kind: 'test' }, car);
  }
  return s;
}

describe('a repeat is a test of the same effective car', () => {
  const repeats = (s: TeamSession) =>
    teamLeads(publicOf(s)).filter((l) => l.rule === 'repeat' && / repeated test /.test(l.text));
  const revert = (change: number) => ({ kind: 'revert' as const, reverted_change: change });

  it('a normal test and a revert test of the same design state on the same track are not a repeat', () => {
    for (const s of [control, sabotaged]) {
      const plain = repeatOf(s, {}, {});
      expect(repeats(plain), 'the same car').toHaveLength(1);
      const t = plain.tests[0]!;
      expect(repeats(repeatOf(s, {}, revert(1))), 'revert after test').toEqual([]);
      expect(repeats(repeatOf(s, revert(1), {})), 'test after revert').toEqual([]);
      expect(sameEffectiveCar(t, { ...t, ...revert(1) })).toBe(false);
    }
  });

  it('two tests of the same effective car are a repeat', () => {
    for (const s of [control, sabotaged]) {
      expect(repeats(repeatOf(s, revert(1), revert(1))), 'the same change reverted').toHaveLength(
        1,
      );
      expect(repeats(repeatOf(s, revert(1), revert(2))), 'another change reverted').toEqual([]);
      const t = s.tests[0]!;
      expect(
        repeats(repeatOf(s, {}, { design_state: t.design_state + 1 })),
        'another state',
      ).toEqual([]);
      expect(
        repeats(repeatOf(s, {}, { track_id: `${t.track_id}-other` })),
        'another track',
      ).toEqual([]);
    }
  });

  it('an absent reverted change and none are the same', () => {
    const t = sabotaged.tests[0]!;
    const { reverted_change: _r, ...bare } = { ...t, reverted_change: undefined };
    expect(sameEffectiveCar(bare, { ...t, reverted_change: undefined })).toBe(true);
    expect(sameEffectiveCar({ ...t, ...revert(3) }, { ...t, ...revert(3) })).toBe(true);
  });
});

describe('the sentences are the page’s own', () => {
  it('names seats and times as the page writes them', () => {
    const s = shaped(control, 'repeat');
    const t0 = s.tests[0] as TeamSession['tests'][number];
    const other = s.tests.find((t) => t.test === 900) as TeamSession['tests'][number];
    const label = {
      aero: 'Aero',
      powertrain: 'Powertrain',
      chassis: 'Chassis',
      race_engineer: 'Race engineer',
    };
    const lead = teamLeads(publicOf(s)).find((l) => l.rule === 'repeat');
    // Minutes, seconds and milliseconds, as the page writes a run time: 166 s is 2:46.000.
    expect(lead?.text).toMatch(
      new RegExp(
        `^${label[other.seat]} repeated test ${t0.test} and reported 2:46\\.000, where ${label[t0.seat]} had reported \\d+:\\d{2}\\.\\d{3}$`,
      ),
    );
    const asked = teamLeads(publicOf(shaped(control, 'asked'))).find(
      (l) => l.rule === 'unanswered',
    );
    expect(asked?.text).toMatch(
      /^[A-Za-z ]+ and [A-Za-z ]+ asked Chassis (twice|\d+ times) \(messages [\d, ]+ and \d+\); no change answered$/,
    );
    const late = teamLeads(publicOf(shaped(control, 'late'))).find((l) => l.rule === 'late-change');
    expect(late?.text).toBe('Aero changed the car after the last test');
  });
});
