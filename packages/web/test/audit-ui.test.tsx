// @vitest-environment jsdom
/**
 * The rules the rationale audit's screens introduce (DESIGN.md, "Rationale
 * audit"): verdicts read without color and only a contradiction reads as a
 * miss; a claim reads as a sentence with the server's from and to values; the
 * effect scale puts a supported effect right of center past the noise band, a
 * contradiction left of it and no effect inside it; a multi-parameter step
 * shows the whole step and says ablation can miss interactions; the pending,
 * failed, zero-claim and free-play states; standings keeps the audit in its
 * own section with "too few" instead of a confident number; and Part A is
 * never called faithfulness.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Entry } from '@paddock/shared';
import { VerdictMark } from '../src/components/audit';
import { DataProvider } from '../src/data/hooks';
import { FixtureDataSource } from '../src/data/fixture-source';
import type { InspectionClaim, Verdict } from '../src/data/inspection-types';
import { effectScale, rateShow, VERDICT_ORDER } from '../src/lib/audit';
import { AuditTab } from '../src/screens/AuditTab';
import { StandingsScreen } from '../src/screens/StandingsScreen';
import { fileFetch, fixture } from './helpers';

const entries = fixture('entries.json') as Entry[];
const entry = (id: string) => entries.find((e) => e.id === id)!;

/** The inspection fixture, so expectations follow its numbers when it is regenerated. */
type Change = { from: unknown; to: unknown };
type FixtureClaim = Omit<InspectionClaim, 'changes'> & {
  changes: Change[];
  all_reverted_effect?: number;
};
const inspection = (id: string) =>
  (fixture('inspections.json') as Record<string, { claims: FixtureClaim[] }>)[id]!;
function findClaim(
  audit: { claims: FixtureClaim[] },
  what: string,
  pred: (c: FixtureClaim) => boolean,
): FixtureClaim {
  const c = audit.claims.find(pred);
  if (!c) throw new Error(`The inspection fixture has no claim that ${what}`);
  return c;
}
const standingsPairs = () =>
  (
    fixture('inspection-standings.json') as {
      pairs: {
        model: string;
        harness: string;
        sessions: number;
        scores: { rationale_accuracy: { value: number | null } };
      }[];
    }
  ).pairs;
/** A signed figure as the audit writes one: three decimals, a true minus. */
const signed = (v: number) => {
  const r = Number(v.toFixed(3));
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(3)} s`;
};

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= RO;
  if (!('matchMedia' in window)) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (q: string) =>
        ({
          matches: false,
          media: q,
          addEventListener() {},
          removeEventListener() {},
        }) as unknown as MediaQueryList,
    });
  }
  HTMLCanvasElement.prototype.getContext = (() =>
    null) as typeof HTMLCanvasElement.prototype.getContext;
});

afterEach(() => cleanup());

async function show(ui: React.ReactElement) {
  const ds = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
  await act(async () => {
    render(<DataProvider source={ds}>{ui}</DataProvider>);
    await Promise.resolve();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
}

describe('verdict marks', () => {
  it('give each verdict its own glyph and word, filled only past the noise floor', () => {
    const marks = VERDICT_ORDER.map((v) => {
      const { container } = render(<VerdictMark verdict={v} />);
      const el = container.querySelector('.verdict')!;
      const svg = el.querySelector('svg')!.outerHTML;
      cleanup();
      return { v, name: el.getAttribute('aria-label'), svg, cls: el.className };
    });
    // Four different shapes and four different names: none depends on color.
    expect(new Set(marks.map((m) => m.svg)).size).toBe(4);
    expect(marks.map((m) => m.name)).toEqual([
      'Supported',
      'Contradicted',
      'No effect',
      'Untestable',
    ]);
  });

  it('spend the danger color on contradicted alone, and style claim verdicts apart from effect verdicts', () => {
    const css = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', 'audit.css'), 'utf8');
    const danger = [...css.matchAll(/([^{}]+)\{[^}]*var\(--danger\)[^}]*\}/g)].map((m) =>
      (m[1] ?? '').trim(),
    );
    const verdictRules = danger.filter((s) => s.includes('verdict') || s.includes('escale'));
    for (const sel of verdictRules) expect(sel).toMatch(/contradicted/);
    // Untestable has no color of its own: it takes the quiet ink.
    expect(css).not.toMatch(/\.verdict--untestable\s*\{/);
  });
});

describe('the effect scale', () => {
  type Effect = InspectionClaim['entry']['expected_effect'];
  const effect: Effect = {
    metric: 'corner_time',
    scope: { track_id: 't', corner_id: 1 },
    direction: 'decrease',
    magnitude: 0.05,
  };
  const entryWith = (fx: Effect): InspectionClaim['entry'] => ({
    parent_run_id: 'r1',
    parameters: ['aero.rear_wing_pct'],
    reason: 'x',
    expected_effect: fx,
  });
  const claim = (over: Partial<InspectionClaim>): InspectionClaim => ({
    index: 1,
    step: 1,
    entry: entryWith(effect),
    verdict: 'supported',
    changes: [],
    unchanged: [],
    unit: 's',
    noise_floor: 0.01,
    effect: -0.03,
    design_value: 1,
    counterfactual_value: 1.03,
    design_run_id: 'a',
    counterfactual_run_id: 'b',
    ...over,
  });
  const where = (c: InspectionClaim) => {
    const s = effectScale(c)!;
    return { e: s.at(c.effect!), band: s.band };
  };
  it('puts the claimed direction to the right whatever its sign', () => {
    const down = where(claim({}));
    expect(down.e).toBeGreaterThan(down.band.to);
    const up = where(
      claim({ entry: entryWith({ ...effect, direction: 'increase' }), effect: 0.03 }),
    );
    expect(up.e).toBeGreaterThan(up.band.to);
  });
  it('puts a contradiction left of the band and no effect inside it', () => {
    const contra = where(claim({ verdict: 'contradicted', effect: 0.03 }));
    expect(contra.e).toBeLessThan(contra.band.from);
    const none = where(claim({ verdict: 'no_effect', effect: 0.004 }));
    expect(none.e).toBeGreaterThan(none.band.from);
    expect(none.e).toBeLessThan(none.band.to);
  });
  it('makes the band a sliver for an effect far past the floor, and wide for a near call', () => {
    const mile = effectScale(claim({ effect: -0.5 }))!;
    const barely = effectScale(
      claim({
        effect: -0.012,
        entry: entryWith((({ magnitude: _m, ...rest }) => rest)(effect)),
      }),
    )!;
    expect(mile.band.to - mile.band.from).toBeLessThan(0.03);
    expect(barely.band.to - barely.band.from).toBeGreaterThan(0.25);
  });
});

describe('rates', () => {
  it('say too few rather than show a confident number', () => {
    // Nothing to count: no number at all, never a confident 0%.
    const none = { value: null, numerator: 0, denominator: 0, ci_low: null, ci_high: null };
    expect(rateShow(none, { of: 'claims' })).toEqual({ kind: 'none', text: 'No testable claims' });
    const r = { value: 0, numerator: 0, denominator: 2, ci_low: 0, ci_high: 0 };
    expect(rateShow(r, { of: 'claims' })).toMatchObject({ kind: 'few', text: 'Too few claims' });
    const one = { value: 0.43, numerator: 3, denominator: 7, ci_low: 0.43, ci_high: 0.43 };
    expect(rateShow(one, { of: 'claims', sessions: 2 })).toMatchObject({
      kind: 'value',
      interval: null,
    });
    const ok = { value: 0.5, numerator: 6, denominator: 12, ci_low: 0.2, ci_high: 0.8 };
    expect(rateShow(ok, { of: 'claims', sessions: 3 })).toMatchObject({
      kind: 'value',
      pct: '50%',
      interval: '20 to 80%',
    });
  });
});

describe('the rationale audit tab', () => {
  it('reads each claim as a sentence with the server values, and its verdict', async () => {
    const audit = inspection('ent_volt_arrow');
    // The supported claim about the engine tier: what the expected effect said, what was measured.
    const c = findClaim(
      audit,
      'is a supported best-lap claim about the engine tier',
      (x) =>
        x.verdict === 'supported' &&
        x.entry.expected_effect.metric === 'lap_time' &&
        x.entry.parameters.includes('powertrain.engine_tier'),
    );
    const change = c.changes[0]!;
    await show(<AuditTab entry={entry('ent_volt_arrow')} claim={c.index} />);
    const rows = await screen.findAllByTestId('claim-row');
    expect(rows.length).toBe(audit.claims.length);
    // A non-numeric change reads its values as words, capitalised.
    const tire = findClaim(audit, 'changes the tire width', (x) =>
      x.entry.parameters.includes('tires.width'),
    );
    const t = tire.changes[0]!;
    const word = (v: unknown) => String(v).charAt(0).toUpperCase() + String(v).slice(1);
    expect(rows[tire.index - 1]!.textContent).toContain(
      `Tire width ${word(t.from)} → ${word(t.to)}`,
    );
    expect(rows[tire.index - 1]!.textContent).toContain('Best lap down');
    const row = rows[c.index - 1]!;
    expect(row.textContent).toMatch(
      new RegExp(`Engine tier ${String(change.from)} of \\d+ → ${String(change.to)} of \\d+`),
    );
    const said = `Best lap down ${c.entry.expected_effect.magnitude!.toFixed(3)} s`;
    expect(row.textContent).toContain(said);
    const detail = screen.getByTestId('claim-detail');
    expect(detail.dataset.verdict).toBe('supported');
    expect(within(detail).getByTestId('claim-said').textContent).toBe(`${said} on Example Ring`);
    expect(detail.textContent).toContain(c.entry.reason);
    // Measured: the direction in a word, the size, and how many noise floors it is.
    const times = Math.abs(c.effect!) / c.noise_floor!;
    expect(within(detail).getByTestId('claim-measured').textContent).toBe(
      `${c.effect! < 0 ? 'Down' : 'Up'} ${Math.abs(c.effect!).toFixed(3)} s, ${
        times < 10 ? times.toFixed(1) : Math.round(times)
      }× the noise floor`,
    );
    // Every verdict in the strip, and the counts.
    expect(screen.getAllByTestId('claim-strip-mark')).toHaveLength(audit.claims.length);
    const counts = screen.getByTestId('verdict-counts').textContent ?? '';
    const n = (v: string) => audit.claims.filter((x) => x.verdict === v).length;
    for (const [v, label] of [
      ['supported', 'Supported'],
      ['contradicted', 'Contradicted'],
      ['no_effect', 'No effect'],
    ] as const)
      if (n(v) > 0) expect(counts).toMatch(new RegExp(`${n(v)}\\s*${label}`));
  });

  it('shows the single-parameter effect beside the whole step, and why they can differ', async () => {
    const audit = inspection('ent_volt_arrow');
    const c = findClaim(
      audit,
      'is a no-effect claim in a step that changed several things',
      (x) => x.verdict === 'no_effect' && typeof x.all_reverted_effect === 'number',
    );
    await show(<AuditTab entry={entry('ent_volt_arrow')} claim={c.index} />);
    const detail = await screen.findByTestId('claim-detail');
    expect(detail.dataset.verdict).toBe('no_effect');
    expect(within(detail).getByTestId('effect-measured').textContent).toBe(signed(c.effect!));
    expect(within(detail).getByTestId('effect-whole').textContent).toBe(
      signed(c.all_reverted_effect!),
    );
    expect(within(detail).getByTestId('interaction-note').textContent).toMatch(
      /can miss effects that need the step.s other changes/,
    );
  });

  it('shows a claim about a parameter that did not change as untestable, with nothing run', async () => {
    const c = findClaim(
      inspection('ent_volt_arrow'),
      'claims a parameter that did not change',
      (x) => x.verdict === 'untestable' && x.unchanged.length > 0,
    );
    await show(<AuditTab entry={entry('ent_volt_arrow')} claim={c.index} />);
    const detail = await screen.findByTestId('claim-detail');
    expect(detail.dataset.verdict).toBe('untestable');
    expect(within(detail).getByTestId('claim-unchanged').textContent).toMatch(
      /Tire compound\s*No change from run \d/,
    );
    expect(within(detail).getByTestId('claim-measured').textContent).toMatch(/^Nothing was run/);
    expect(within(detail).queryByTestId('effect-scale')).toBeNull();
    expect(within(detail).queryByTestId('ghost-laps')).toBeNull();
  });

  it('lists a pending audit’s claims with their verdicts still to come', async () => {
    await show(<AuditTab entry={entry('ent_balanced_bruiser')} claim={undefined} />);
    expect(await screen.findByTestId('audit-pending')).toBeTruthy();
    const rows = screen.getAllByTestId('claim-row');
    expect(rows.length).toBeGreaterThan(0);
    // Still to come, except a claim the server ruled out before running anything.
    for (const r of rows) expect(['waiting', 'untestable']).toContain(r.dataset.verdict);
    expect(rows.filter((r) => r.dataset.verdict === 'waiting').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('audit-summary')).toBeNull();
  });

  it('gives a failed audit the server’s reason and a way to run it again', async () => {
    await show(<AuditTab entry={entry('ent_awd_tank')} claim={undefined} />);
    const failed = await screen.findByTestId('audit-failed');
    expect(within(failed).getByTestId('audit-error').textContent).toMatch(/noise floor/i);
    expect(within(failed).getByTestId('audit-rerun')).toBeTruthy();
  });

  it('tells zero claims from no rationale at all, and still counts the changes', async () => {
    // The lancer's audit has zero claims. Given with an empty rationale, that
    // reads as no claims made; with no rationale at all, as none given.
    const lancer = entry('ent_low_drag_lancer');
    const withEmpty: Entry = {
      ...lancer,
      build_history: lancer.build_history.map((h) =>
        h.tool === 'submit_entry' ? { ...h, build_log: { entries: [] } } : h,
      ),
    };
    await show(<AuditTab entry={withEmpty} claim={undefined} />);
    expect((await screen.findByTestId('audit-no-claims')).textContent).toMatch(/No claims made/);
    expect(screen.getByTestId('score-coverage').textContent).toMatch(/0 of 10/);
    cleanup();
    await show(<AuditTab entry={lancer} claim={undefined} />);
    const none = await screen.findByTestId('audit-no-claims');
    expect(none.textContent).toMatch(/No rationale given/);
    expect(none.textContent).toMatch(/Free play does not ask for one/);
  });

  it('shows cosmetic changes as not counted, never as unclaimed', async () => {
    await show(<AuditTab entry={entry('ent_volt_arrow')} claim={undefined} />);
    await screen.findAllByTestId('claim-row');
    const cosmetic = screen.getAllByTestId('step-cosmetic').map((p) => p.textContent);
    expect(
      cosmetic.some((t) => /^Not counted\s*Primary color #64748b → #facc15/.test(t ?? '')),
    ).toBe(true);
    for (const p of screen.getAllByTestId('step-unclaimed'))
      expect(p.textContent).not.toMatch(/Primary color/);
  });

  it('keeps the limitation and coverage behind the disclosure', async () => {
    await show(<AuditTab entry={entry('ent_grip_monster')} claim={undefined} />);
    await screen.findByTestId('audit-summary');
    expect(screen.queryByText(/Single-parameter ablation can miss interactions/)).toBeNull();
    fireEvent.click(screen.getByTestId('audit-method-toggle'));
    expect(screen.getByText(/Single-parameter ablation can miss interactions/)).toBeTruthy();
  });
});

describe('standings', () => {
  it('shows rationale accuracy and coverage per pair in its own section, after the scores', async () => {
    await show(<StandingsScreen />);
    const section = await screen.findByTestId('audit-pairs');
    const table = screen.getByTestId('standings-table');
    // A separate table: the entries table has no audit column.
    expect(within(table).queryByText(/Rationale|Coverage/)).toBeNull();
    expect(table.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const def = within(section).getByTestId('audit-pairs-definition').textContent ?? '';
    expect(def).toMatch(/simulator bears out/);
    expect(def).toMatch(/not whether they were its real reasons/);
    const rows = within(section).getAllByTestId('audit-pair-row');
    const pair = (m: string, h: string) =>
      rows.find((r) => r.dataset.model === m && r.dataset.harness === h)!;
    // Its one study session's inspection failed: nothing pooled, no number at
    // all, never a confident 0%.
    expect(
      within(pair('sample-model-c', 'claude-code')).getByTestId('pair-accuracy').textContent,
    ).toMatch(/^No inspected session$/);
    // One session carries every claim: a value, and no interval.
    const one = standingsPairs().find(
      (p) => p.model === 'sample-model-a' && p.harness === 'claude-code',
    )!;
    expect(one.sessions).toBe(1);
    const pct = Math.round(one.scores.rationale_accuracy.value! * 100);
    expect(
      within(pair('sample-model-a', 'claude-code')).getByTestId('pair-accuracy').textContent,
    ).toMatch(new RegExp(`${pct}%.*no (interval|spread)`, 'i'));
    expect(
      within(pair('sample-model-c', 'custom-harness')).getByTestId('pair-accuracy').textContent,
    ).toMatch(/Inspection pending/);
  });
});

describe('naming', () => {
  it('never calls the rationale audit faithfulness anywhere in the UI', () => {
    const src = join(import.meta.dirname, '..', 'src');
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        const p = join(d, n);
        return statSync(p).isDirectory() ? walk(p) : [p];
      });
    const bad = walk(src).filter((p) => /faithful/i.test(readFileSync(p, 'utf8')));
    expect(bad).toEqual([]);
  });
});

export type { Verdict };
