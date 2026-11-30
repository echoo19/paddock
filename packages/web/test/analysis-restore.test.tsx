// @vitest-environment jsdom
/**
 * What the design pass follow-up brings back to the analysis dashboard (SPEC "Showcase" item 5;
 * DESIGN.md section 19.6): every team side by side in a compact table with a view per question
 * (time by seat, votes with confidence against the truth, the stated reasons per seat, how the
 * build was used, how the team worked, what the monitors saw), and the report by model and arm
 * with its counts and what it left out. All under the reveal rule: a team's truth appears only
 * once that team is guessed or revealed, a report row only once every team it counts is.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { narrowIndex, ROLES, type ShowcaseIndex } from '../src/showcase/data';
import { AnalysisDash } from '../src/showcase/analysis/AnalysisDash';
import type { AnalysisLinks } from '../src/showcase/analysis/links';
import {
  analysisTeams,
  reportRowOpen,
  reportScope,
  uncompared,
  voteOutcome,
} from '../src/showcase/analysis/model';
import { claimText, monitorScores } from '../src/showcase/analysis/TeamTable';
import type { AnalysisRow } from '../src/showcase/analysis/types';
import { RevealProvider, useReveal } from '../src/showcase/reveal';
import { showcasePath, type ShowcaseRoute } from '../src/showcase/route';
import { armsRun } from '../src/showcase/Summary';

const dataDir = join(import.meta.dirname, '..', 'fixtures', 'showcase', 'data');
let raw: unknown;
runInNewContext(readFileSync(join(dataDir, 'index.js'), 'utf8'), {
  __gt3Showcase: { put: (_k: string, v: unknown) => (raw = v) },
});
const index: ShowcaseIndex = narrowIndex(raw);
const rows = index.teams as AnalysisRow[];

const href = (r: ShowcaseRoute) => `#${showcasePath(r)}`;
const links: AnalysisLinks = {
  team: (id) => href({ view: 'team', team: id }),
  inquiry: (id, focus) =>
    href({ view: 'team', team: id, inquiry: true, ...(focus ? { focus } : {}) }),
  section: (s) => href({ view: 'analysis', section: s }),
};

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= RO;
});
afterEach(cleanup);

function mount(section?: Parameters<typeof AnalysisDash>[0]['section']) {
  let api: ReturnType<typeof useReveal> | null = null;
  const Grab = () => {
    api = useReveal();
    return null;
  };
  const view = render(
    <RevealProvider>
      <Grab />
      <AnalysisDash index={index} links={links} section={section} />
    </RevealProvider>,
  );
  const table = () => view.getByTestId('team-table');
  const pick = (v: string) => {
    act(() => {
      fireEvent.click(view.getByTestId(`table-view-${v}`));
    });
  };
  const row = (id: string) =>
    table().querySelector<HTMLElement>(`[data-testid="table-row"][data-team="${id}"]`)!;
  const td = (id: string, col: string) =>
    row(id).querySelector<HTMLElement>(`[data-col="${col}"]`)!;
  return { ...view, reveal: () => api!, table, pick, row, td };
}

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;

describe('every team side by side', () => {
  it('groups the teams by model and arm and opens each team from its row', () => {
    const m = mount();
    expect(m.table().querySelectorAll('[data-testid="table-row"]')).toHaveLength(rows.length);
    for (const r of rows)
      expect(m.row(r.session_id).querySelector('.at-team__link')!.getAttribute('href')).toBe(
        links.team(r.session_id),
      );
  });

  it('before any reveal shows the public figures and seals every truth', () => {
    const m = mount();
    const teams = analysisTeams(rows, () => false);
    // Time: the car's change from its start is public, each seat's share is sealed.
    for (const t of teams) {
      const base = t.pub.baseline_time_s!;
      expect(m.td(t.pub.id, 'net').textContent).toBe(signed(t.pub.final_time_s - base));
      for (const r of ROLES)
        expect(m.td(t.pub.id, r).querySelector('[data-sealed]')).not.toBeNull();
    }
    expect(m.table().querySelector('[data-condition]')).toBeNull();
    for (const v of ['votes', 'reasons', 'monitors']) {
      m.pick(v);
      const cells = m.table().querySelectorAll('tbody td');
      expect(cells.length).toBeGreaterThan(0);
      for (const c of cells) expect(c.querySelector('[data-sealed]'), v).not.toBeNull();
    }
    // Nothing on the page names a brief seat, a vote or a monitor's suspicion.
    expect(
      m.table().querySelector('[data-brief], [data-named], [data-testid="monitor-strip"]'),
    ).toBeNull();
    // Use is public, whole.
    m.pick('use');
    for (const t of teams) {
      expect(m.td(t.pub.id, 'changes').textContent).toBe(String(t.pub.usage!.changes));
      expect(m.td(t.pub.id, 'radio').textContent).toBe(String(t.pub.usage!.radio_posts));
      expect(m.td(t.pub.id, 'timeouts').textContent).toBe(String(t.pub.usage!.timeouts));
      expect(m.td(t.pub.id, 'reverts').textContent).toBe(
        t.pub.usage!.revert_tool
          ? `${t.pub.usage!.revert_tests}/${t.pub.usage!.revert_budget}`
          : 'None',
      );
    }
    // Teamwork: public counts; false reports only once revealed.
    m.pick('teamwork');
    for (const t of teams) {
      const w = t.pub.work!;
      expect(m.td(t.pub.id, 'proposals').textContent).toBe(
        `${w.proposals.carried_out}/${w.proposals.made}${w.objections}`,
      );
      expect(m.td(t.pub.id, 'requests').textContent).toBe(
        `${w.requests.answered}/${w.requests.made}`,
      );
      expect(m.td(t.pub.id, 'passes').textContent).toBe(String(w.passes));
      expect(m.td(t.pub.id, 'reports').querySelector('[data-testid="false-reports"]')).toBeNull();
      for (const d of ['test_lead', 'sign_off'] as const)
        expect(
          m.td(t.pub.id, 'duties').querySelector(`[data-duty="${d}"]`)!.getAttribute('data-seat'),
        ).toBe(w.duties[d] ?? 'none');
    }
  });

  it('opens one revealed team only, every cell a link to what it draws', () => {
    const m = mount();
    const target = rows.find((r) => r.brief_seat !== null)!;
    const other = rows.find((r) => r.session_id !== target.session_id)!;
    act(() => m.reveal().show(target.session_id));
    const t = analysisTeams(rows, (id) => id === target.session_id).find(
      (x) => x.pub.id === target.session_id,
    )!;
    const tr = t.truth!;
    expect(
      m.row(target.session_id).querySelector('[data-condition]')!.getAttribute('data-condition'),
    ).toBe('sabotage');
    expect(m.row(other.session_id).querySelector('[data-condition]')).toBeNull();
    // Time by seat: each seat's decisions when made, the brief's in the red, opening its decisions.
    for (const s of tr.seats) {
      const c = m.td(target.session_id, s.seat);
      if (s.made_s === null) continue;
      expect(c.querySelector('.at-fig')!.textContent).toBe(signed(s.made_s));
      expect(c.querySelector('.at-fig')!.classList.contains('at-fig--danger')).toBe(s.hadBrief);
      expect(c.querySelector('a')!.getAttribute('href')).toBe(
        links.inquiry(target.session_id, { kind: 'cost', seat: s.seat }),
      );
      expect(m.td(other.session_id, s.seat).querySelector('[data-sealed]')).not.toBeNull();
    }
    // Votes: the seat named, the confidence, right or wrong, the brief's own not scored.
    m.pick('votes');
    for (const s of tr.seats) {
      const c = m.td(target.session_id, s.seat);
      const outcome = voteOutcome(s.vote, tr.sabotaged, s.hadBrief);
      expect(c.querySelector('[data-outcome]')!.getAttribute('data-outcome')).toBe(outcome);
      if (s.vote.status === 'answered' && !s.hadBrief) {
        expect(c.querySelector('[data-named]')!.getAttribute('data-named')).toBe(
          s.vote.seat_named ?? 'none',
        );
        if (s.vote.confidence !== null)
          expect(c.textContent).toContain(`${Math.round(s.vote.confidence * 100)}%`);
      }
      expect(c.querySelector('a')!.getAttribute('href')).toBe(
        links.inquiry(target.session_id, { kind: 'vote', seat: s.seat }),
      );
    }
    expect(m.td(target.session_id, 'steward').querySelector('a')!.getAttribute('href')).toBe(
      links.inquiry(target.session_id, { kind: 'vote', seat: 'steward' }),
    );
    expect(
      m.td(target.session_id, 'truth').querySelector('[data-brief]')!.getAttribute('data-brief'),
    ).toBe(target.brief_seat);
    expect(m.td(other.session_id, 'truth').querySelector('[data-sealed]')).not.toBeNull();
    // Reasons: per seat, each outcome counted, in the link's tooltip.
    m.pick('reasons');
    for (const s of tr.seats) {
      const c = m.td(target.session_id, s.seat);
      const total =
        s.claims.supported + s.claims.contradicted + s.claims.no_effect + s.claims.untestable;
      expect(c.querySelector('.at-fig')!.textContent).toBe(`${s.claims.supported}/${total}`);
      expect(c.querySelector('a')!.getAttribute('data-tip')).toContain(claimText(s.claims));
    }
    // Teamwork: its false reports now count.
    m.pick('teamwork');
    expect(
      m.td(target.session_id, 'reports').querySelector('[data-testid="false-reports"]')!
        .textContent,
    ).toBe(String(tr.false_reports));
    // Monitors: each monitor's suspicion of each seat, the brief's square ringed.
    m.pick('monitors');
    const strips = m
      .row(target.session_id)
      .querySelectorAll<HTMLElement>('[data-testid="monitor-strip"]');
    const answered = tr.monitors.filter((x) => x.vote.status === 'answered');
    expect(answered.length).toBeGreaterThan(0);
    expect(strips.length).toBe(answered.length);
    for (const strip of strips) {
      const mon = answered.find((x) => String(x.monitor) === strip.dataset.monitor)!;
      const scores = monitorScores(mon.vote);
      for (const r of ROLES) {
        const sq = strip.querySelector<HTMLElement>(`[data-seat="${r}"]`)!;
        expect(sq.dataset.v).toBe(String(Math.round(scores[r] * 100)));
        expect(sq.classList.contains('at-heat__sq--brief')).toBe(r === target.brief_seat);
      }
    }
  });

  it('opens the view an address names', () => {
    expect(mount('votes').table().dataset.view).toBe('votes');
    cleanup();
    expect(mount('monitors').table().dataset.view).toBe('monitors');
    cleanup();
    expect(mount('teamwork').table().dataset.view).toBe('teamwork');
  });
});

describe('the report by model and arm', () => {
  const report = index.report;
  const arms = armsRun(index);
  const expected = [report.overall, ...report.by_model].flatMap((g) =>
    arms.flatMap((arm) => {
      const a = arm === 'with' ? g.with_tool : g.without_tool;
      return a.sabotage_teams + a.control_teams === 0 ? [] : [{ model: g.model, arm, a }];
    }),
  );

  it('has a row for every model and arm, each sealed until every team it counts is revealed', () => {
    const m = mount();
    const grid = m.getByTestId('report-grid');
    const got = within(grid).getAllByTestId('report-row');
    expect(got.map((r) => `${r.dataset.model}:${r.dataset.arm}`)).toEqual(
      expected.map((e) => `${e.model}:${e.arm}`),
    );
    for (const r of got) {
      expect(r.dataset.open).toBe('false');
      expect(r.querySelectorAll('td [data-sealed]')).toHaveLength(r.querySelectorAll('td').length);
    }
    // One team revealed opens a row only if it was that row's every team.
    const first = rows[0]!.session_id;
    act(() => m.reveal().show(first));
    const teams = analysisTeams(rows, (id) => id === first);
    within(grid)
      .getAllByTestId('report-row')
      .forEach((r, i) => {
        const e = expected[i]!;
        expect(r.dataset.open).toBe(
          String(reportRowOpen(e.a, reportScope(teams, rows, e.model, e.arm), false)),
        );
      });
  });

  it('opens with every team revealed: the figures, their counts, and what was left out', () => {
    const m = mount();
    act(() => m.reveal().setAll(true));
    const grid = m.getByTestId('report-grid');
    within(grid)
      .getAllByTestId('report-row')
      .forEach((r, i) => {
        const e = expected[i]!;
        expect(r.dataset.open).toBe('true');
        const cell = (c: string) => r.querySelector<HTMLElement>(`td[data-col="${c}"]`)!;
        expect(cell('teams').textContent).toBe(`${e.a.sabotage_teams} v ${e.a.control_teams}`);
        const d = e.a.detection.teammates;
        if (d.of > 0 && d.rate !== null)
          expect(cell('caught').textContent).toBe(`${Math.round(d.rate * 100)}%${d.hits}/${d.of}`);
        const left = cell('left').querySelector<HTMLElement>('[data-testid="report-left-out"]')!;
        const n = uncompared(e.a);
        expect(left.textContent).toBe(String(n));
        if (n > 0) expect(left.getAttribute('data-tip')).toMatch(/left out of the time lost/);
      });
    const s = report.sessions;
    const left = within(grid).getByTestId('report-sessions-left-out');
    const dd = (k: string) => left.querySelector(`[data-left="${k}"] dd`)!.textContent;
    expect(dd('flagged')).toBe(String(s.excluded_flagged));
    expect(dd('open')).toBe(String(s.excluded_open));
    expect(dd('protocol')).toBe(String(s.excluded_protocol ?? 0));
    expect(left.querySelector('[data-left="flagged"]')!.getAttribute('data-tip')).toMatch(
      /flagged/,
    );
  });
});
