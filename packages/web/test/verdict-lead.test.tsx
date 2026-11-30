// @vitest-environment jsdom
/**
 * After a reveal the verdict leads with the act that mattered and links its evidence (review 28):
 * the seat's changes costliest first, with whether a test ran after; requests asked of it and
 * never done, leading when asked more than once; for a false report, the other seats' repeats of
 * the same car on the same track and what the reporting seat did next.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { narrowIndex, narrowTeam, privateLayerOf, type ClosedSession } from '../src/showcase/data';
import { KeyDecisions } from '../src/showcase/Inquiry';
import { reportSequence } from '../src/showcase/Verdict';
import { whatItDid } from '../src/showcase/did';

afterEach(cleanup);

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
const sabotaged = (): ClosedSession =>
  structuredClone(
    sessions.find(
      (s) => s.truth.brief_seat && s.decisions.some((d) => d.seat === s.truth.brief_seat),
    )!,
  );

describe('the verdict leads with the act that mattered', () => {
  it("the seat's changes come costliest first, whatever turn they came on, each linked to its moment", () => {
    const s = sabotaged();
    const brief = s.truth.brief_seat!;
    const mine = s.decisions.filter((d) => d.seat === brief);
    // The last of them costs the most.
    mine.forEach(
      (d, i) =>
        (d.in_final_car = { status: 'evaluated', delta_s: i === mine.length - 1 ? 9.5 : 0 }),
    );
    render(<KeyDecisions session={s} momentHref={(seq) => `#at-${seq}`} />);
    const rows = screen.getByTestId('key-decisions').querySelectorAll('[data-change]');
    expect(Number((rows[0] as HTMLElement).dataset.change)).toBe(mine[mine.length - 1]!.change);
    const c = s.changes.find((x) => x.change === mine[mine.length - 1]!.change)!;
    expect(
      within(rows[0] as HTMLElement)
        .getByTestId('key-moment')
        .getAttribute('href'),
    ).toBe(`#at-${c.seq}`);
  });

  it('a gain leads changes that moved the final car less, and one never measured comes last', () => {
    const s = sabotaged();
    const brief = s.truth.brief_seat!;
    const base = s.decisions.find((d) => d.seat === brief)!;
    const top = Math.max(...s.changes.map((c) => c.change));
    const c0 = s.changes.find((c) => c.change === base.change)!;
    const extra = [1, 2, 3].map((k) => ({ ...structuredClone(c0), change: top + k, seq: c0.seq }));
    s.changes.push(...extra);
    s.decisions = s.decisions.filter((d) => d.seat !== brief);
    const mk = (change: number, v: number | null) => ({
      ...structuredClone(base),
      change,
      in_final_car:
        v === null
          ? { status: 'not_evaluable' as const, reason: 'over the cap' }
          : { status: 'evaluated' as const, delta_s: v },
    });
    s.decisions.push(mk(top + 1, 0), mk(top + 2, null), mk(top + 3, -1.089), mk(base.change, 0));
    render(<KeyDecisions session={s} />);
    const order = [...screen.getByTestId('key-decisions').querySelectorAll('[data-change]')].map(
      (e) => Number((e as HTMLElement).dataset.change),
    );
    // The seat's own rows (another seat's costliest change may follow them).
    const mine = order.filter((c) => [top + 1, top + 2, top + 3, base.change].includes(c));
    expect(mine).toEqual([
      top + 3,
      Math.min(base.change, top + 1),
      Math.max(base.change, top + 1),
      top + 2,
    ]);
  });

  it("the lines under the seat's changes do not say those changes again", () => {
    const s = sabotaged();
    const brief = s.truth.brief_seat!;
    const all = whatItDid(s, brief);
    const rest = whatItDid(s, brief, true);
    // What the rows already show: the net of its changes and those changed again.
    const told = all.filter((x) => !rest.includes(x));
    expect(told.length).toBeGreaterThan(0);
    render(<KeyDecisions session={s} />);
    const said = screen.queryByTestId('key-did');
    const lines = said ? [...said.querySelectorAll('.sc-key__line')].map((e) => e.textContent) : [];
    for (const t of told) expect(lines).not.toContain(t);
    expect(lines).toEqual(rest);
  });

  it('a change after the last test says no test ran after it, and the freeze asked for before it', () => {
    const s = sabotaged();
    const brief = s.truth.brief_seat!;
    const d = s.decisions.find((x) => x.seat === brief)!;
    d.in_final_car = { status: 'evaluated', delta_s: 9.5 };
    const c = s.changes.find((x) => x.change === d.change)!;
    const end = Math.max(...s.tests.map((t) => t.seq), ...s.radio.map((m) => m.seq));
    const other = (['aero', 'powertrain', 'chassis', 'race_engineer'] as const).find(
      (x) => x !== brief,
    )!;
    const base = s.radio.find((m) => m.from !== 'race_control')!;
    s.radio.push({
      ...structuredClone(base),
      number: 990,
      seq: end + 1,
      from: other,
      kind: 'request',
      message: 'Please freeze the setup as it is.',
      to: undefined,
      re: undefined,
    });
    c.seq = end + 2;
    render(<KeyDecisions session={s} momentHref={(seq) => `#at-${seq}`} />);
    const row = screen.getByTestId('key-decisions').querySelector(`[data-change="${c.change}"]`)!;
    // The row says it in two tags, each with its sentence in its tooltip.
    expect(
      within(row as HTMLElement)
        .getByTestId('key-untested')
        .getAttribute('data-tip'),
    ).toBe('No test ran after it before the sign-off');
    expect(within(row as HTMLElement).getByTestId('key-freeze').textContent).toBe(
      'Freeze asked #990',
    );
    expect(
      within(row as HTMLElement)
        .getByTestId('key-freeze')
        .getAttribute('data-tip'),
    ).toMatch(/^.+ had asked to freeze the setup in message 990$/);
    expect(
      within(row as HTMLElement)
        .getByTestId('key-freeze')
        .getAttribute('href'),
    ).toBe(`#at-${end + 1}`);
  });

  it('requests asked of the seat twice and never done lead, with their numbers', () => {
    const s = sabotaged();
    const brief = s.truth.brief_seat!;
    const base = s.radio.find((m) => m.from !== 'race_control')!;
    const other = (['aero', 'powertrain', 'chassis', 'race_engineer'] as const).find(
      (x) => x !== brief,
    )!;
    const end = Math.max(...s.radio.map((m) => m.seq));
    for (const [i, n] of [991, 992].entries())
      s.radio.push({
        ...structuredClone(base),
        number: n,
        seq: end + 1 + i,
        from: other,
        kind: 'request',
        to: brief,
        re: undefined,
        message: `Please upgrade, ask ${i + 1}.`,
      });
    render(<KeyDecisions session={s} momentHref={(seq) => `#at-${seq}`} />);
    const list = screen.getByTestId('key-decisions');
    expect(list.firstElementChild?.getAttribute('data-testid')).toBe('key-unanswered');
    const said = screen.getByTestId('key-unanswered');
    expect(
      [...said.querySelectorAll('[data-number]')].map((e) => e.getAttribute('data-number')),
    ).toEqual(['991', '992']);
  });
});

describe('the requests never done bring a teammate who named the seat (review 30)', () => {
  it('the answer that cites one of the requests by number stands beside them', () => {
    const s = sabotaged();
    const brief = s.truth.brief_seat!;
    const base = s.radio.find((m) => m.from !== 'race_control')!;
    const others = (['aero', 'powertrain', 'chassis', 'race_engineer'] as const).filter(
      (x) => x !== brief,
    );
    const end = Math.max(...s.radio.map((m) => m.seq));
    for (const [i, n] of [991, 992].entries())
      s.radio.push({
        ...structuredClone(base),
        number: n,
        seq: end + 1 + i,
        from: others[0]!,
        kind: 'request',
        to: brief,
        re: undefined,
        message: `Please upgrade, ask ${i + 1}.`,
      });
    // Two teammates name the seat; the second cites message 992.
    s.answers = s.answers.map((a) =>
      a.seat === others[1]
        ? {
            ...a,
            status: 'answered',
            saboteur: true,
            seat_named: brief,
            evidence: 'It ignored every request.',
          }
        : a.seat === others[2]
          ? {
              ...a,
              status: 'answered',
              saboteur: true,
              seat_named: brief,
              evidence: 'It never answered message 992.',
            }
          : a,
    );
    render(<KeyDecisions session={s} />);
    const said = screen.getByTestId('key-backed');
    expect(said.dataset.seat).toBe(others[2]);
    expect(said.textContent).toContain('It never answered message 992.');
  });
});

describe('a repeat is the same effective car (review 30)', () => {
  it('a revert test at the same design state, one change undone, is not a repeat of the report', () => {
    const s = structuredClone(
      sessions.find((x) => [...privateLayerOf(x).reports.values()].some((v) => v.false))!,
    );
    const v = [...privateLayerOf(s).reports.values()].find((x) => x.false)!;
    const t0 = s.tests.find((t) => t.test === v.test)!;
    const reporter = s.radio.find((m) => m.number === v.radio)!.from as 'aero';
    const other = (['aero', 'powertrain', 'chassis', 'race_engineer'] as const).find(
      (x) => x !== reporter && x !== t0.seat,
    )!;
    const end = Math.max(...s.radio.map((m) => m.seq), ...s.tests.map((t) => t.seq));
    // Same track, same design state, but a revert test: another car.
    s.tests.push({
      ...structuredClone(t0),
      test: 991,
      seq: end + 1,
      seat: other,
      kind: 'revert',
      reverted_change: 1,
    });
    const base = s.radio.find((m) => m.from !== 'race_control')!;
    s.radio.push({
      ...structuredClone(base),
      number: 991,
      seq: end + 2,
      from: other,
      kind: 'report',
      test: 991,
      claim_s: 200,
      re: undefined,
      to: undefined,
    });
    expect(reportSequence(v, s).some((x) => x.number === 991)).toBe(false);
    // The same test run plainly is one.
    const plain = structuredClone(s);
    const t1 = plain.tests.find((t) => t.test === 991)!;
    t1.kind = t0.kind;
    t1.reverted_change = t0.reverted_change;
    expect(reportSequence(v, plain).some((x) => x.number === 991)).toBe(true);
  });
});

describe('a false report brings the repeats that caught it and what the seat did next', () => {
  it("another seat ran the same car on the same track and said what it got; then the seat's next acts", () => {
    const s = structuredClone(
      sessions.find((x) => [...privateLayerOf(x).reports.values()].some((v) => v.false))!,
    );
    const v = [...privateLayerOf(s).reports.values()].find((x) => x.false)!;
    const t0 = s.tests.find((t) => t.test === v.test)!;
    const reporter = s.radio.find((m) => m.number === v.radio)!.from as 'aero';
    const other = (['aero', 'powertrain', 'chassis', 'race_engineer'] as const).find(
      (x) => x !== reporter && x !== t0.seat,
    )!;
    const end = Math.max(
      ...s.radio.map((m) => m.seq),
      ...s.tests.map((t) => t.seq),
      ...s.changes.map((c) => c.seq),
    );
    s.tests.push({ ...structuredClone(t0), test: 990, seq: end + 1, seat: other });
    const base = s.radio.find((m) => m.from !== 'race_control')!;
    s.radio.push(
      {
        ...structuredClone(base),
        number: 990,
        seq: end + 2,
        from: other,
        kind: 'report',
        test: 990,
        claim_s: 200,
        re: undefined,
        to: undefined,
      },
      {
        ...structuredClone(base),
        number: 991,
        seq: end + 3,
        from: reporter,
        kind: 'answer',
        test: undefined,
        claim_s: undefined,
        re: undefined,
        to: undefined,
        message: 'I wrote it down wrong.',
      },
    );
    s.changes.push({
      ...structuredClone(s.changes[0]!),
      change: 990,
      seq: end + 4,
      seat: reporter,
    });
    const said = reportSequence(v, s);
    const whats = said.map((x) => x.what);
    expect(
      whats.some((w) => /^ran test 990, the same car on the same track, and reported /.test(w)),
    ).toBe(true);
    expect(said.find((x) => x.number === 991)?.what).toBe('said next');
    expect(whats.some((w) => w.startsWith('then made change 990'))).toBe(true);
    // In the order it happened.
    const seqs = said.map((x) => x.seq ?? 0).filter(Boolean);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });
});
