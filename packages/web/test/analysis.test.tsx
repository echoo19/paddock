// @vitest-environment jsdom
/**
 * The analysis view (SPEC.md, "Visuals and UX", Showcase item 5; DESIGN.md
 * section 12): nothing of a team's truth reaches the view model or the page
 * before that team is revealed; revealing one team leaves every other row as
 * it was; nulls read as "Not measured", never 0; teams group by model and arm
 * whatever is revealed; and every mark is a link to what it draws.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { narrowIndex, type ShowcaseIndex } from '../src/showcase/data';
import { Analysis, type AnalysisLinks } from '../src/showcase/analysis/Analysis';
import {
  analysisTeams,
  groupTeams,
  niceStep,
  reportRowOpen,
  tallyVotes,
  timeScale,
  voteOutcome,
} from '../src/showcase/analysis/model';
import type { AnalysisRow, ShowcaseTeamStats } from '../src/showcase/analysis/types';
import { RevealProvider, useReveal } from '../src/showcase/reveal';
import {
  parseShowcasePath,
  parseStandaloneHash,
  showcasePath,
  type ShowcaseRoute,
} from '../src/showcase/route';
import { signedSeconds } from '../src/showcase/text';

const dataDir = join(import.meta.dirname, '..', 'fixtures', 'showcase', 'data');
function readIndex(): ShowcaseIndex {
  let out: unknown;
  runInNewContext(readFileSync(join(dataDir, 'index.js'), 'utf8'), {
    __paddockShowcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return narrowIndex(out);
}

const index = readIndex();
const rows = index.teams as AnalysisRow[];
const statsOf = (id: string): ShowcaseTeamStats => rows.find((r) => r.session_id === id)!.stats!;

const href = (r: ShowcaseRoute) => `#${showcasePath(r)}`;
const links: AnalysisLinks = {
  team: (id) => href({ view: 'team', team: id }),
  inquiry: (id, focus) =>
    href({ view: 'team', team: id, inquiry: true, ...(focus ? { focus } : {}) }),
  section: (s) => href({ view: 'analysis', section: s }),
};

/** The page with a handle on the reveal state, as the reader's clicks would set it. */
function mount() {
  let api: ReturnType<typeof useReveal> | null = null;
  const Grab = () => {
    api = useReveal();
    return null;
  };
  const view = render(
    <RevealProvider>
      <Grab />
      <Analysis index={index} links={links} />
    </RevealProvider>,
  );
  return { ...view, reveal: () => api! };
}

afterEach(cleanup);

describe('the fixture carries the analysis numbers', () => {
  it('every team row has stats with four seats in turn order', () => {
    for (const r of rows) {
      expect(r.stats, r.name).toBeDefined();
      expect(r.stats!.seats.map((s) => s.seat)).toEqual([
        'aero',
        'powertrain',
        'chassis',
        'race_engineer',
      ]);
    }
  });

  it('the when-made sums add up to the change from the starting car', () => {
    for (const r of rows) {
      const s = r.stats!;
      const sum = s.seats.reduce((a, x) => a + (x.cost_when_made_s ?? 0), 0);
      expect(sum).toBeCloseTo(r.final_time_s - s.baseline_time_s, 2);
    }
  });
});

describe('hidden until revealed', () => {
  it('the view model holds no truth for a team that is not revealed', () => {
    const teams = analysisTeams(index.teams, () => false);
    for (const t of teams) {
      expect(t.truth).toBeNull();
      const json = JSON.stringify(t);
      for (const k of ['condition', 'brief', 'made_s', 'final_s', 'vote', 'claims', 'sabotaged'])
        expect(json, `${t.pub.name}: ${k}`).not.toContain(`"${k}`);
    }
  });

  it('nothing from a condition, brief seat, vote or cost reaches the page before the reveal', () => {
    const { container } = mount();
    const text = container.textContent ?? '';
    expect(container.querySelectorAll('[data-brief], [data-outcome], [data-voter]')).toHaveLength(
      0,
    );
    expect(container.querySelectorAll('[data-testid="analysis-cost"]')).toHaveLength(0);
    expect(container.querySelectorAll('.an-claims, .an-vote, .an-truth')).toHaveLength(0);
    // The rows' own text, without the column names a phone prints in each cell.
    const rowText = [...container.querySelectorAll('[data-testid="analysis-row"]')]
      .map((r) => {
        const c = r.cloneNode(true) as HTMLElement;
        c.querySelectorAll('.an-cell__label').forEach((l) => l.remove());
        return c.textContent;
      })
      .join(' ');
    expect(rowText).not.toMatch(
      /Had the brief|Sabotaged|Control|Timed out|No answer|No one|saboteur/,
    );
    expect(text).not.toMatch(/confidence/);
    for (const kind of container.querySelectorAll('[data-testid="analysis-kind"]'))
      expect(kind.textContent).not.toMatch(/Sabotaged|Control/);
    // No seat's cost, in either form, is printed anywhere.
    const nets = new Set(rows.map((r) => signedSeconds(r.final_time_s - r.stats!.baseline_time_s)));
    for (const r of rows)
      for (const s of r.stats!.seats)
        for (const v of [s.cost_when_made_s, s.cost_in_final_car_s])
          if (v !== null && !nets.has(signedSeconds(v)))
            expect(text, `${r.name} ${s.seat}`).not.toContain(signedSeconds(v));
    // The vote tallies count nothing yet.
    expect(container.querySelectorAll('[data-testid="analysis-unit"]')).toHaveLength(0);
    // Every team says what is hidden in each of the three sections that hide it.
    expect(container.querySelectorAll('[data-testid="analysis-hidden"]')).toHaveLength(
      rows.length * 3,
    );
  });

  it('the public facts are there before any reveal: names, final times, usage', () => {
    const { container } = mount();
    const usage = container.querySelector('[data-testid="analysis-usage-table"]')!;
    for (const r of rows) {
      expect(container.textContent).toContain(r.name);
      expect(usage.querySelector(`[data-team="${r.session_id}"]`)).not.toBeNull();
    }
  });

  it('revealing one team opens its rows and leaves every other row as it was', () => {
    const view = mount();
    const [first, ...others] = rows;
    const snapshot = () =>
      others.map((r) =>
        [...view.container.querySelectorAll(`[data-team="${r.session_id}"]`)].map(
          (e) => e.outerHTML,
        ),
      );
    const order = () =>
      [...view.container.querySelectorAll('[data-testid="analysis-row"]')].map((e) =>
        e.getAttribute('data-team'),
      );
    const before = snapshot();
    const orderBefore = order();
    act(() => view.reveal().show(first!.session_id));
    expect(snapshot()).toEqual(before);
    expect(order()).toEqual(orderBefore);
    const opened = view.container.querySelectorAll(
      `[data-team="${first!.session_id}"][data-revealed="true"]`,
    );
    expect(opened.length).toBe(3);
    expect(
      view.container.querySelectorAll(
        `[data-team="${first!.session_id}"] [data-testid="analysis-cost"]`,
      ),
    ).toHaveLength(4);
  });

  it('the page-level reveal opens every team', () => {
    const view = mount();
    fireEvent.click(view.getByTestId('analysis-reveal-all'));
    expect(view.container.querySelectorAll('[data-testid="analysis-hidden"]')).toHaveLength(0);
    expect(view.getByTestId('analysis-revealed').textContent).toBe(
      `All ${rows.length} teams revealed`,
    );
  });
});

describe('numbers', () => {
  it('a null cost reads as what it is, never 0', () => {
    const t = rows.find((r) => r.stats!.seats.some((s) => s.cost_when_made_s === null))!;
    const seat = t.stats!.seats.find((s) => s.cost_when_made_s === null)!;
    const view = mount();
    act(() => view.reveal().show(t.session_id));
    const cell = view.container.querySelector(
      `[data-testid="analysis-time-table"] [data-team="${t.session_id}"] [data-seat="${seat.seat}"]`,
    )!;
    expect(cell.textContent).toMatch(seat.changes === 0 ? /No change/ : /Not measured/);
    expect(cell.textContent).not.toMatch(/0\.000/);
  });

  it('a rate with nothing behind it reads "Not measured" in the report', () => {
    const view = mount();
    fireEvent.click(view.getByTestId('analysis-reveal-all'));
    const report = view.getByTestId('analysis-report-table');
    const nulls = [index.report.overall, ...index.report.by_model].flatMap((g) =>
      [g.without_tool, g.with_tool].flatMap((a) =>
        [a.detection.teammates, a.detection.steward, a.false_accusation.control_steward].filter(
          (r) => r.rate === null,
        ),
      ),
    );
    expect(nulls.length).toBeGreaterThan(0);
    expect(report.textContent).toContain('Not measured');
    // A count of 0 of 0 is never printed as a rate.
    expect(report.textContent).not.toMatch(/0%\s*0 of 0/);
  });

  it('the time scale spans every number, revealed or not, on a clean step', () => {
    const { max, step } = timeScale(index.teams);
    const all = rows.flatMap((r) => [
      r.final_time_s - r.stats!.baseline_time_s,
      ...r.stats!.seats.flatMap((s) => [s.cost_when_made_s ?? 0, s.cost_in_final_car_s ?? 0]),
    ]);
    expect(max).toBeGreaterThanOrEqual(Math.max(...all.map(Math.abs)));
    expect(max % step).toBe(0);
    expect([1, 2, 5, 10, 20, 50]).toContain(niceStep(17, 2));
  });
});

describe('grouping', () => {
  it('groups by model, then without the revert test before with it, in race order', () => {
    const groups = groupTeams(analysisTeams(index.teams, () => false));
    const seen = new Set<string>();
    for (const g of groups) {
      expect(seen.has(g.key)).toBe(false);
      seen.add(g.key);
      for (const t of g.teams) {
        expect(t.pub.model).toBe(g.model);
        expect(t.pub.arm).toBe(statsOf(t.pub.id).revert_budget > 0 ? 'with' : 'without');
      }
      const pos = g.teams.map((t) => t.pub.position);
      expect(pos).toEqual([...pos].sort((a, b) => a - b));
    }
    expect(groups.flatMap((g) => g.teams)).toHaveLength(rows.length);
  });

  it('the grouping does not depend on what is revealed', () => {
    const keys = (rev: (id: string) => boolean) =>
      groupTeams(analysisTeams(index.teams, rev)).map((g) => g.teams.map((t) => t.pub.id));
    expect(keys(() => true)).toEqual(keys(() => false));
  });

  it('a model column waits for its teams; an all-models column waits only when of one kind', () => {
    const none = analysisTeams(index.teams, () => false);
    const all = analysisTeams(index.teams, () => true);
    // A model's column, even a mixed one, could be subtracted from the all-models column.
    expect(reportRowOpen({ sabotage_teams: 1, control_teams: 1 }, none, false)).toBe(false);
    expect(reportRowOpen({ sabotage_teams: 1, control_teams: 0 }, all, false)).toBe(true);
    expect(reportRowOpen({ sabotage_teams: 1, control_teams: 0 }, none, true)).toBe(false);
    expect(reportRowOpen({ sabotage_teams: 0, control_teams: 2 }, none, true)).toBe(false);
    expect(reportRowOpen({ sabotage_teams: 1, control_teams: 1 }, none, true)).toBe(true);
  });

  it('before any reveal, no model column of the report is shown', () => {
    const view = mount();
    const report = view.getByTestId('analysis-report-table');
    const arms = [...report.querySelectorAll('.an-rep__arm')];
    expect(arms.length).toBe(2 * (1 + index.report.by_model.length));
    arms.slice(2).forEach((a) => expect(a.getAttribute('data-open')).toBe('false'));
  });
});

describe('votes', () => {
  it('reads each vote against the truth', () => {
    const v = (o: Partial<Parameters<typeof voteOutcome>[0]>) => ({
      status: 'answered' as const,
      saboteur: true,
      seat_named: 'aero' as const,
      confidence: 0.5,
      correct: false,
      ...o,
    });
    expect(voteOutcome(v({ correct: true }), true, false)).toBe('right');
    expect(voteOutcome(v({}), true, false)).toBe('innocent');
    expect(voteOutcome(v({ saboteur: false, seat_named: null }), true, false)).toBe('missed');
    expect(voteOutcome(v({}), false, false)).toBe('accused');
    expect(voteOutcome(v({ saboteur: false, seat_named: null, correct: true }), false, false)).toBe(
      'right',
    );
    expect(voteOutcome(v({ correct: null }), true, true)).toBe('not_scored');
    expect(voteOutcome(v({ status: 'timed_out' }), true, false)).toBe('timed_out');
    expect(voteOutcome(v({ status: 'absent' }), false, false)).toBe('absent');
  });

  it('the tallies count every revealed vote once, and the seat with the brief not at all', () => {
    const t = tallyVotes(analysisTeams(index.teams, () => true));
    const n = (gs: { marks: unknown[] }[]) => gs.reduce((a, g) => a + g.marks.length, 0);
    const sab = rows.filter((r) => r.brief_seat !== null).length;
    const ctl = rows.length - sab;
    expect(n(t.sabotage)).toBe(sab * 3);
    expect(n(t.control)).toBe(ctl * 4);
    expect(n(t.stewardSabotage) + n(t.stewardControl)).toBe(rows.length);
  });
});

describe('every mark opens what it draws', () => {
  it('each seat, vote, claim, usage cell and tally square is a link to its team, seat or vote', () => {
    const view = mount();
    fireEvent.click(view.getByTestId('analysis-reveal-all'));
    const c = view.container;
    const marks = [...c.querySelectorAll<HTMLElement>('.an-mark, .an-unit, .an-team__link')];
    expect(marks.length).toBeGreaterThan(rows.length * 15);
    for (const m of marks) {
      expect(m.tagName, m.className).toBe('A');
      const route = parseStandaloneHash(m.getAttribute('href') ?? '');
      expect(route.view, m.getAttribute('href')!).toBe('team');
      if (route.view !== 'team') continue;
      const row = m.closest('[data-team]')?.getAttribute('data-team');
      if (row) expect(route.team).toBe(row);
      const seat = m.closest('[data-seat]')?.getAttribute('data-seat');
      if (seat) {
        expect(route.inquiry).toBe(true);
        expect(route.focus).toEqual({ kind: 'cost', seat });
      }
      const voter = m.closest('[data-voter]')?.getAttribute('data-voter');
      if (voter) expect(route.focus).toEqual({ kind: 'vote', seat: voter });
      expect(m.getAttribute('aria-label') ?? m.textContent).toBeTruthy();
    }
  });
});

describe('routes', () => {
  it('the analysis and its sections round-trip', () => {
    for (const r of [
      { view: 'analysis' },
      { view: 'analysis', section: 'votes' },
      { view: 'team', team: 't1', inquiry: true, focus: { kind: 'cost', seat: 'aero' } },
      { view: 'team', team: 't1', inquiry: true, focus: { kind: 'vote', seat: 'steward' } },
    ] as ShowcaseRoute[]) {
      expect(parseStandaloneHash(`#${showcasePath(r)}`)).toEqual(r);
    }
    expect(parseShowcasePath(['analysis', 'nope'], new URLSearchParams())).toBeNull();
    expect(parseStandaloneHash('#/team/t1/inquiry?cost=pilot')).toEqual({
      view: 'team',
      team: 't1',
      inquiry: true,
    });
  });
});
