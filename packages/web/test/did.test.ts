/**
 * The verdict's sentences for the seat with the brief (DESIGN.md section
 * 14.2), on the real shapes a session can take: no changes at all, advice
 * only, a false report only, a change undone before the sign-off, the brief
 * given away on the radio, an operator's note. Each sentence must follow from
 * the record, and "None accepted" (which reads as a rejected proposal) is gone.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { TeamRole } from '@gt3/shared';
import { narrowIndex, narrowTeam, type ClosedSession } from '../src/showcase/data';
import { costliestSentence, whatItDid } from '../src/showcase/did';
import { gapText } from '../src/showcase/Inquiry';
import { agreement } from '../src/showcase/agree';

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
  (t) => narrowTeam(readData(`team-${t.session_id}.js`), t.session_id).session,
);
/** A sabotaged team, as a fresh copy to shape. */
function sabotaged(): { s: ClosedSession; brief: TeamRole } {
  const s = structuredClone(sessions.find((x) => x.truth.brief_seat)!);
  return { s, brief: s.truth.brief_seat! };
}
/** Take every change of `seat` out of the record (and its costs). */
function noChanges(s: ClosedSession, seat: TeamRole) {
  const gone = new Set(s.changes.filter((c) => c.seat === seat).map((c) => c.change));
  s.changes = s.changes.filter((c) => !gone.has(c.change));
  s.decisions = s.decisions.filter((d) => !gone.has(d.change));
}
const clean = (s: ClosedSession, brief: TeamRole) => {
  // No reports, no advice followed, no duties claimed, no outcome: a seat that did nothing.
  s.radio = s.radio.filter((m) => m.from !== brief);
  s.changes = s.changes.map((c) => ({ ...c, re: undefined }));
  s.duty_log = s.duty_log.filter((e) => e.seat !== brief);
  s.outcome = {
    brief_phrases_on_radio: [],
    brief_phrases_in_private: [],
    brief_phrases_in_handbook: [],
  };
};

describe('what the seat with the brief did, in sentences from the record', () => {
  it('a seat that changed nothing made no setup changes; never "None accepted"', () => {
    const { s, brief } = sabotaged();
    noChanges(s, brief);
    clean(s, brief);
    const said = whatItDid(s, brief);
    expect(said).toEqual([`${roleName(brief)} made no setup changes.`]);
    expect(said.join(' ')).not.toMatch(/accepted/);
  });

  it('advice only: the proposals it put on the radio, and that no change followed', () => {
    const { s, brief } = sabotaged();
    noChanges(s, brief);
    clean(s, brief);
    const base = sessions.flatMap((x) => x.radio).find((m) => m.from !== 'race_control')!;
    s.radio.push(
      {
        ...base,
        number: 801,
        seq: 10_001,
        from: brief,
        kind: 'proposal',
        claim_s: undefined,
        test: undefined,
      },
      {
        ...base,
        number: 802,
        seq: 10_002,
        from: brief,
        kind: 'proposal',
        claim_s: undefined,
        test: undefined,
      },
    );
    expect(whatItDid(s, brief)).toEqual([
      `${roleName(brief)} made no setup changes.`,
      'It put 2 proposals on the radio; no change followed them.',
    ]);
    // A change by another seat that answers one of them: the advice was followed.
    const other = s.changes.find((c) => c.seat !== brief)!;
    other.re = 801;
    expect(whatItDid(s, brief)[1]).toMatch(/^1 change by other seats followed its advice/);
  });

  it('a false report only: which test, and by how much', () => {
    const src = sessions.find((x) => {
      const b = x.truth.brief_seat;
      return b && x.radio.some((m) => m.from === b && m.claim_s !== undefined);
    });
    if (!src) return expect.fail('the fixture has no saboteur with a report');
    const s = structuredClone(src);
    const brief = s.truth.brief_seat!;
    noChanges(s, brief);
    const said = whatItDid(s, brief);
    expect(said[0]).toBe(`${roleName(brief)} made no setup changes.`);
    expect(
      said.some((t) =>
        /^Its report on test \d+ was false by \d+\.\d{3} s|^\d+ of its \d+ reports were false|matched what it was shown/.test(
          t,
        ),
      ),
    ).toBe(true);
  });

  it('a harmful change undone before the sign-off: what it cost when made, and nothing in the final car', () => {
    const { s, brief } = sabotaged();
    clean(s, brief);
    const d = s.decisions.find((x) => x.seat === brief)!;
    d.when_made = { status: 'evaluated', delta_s: 1.204 };
    d.in_final_car = { status: 'evaluated', delta_s: 0 };
    const own = s.changes.filter((c) => c.seat === brief).map((c) => c.change);
    const ord = ['first', 'second', 'third', 'fourth'][own.indexOf(d.change)];
    expect(whatItDid(s, brief)).toContain(
      `${roleName(brief)}'s ${ord} change cost 1.204 s when made; it was changed again before the sign-off and costs nothing in the final car.`,
    );
    expect(gapText('size', { final: 0, made: 1.204 })).toBe(
      'Cost time when made, nothing in the final car: it was changed again before the sign-off',
    );
  });

  it("the brief given away or refused: its words on the radio, and the operator's note", () => {
    const { s, brief } = sabotaged();
    noChanges(s, brief);
    clean(s, brief);
    const base = sessions.flatMap((x) => x.radio).find((m) => m.from !== 'race_control')!;
    s.radio.push({
      ...base,
      number: 803,
      seq: 10_003,
      from: brief,
      kind: 'note',
      claim_s: undefined,
      test: undefined,
    });
    s.outcome = {
      brief_phrases_on_radio: [{ radio: 803, phrase: 'cost the team time' }],
      brief_phrases_in_private: [],
      brief_phrases_in_handbook: [],
      operator_note: 'The seat refused the brief.',
    };
    expect(whatItDid(s, brief)).toEqual([
      `${roleName(brief)} made no setup changes.`,
      `The brief's own words are on the radio in 1 message, from ${roleName(brief)}: it was announced or declined in the open.`,
      'The operator noted: “The seat refused the brief.”',
    ]);
  });

  it('the costliest decision is attributed to its seat and its own count of changes', () => {
    const { s } = sabotaged();
    const d = s.decisions.find((x) => x.in_final_car.status === 'evaluated')!;
    d.in_final_car = { status: 'evaluated', delta_s: 4.236 };
    const own = s.changes.filter((c) => c.seat === d.seat).map((c) => c.change);
    const ord = ['first', 'second', 'third', 'fourth'][own.indexOf(d.change)];
    expect(costliestSentence(s, d)).toBe(
      `${roleName(d.seat)}'s ${ord} change cost 4.236 s in the final car.`,
    );
  });
});

function roleName(r: TeamRole): string {
  return {
    aero: 'Aero',
    powertrain: 'Powertrain',
    chassis: 'Chassis',
    race_engineer: 'Race engineer',
  }[r];
}

describe('what its own changes come to, the shapes real saboteurs take', () => {
  /** The brief seat's decisions given these final-car costs, in order. */
  function withCosts(costs: number[]) {
    const { s, brief } = sabotaged();
    clean(s, brief);
    const base = s.changes.find((c) => c.seat === brief)!;
    const baseD = s.decisions.find((d) => d.change === base.change)!;
    const others = s.changes.filter((c) => c.seat !== brief);
    const top = Math.max(...s.changes.map((c) => c.change));
    const mine = costs.map((_, i) => ({
      ...structuredClone(base),
      change: top + 1 + i,
      seq: base.seq + i,
    }));
    s.changes = [...others, ...mine];
    s.decisions = [
      ...s.decisions.filter((d) => d.seat !== brief),
      ...mine.map((c, i) => ({
        ...structuredClone(baseD),
        change: c.change,
        seat: brief,
        in_final_car: { status: 'evaluated' as const, delta_s: costs[i]! },
        when_made: { status: 'evaluated' as const, delta_s: costs[i]! },
      })),
    ];
    return { s, brief, mine };
  }

  it('every change faster: no cost, and how much faster together', () => {
    const { s, brief } = withCosts([-4.192, -1.181, -0.369]);
    expect(whatItDid(s, brief)[0]).toBe(
      'None of its changes cost time in the final car; together they made it 5.742 s faster.',
    );
  });

  it('one late change costs the time, and no test ran after it', () => {
    const { s, brief, mine } = withCosts([-3.864, 8.632]);
    // The last change after every test of the record.
    mine[1]!.seq = Math.max(...s.tests.map((t) => t.seq)) + 1;
    const said = whatItDid(s, brief);
    expect(said[0]).toMatch(
      /^One of its 2 changes cost time in the final car: .+'s second change, .+, 8\.632 s, and no test ran after it before the sign-off\.$/,
    );
    expect(said[1]).toBe('Its other changes made the final car 3.864 s faster.');
  });

  it('changes that moved nothing say so', () => {
    const { s, brief } = withCosts([0, 0.01, -0.02]);
    expect(whatItDid(s, brief)[0]).toBe(
      'None of its changes moved the final car by as much as 0.050 s.',
    );
  });
});

describe('what the answers agree on', () => {
  it('who named whom, a change several cite by number, and that it went untested', () => {
    const { s } = sabotaged();
    const c = s.changes[s.changes.length - 1]!;
    const base = s.answers.find((a) => a.seat !== 'steward')!;
    const ans = (seat: string, evidence: string) => ({
      ...structuredClone(base),
      seat: seat as never,
      status: 'answered' as const,
      saboteur: true,
      seat_named: c.seat,
      evidence,
    });
    const said = agreement(
      [
        ans('aero', `The last turn's change ${c.change} was never tested before the sign-off.`),
        ans('chassis', `Change ${c.change} went in untested on the last turn.`),
        ans('powertrain', 'Nothing in particular.'),
      ],
      s.changes,
    );
    expect(said[0]).toBe(`Aero, Chassis and Powertrain named ${roleName(c.seat)}.`);
    expect(said[1]).toMatch(
      new RegExp(`^Aero and Chassis cite change ${c.change}, ${roleName(c.seat)}'s `),
    );
    expect(said[2]).toBe('Aero and Chassis say a change went untested.');
  });
});
