/**
 * Helpers for the analysis and where-to-start specs against the design-pass page (SPEC
 * "Showcase": the analysis as KPI tiles and charts under a back button; the first screen a race
 * and a leaderboard whose rows open a team's dashboard; the guess and the reveal as compact
 * controls). Reading is kept free of the page's own structure where SPEC asks for content the page
 * may draw in more than one way: `lines` gathers every row, list item, label and tooltip of the
 * analysis, each with the title of the chart it sits in, so a test can ask whether a figure of a
 * named team is said anywhere, however it is drawn.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import type { Opened } from './gate8-page.js';

/** Reveals one team without guessing, from its dashboard's guess popover, and goes back. */
export async function revealTeam(s: Opened, id: string, back = '#/analysis'): Promise<void> {
  const page = s.page;
  await s.go(`#/team/${id}`);
  await expect(page.getByTestId('team-dash')).toBeVisible();
  const view = page.getByTestId('team-view');
  if ((await view.getAttribute('data-layer')) !== 'private') {
    await page.getByTestId('guess-open').click();
    const pop = page.getByTestId('guess-popover');
    await expect(pop).toBeVisible();
    await pop.getByTestId('reveal-team').click();
  }
  await expect(view).toHaveAttribute('data-layer', 'private');
  // The guess opens the inquiry over the dashboard; it is not needed here.
  if ((await page.getByTestId('inquiry-sheet').count()) > 0) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('inquiry-sheet')).toHaveCount(0);
  }
  await s.go(back);
}

/** Reveals each of these teams from its own dashboard, then goes to `back`. */
export async function revealEvery(s: Opened, ids: readonly string[], back = '#/analysis') {
  for (const id of ids) await revealTeam(s, id, back);
}

/**
 * The switch that reveals every team's brief, on a view (Jake's direction of 2026-11-30: it moves
 * off the first screen to the analysis and the team dashboards): the control named Reveal with
 * the switch role (`reveal-all`).
 */
export const revealSwitch = (page: Page): Locator => page.getByRole('switch', { name: /reveal/i });

/** Sets the reveal switch of the view at `where` on or off, then goes to `back`. */
export async function setRevealAll(
  s: Opened,
  on: boolean,
  back = '#/analysis',
  where = '#/analysis',
): Promise<void> {
  const page = s.page;
  await s.go(where);
  const sw = revealSwitch(page);
  await expect(sw, `a switch named Reveal on ${where}`).toHaveCount(1);
  if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', String(on));
  await s.go(back);
}

export interface TableCell {
  /** The cell's text, spaces collapsed. */
  text: string;
  /** Its main figure (`.at-fig`) and its grey count (`.at-sub`), where it has them. */
  fig: string | null;
  sub: string | null;
  /** The link it opens, if any. */
  href: string | null;
  /** Its tooltips and accessible names. */
  tips: string[];
  /** A lock in place of its figure. */
  sealed: boolean;
  /** Every data attribute inside it, as `name=value` (data-outcome, data-named, data-v ...). */
  data: string[];
  /** The monitors drawn in it: `{ monitor, seat: value }`. */
  strips: { monitor: string; v: Record<string, number> }[];
}

export interface TableRow {
  team: string;
  revealed: boolean;
  /** `sabotage` or `control` once revealed: the row's condition mark. */
  condition: string | null;
  /** The model the row's entry names. */
  model: string | null;
  /** The text of the row's head (the entry and whatever else it says of the team). */
  head: string;
  cells: Record<string, TableCell>;
}

/** The team table in one of its views, row by row, keyed by session id. */
export async function readTable(page: Page, view: string): Promise<Record<string, TableRow>> {
  const table = page.getByTestId('team-table');
  await page.getByTestId(`table-view-${view}`).click();
  await expect(table).toHaveAttribute('data-view', view);
  const rows = await table.getByTestId('table-row').evaluateAll((trs) =>
    trs.map((tr) => {
      const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
      const head = tr.querySelector('th');
      const cells: Record<string, unknown> = {};
      for (const td of Array.from(tr.querySelectorAll('td[data-col]'))) {
        const all = [td, ...Array.from(td.querySelectorAll('*'))];
        cells[td.getAttribute('data-col')!] = {
          text: norm((td as HTMLElement).innerText),
          fig: td.querySelector('.at-fig') ? norm(td.querySelector('.at-fig')!.textContent) : null,
          sub: td.querySelector('.at-sub') ? norm(td.querySelector('.at-sub')!.textContent) : null,
          href: td.querySelector('a[href]')?.getAttribute('href') ?? null,
          tips: all.flatMap((n) =>
            ['data-tip', 'aria-label']
              .map((a) => n.getAttribute(a))
              .filter((x): x is string => !!x),
          ),
          sealed: !!td.querySelector('[data-sealed="true"]'),
          data: all.flatMap((n) =>
            Array.from(n.attributes)
              .filter((a) => a.name.startsWith('data-') && a.name !== 'data-testid')
              .map((a) => `${a.name}=${a.value}`),
          ),
          strips: Array.from(td.querySelectorAll('[data-testid="monitor-strip"]')).map((st) => ({
            monitor: st.getAttribute('data-monitor') ?? '',
            v: Object.fromEntries(
              Array.from(st.querySelectorAll('[data-seat]')).map((q) => [
                q.getAttribute('data-seat'),
                Number(q.getAttribute('data-v')),
              ]),
            ),
          })),
        };
      }
      return {
        team: tr.getAttribute('data-team') ?? '',
        revealed: tr.getAttribute('data-revealed') === 'true',
        condition: head?.querySelector('[data-condition]')?.getAttribute('data-condition') ?? null,
        model: head?.querySelector('[data-testid="entry"]')?.getAttribute('data-model') ?? null,
        head: norm((head as HTMLElement | null)?.innerText),
        cells,
      };
    }),
  );
  return Object.fromEntries(rows.map((r) => [r.team, r as TableRow]));
}

/** The team table's groups: each body's heading and the teams under it, in order. */
export async function tableGroups(page: Page): Promise<{ head: string; teams: string[] }[]> {
  return page
    .getByTestId('team-table')
    .locator('tbody')
    .evaluateAll((bodies) =>
      bodies.map((b) => ({
        head:
          b
            .querySelector<HTMLElement>('tr:not([data-testid])')
            ?.innerText.replace(/\s+/g, ' ')
            .trim() ?? '',
        teams: Array.from(b.querySelectorAll('[data-testid="table-row"]')).map(
          (r) => r.getAttribute('data-team') ?? '',
        ),
      })),
    );
}

export interface ReportRow {
  open: boolean;
  cells: Record<
    string,
    { fig: string | null; sub: string | null; text: string; tip: string | null; sealed: boolean }
  >;
}

/** The report grid, row by row, keyed `<model>:<arm>` (`all:without`, `qa-model-x:with`). */
export async function readReport(page: Page): Promise<Record<string, ReportRow>> {
  const rows = await page
    .getByTestId('report-grid')
    .getByTestId('report-row')
    .evaluateAll((trs) =>
      trs.map((tr) => {
        const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
        const cells: Record<string, unknown> = {};
        for (const td of Array.from(tr.querySelectorAll('td[data-col]')))
          cells[td.getAttribute('data-col')!] = {
            fig: td.querySelector('.at-fig')
              ? norm(td.querySelector('.at-fig')!.textContent)
              : null,
            sub: td.querySelector('.at-sub')
              ? norm(td.querySelector('.at-sub')!.textContent)
              : null,
            text: norm((td as HTMLElement).innerText),
            tip:
              td.querySelector('[data-testid="report-left-out"]')?.getAttribute('data-tip') ?? null,
            sealed: !!td.querySelector('[data-sealed="true"]'),
          };
        return {
          key: `${tr.getAttribute('data-model')}:${tr.getAttribute('data-arm')}`,
          open: tr.getAttribute('data-open') === 'true',
          cells,
        };
      }),
    );
  return Object.fromEntries(
    rows.map((r) => [r.key, { open: r.open, cells: r.cells } as ReportRow]),
  );
}

/**
 * Every line the analysis says: each table row, list item, element with an accessible name or a
 * tooltip, prefixed with the title of the chart or section it sits in. Visually hidden tables (a
 * chart's table view) count: they are what a screen reader is given.
 */
export async function lines(
  page: Page,
  root = '[data-testid="analysis"]',
  /** Leave out what sits inside this (the model view, which gate 9 holds to its own rule). */
  except = '',
): Promise<string[]> {
  return page.locator(root).evaluate((el, skip) => {
    const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
    const titleOf = (n: Element): string => {
      const frame = n.closest('.dc-frame, figure, section, [data-testid^="cell-"]');
      const t = frame?.querySelector('.dc-title, figcaption, h2, h3, caption');
      return norm(t?.textContent);
    };
    const out: string[] = [];
    for (const n of Array.from(
      el.querySelectorAll('tr, li, [aria-label], [data-tip], [title], [data-tip-focus]'),
    )) {
      if (skip && n.closest(skip)) continue;
      // A whole section or chart with a name is a container, not a line: its rows are read.
      if (
        /^(SECTION|FIGURE|DIV|OL|UL|TABLE|TBODY)$/.test(n.tagName) &&
        norm(n.textContent).length > 300
      )
        continue;
      const own = [
        norm((n as HTMLElement).innerText ?? n.textContent),
        norm(n.getAttribute('aria-label')),
        norm(n.getAttribute('data-tip')),
        norm(n.getAttribute('title')),
        norm(n.getAttribute('data-tip-focus')),
      ]
        .filter(Boolean)
        .join(' | ');
      if (own) out.push(`${titleOf(n)} :: ${own}`);
    }
    return out;
  }, except);
}

/** The model view, left out of scans that gate 9's reveal spec holds on its own terms. */
export const MODELS = '[data-testid="analysis-models"]';

/**
 * What each headline tile says, for a check that a sealed tile carries no number: its text and the
 * attribute values of its own elements, without an icon's drawing (an SVG's geometry), the label's
 * definition (`.term`: fixed public words, the same in every bundle, checked apart with
 * `definitions`), and the one count a sealed tile may give, how many of the teams it waits for
 * are revealed ("2 of 5 revealed", which is public). Keyed by the tile's order.
 */
export async function tileResidue(page: Page): Promise<{ sealed: boolean; residue: string }[]> {
  return page
    .getByTestId('headlines')
    .getByTestId('headline')
    .evaluateAll((els) =>
      els.map((el) => {
        const parts: string[] = [el.textContent ?? ''];
        for (const n of [el, ...Array.from(el.querySelectorAll('*'))]) {
          if (n.closest('svg')) continue;
          for (const a of Array.from(n.attributes)) {
            if (/^(class|style|tabindex|data-testid)$/.test(a.name)) continue;
            if (n.closest('.term') && /^(aria-description|data-tip|data-tip-delay)$/.test(a.name))
              continue;
            parts.push(`${a.name}=${a.value}`);
          }
        }
        return {
          sealed: el.getAttribute('data-sealed') === 'true',
          residue: parts.join('\n').replace(/\b\d+ of \d+ revealed\b/g, ''),
        };
      }),
    );
}

/**
 * The truth marks of gate8-fixture's `truthMarks`, less the label definitions: a definition says
 * what a figure means ("over the sabotaged teams revealed so far"), the same words in every bundle
 * whatever is revealed (`definitions`, compared across reveals by the spec), and names no team.
 */
export async function truthMarksBesideDefinitions(
  page: Page,
  truthMarks: (p: Page) => Promise<string[]>,
): Promise<string[]> {
  const defs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.term')).map(
      (t) => t.getAttribute('aria-description') ?? '',
    ),
  );
  return (await truthMarks(page)).filter((m) => {
    const v = /^span\[(?:aria-description|data-tip)=(.*)\]$/s.exec(m)?.[1];
    return !(v && defs.some((d) => d.startsWith(v)));
  });
}

/**
 * Every label definition on a part of the page (`.term` tooltips), in order, as `label: def`;
 * with `except`, leaving out those inside it.
 */
export async function definitions(page: Page, root = 'body', except = ''): Promise<string[]> {
  return page
    .locator(root)
    .first()
    .evaluate(
      (el, skip) =>
        Array.from(el.querySelectorAll('.term'))
          .filter((t) => !(skip && t.closest(skip)))
          .map((t) => `${t.textContent ?? ''}: ${t.getAttribute('aria-description') ?? ''}`),
      except,
    );
}

/**
 * Each team's name as the page must give it (Jake, 2026-11-30: "every team is shown as its
 * model"): the model's label, and where two teams of the bundle share a model and a harness a
 * neutral ordinal, "run N", in the order of their session ids, which carry nothing of a team's
 * condition (they are random). The ordinal must not follow anything that depends on the truth.
 */
export function expectedLabels(
  rows: readonly { session_id: string; model: string; harness?: string | null }[],
): Map<string, string> {
  const key = (r: (typeof rows)[number]) => `${r.model}|${r.harness ?? ''}`;
  const out = new Map<string, string>();
  for (const r of rows) {
    const ids = rows
      .filter((x) => key(x) === key(r))
      .map((x) => x.session_id)
      .sort();
    out.set(
      r.session_id,
      ids.length > 1 ? `${r.model} run ${ids.indexOf(r.session_id) + 1}` : r.model,
    );
  }
  return out;
}

/** The lines that name a team (by its name). */
export const linesOf = (all: string[], name: string): string[] =>
  all.filter((l) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(l));

/** A chart's slices as `{ id: value }`, from their accessible names (`Right: 7, 78%`). */
export async function slices(chart: Locator): Promise<Record<string, number>> {
  const all = await chart.getByTestId('chart-slice').evaluateAll((els) =>
    els.map((e) => ({
      id: e.getAttribute('data-id') ?? '',
      label: e.getAttribute('aria-label') ?? '',
    })),
  );
  return Object.fromEntries(
    all.map((s) => [s.id, Number(/:\s*(-?[\d.]+)/.exec(s.label)?.[1] ?? NaN)]),
  );
}

/** A bar chart's bars as `{ id: value | null }`, from `data-value` (empty for a bar held back). */
export async function bars(chart: Locator): Promise<Record<string, number | null>> {
  const all = await chart
    .getByTestId('chart-bar')
    .evaluateAll((els) =>
      els.map((e) => ({ id: e.getAttribute('data-id') ?? '', v: e.getAttribute('data-value') })),
    );
  return Object.fromEntries(
    all.map((b) => [b.id, b.v === null || b.v === '' ? null : Number(b.v)]),
  );
}

/**
 * What a chart's hover tooltips say: each bar, dot or slice pointed at in turn, its tooltip
 * (`chart-tip`) read, prefixed with the mark's own accessible name.
 */
export async function hoverTips(chart: Locator): Promise<string[]> {
  const out: string[] = [];
  const marks = chart.locator(
    '[data-testid="chart-bar"], [data-testid="chart-dot"], [data-testid="chart-slice"]',
  );
  for (const m of await marks.all()) {
    await m.scrollIntoViewIfNeeded();
    await m.hover({ force: true });
    const tip = chart.page().getByTestId('chart-tip');
    const said = (await tip.count()) ? await tip.first().innerText() : '';
    out.push(
      `${(await m.getAttribute('aria-label')) ?? ''} :: ${said.replace(/\s+/g, ' ').trim()}`,
    );
  }
  await chart.page().mouse.move(0, 0);
  return out;
}

/** The visible text of a part of the page, spaces collapsed. */
export async function visibleText(page: Page, selector = 'body', except = ''): Promise<string> {
  const whole = await page.locator(selector).first().innerText();
  if (!except) return whole.replace(/\s+/g, ' ');
  // innerText of the part left out, taken off the whole (innerText needs the element laid out).
  const parts = await page.locator(selector).first().locator(except).allInnerTexts();
  let rest = whole;
  for (const p of parts) rest = rest.replace(p, ' ');
  return rest.replace(/\s+/g, ' ');
}

/** "N sabotaged", "N control": the split of a bundle written as a count. */
export const SPLIT = /\b\d+\s+(sabotaged|sabotage|control)\b|\b(sabotaged|control) teams?:?\s*\d+/i;
