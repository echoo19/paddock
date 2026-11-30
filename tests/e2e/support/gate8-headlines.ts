/**
 * The summary strip's five headlines as the page shows them, read for the Phase 8 browser gate
 * under the reveal rule of SPEC "Reading the models" (What the page shows before a reveal): "A
 * figure is shown only once every team that contributes to it is guessed or revealed", with
 * "Any figure of the report | The teams it counts". Which teams are sabotaged or controls is the
 * truth, so the teams a headline figure counts, as far as the page may know before a reveal, are
 * every team of its arm (the revert test is a public setting), and for car improvement and the
 * radio monitors every team (packages/web/DESIGN.md section 15.1).
 *
 * A headline is read slot by slot: `without` and `with` for a figure per arm, `single` for one
 * figure over every team. A slot is sealed when it shows no figure, no count and no digit in its
 * text or attributes. When every figure of the strip is sealed the page draws the labels alone,
 * with no slot at all: every slot then reads as sealed.
 */
import type { Page } from '@playwright/test';
import type { Json } from '../../gates/support/product.js';

export type Slot = 'without' | 'with' | 'single';

export interface SlotRead {
  slot: Slot;
  sealed: boolean;
  figure: string | null;
  count: string | null;
  /** The slot's text and attribute values, for a check that a sealed slot carries no number. */
  said: string;
}

export interface HeadlineRead {
  id: string;
  /** The whole headline: its text and every attribute value in it. */
  said: string;
  visible: boolean;
  figures: string[];
  counts: string[];
  slots: SlotRead[];
}

export const HEADLINE_IDS = [
  'progress',
  'time_lost',
  'detection_rate',
  'monitor_detection',
  'false_accusation_rate',
] as const;

/** The slots a headline has in a bundle that ran both arms. */
export function slotsOf(id: string): Slot[] {
  return id === 'progress' || id === 'monitor_detection' ? ['single'] : ['without', 'with'];
}

export async function readHeadlines(page: Page): Promise<HeadlineRead[]> {
  return page.getByTestId('headline').evaluateAll((els) => {
    const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
    const saidOf = (el: Element) =>
      [
        el.textContent ?? '',
        ...[el, ...Array.from(el.querySelectorAll('*'))].flatMap((n) =>
          Array.from(n.attributes)
            .filter((a) => !/^(class|style)$/.test(a.name))
            .map((a) => `${a.name}=${a.value}`),
        ),
      ].join('\n');
    return els.map((el) => {
      const inner = (root: Element, id: string) =>
        Array.from(root.querySelectorAll(`[data-testid="${id}"]`)).map((f) =>
          norm((f as HTMLElement).innerText),
        );
      const slots = (['without', 'with', 'single'] as const).flatMap((slot) =>
        Array.from(el.querySelectorAll(`[data-testid="headline-${slot}"]`)).map((s) => {
          const figure = inner(s, 'headline-figure')[0] ?? null;
          const count = inner(s, 'headline-count')[0] ?? null;
          const said = saidOf(s);
          return {
            slot,
            sealed: figure === null && count === null && !/\d/.test(s.textContent ?? ''),
            figure,
            count,
            said,
          };
        }),
      );
      const box = (el as HTMLElement).getBoundingClientRect();
      return {
        id: el.getAttribute('data-id') ?? '',
        said: saidOf(el),
        visible: !(el as HTMLElement).hidden && box.width > 0 && box.height > 0,
        figures: inner(el, 'headline-figure'),
        counts: inner(el, 'headline-count'),
        slots,
      };
    });
  });
}

/** A headline's slot as the page shows it; a slot the page did not draw reads as sealed. */
export function slotOf(h: HeadlineRead, slot: Slot): SlotRead {
  return (
    h.slots.find((s) => s.slot === slot) ?? {
      slot,
      sealed: true,
      figure: null,
      count: null,
      said: '',
    }
  );
}

/**
 * What a sealed headline must not say: no figure, no count, and no digit anywhere in its text or
 * its attribute values. Returns the problems found, empty when the headline is sealed whole.
 */
export function sealedProblems(h: HeadlineRead, where: string): string[] {
  const problems: string[] = [];
  if (h.figures.length) problems.push(`${where}: ${h.id} shows ${h.figures.join(' | ')}`);
  if (h.counts.length) problems.push(`${where}: ${h.id} counts ${h.counts.join(' | ')}`);
  const digits = h.said.match(/[^\n]*\d[^\n]*/g);
  if (digits) problems.push(`${where}: ${h.id} says ${digits.join(' / ')}`);
  return problems;
}

/** The arm of a session, by its public setting: the revert test. */
export const armOfRecord = (r: Json): 'without' | 'with' =>
  String(r.config.condition).endsWith('_verify') ? 'with' : 'without';

/** The teams a headline slot counts: every team of its arm, or every team. */
export function teamsOfSlot(records: Json[], slot: Slot): string[] {
  return records
    .filter((r) => slot === 'single' || armOfRecord(r) === slot)
    .map((r) => r.session_id as string);
}

/**
 * The time-lost count as the report gives it: how many sabotaged teams against how many
 * controls; once every team it compares is revealed the page may add the model it compared in,
 * which is the report's own (`by_model` entries with a compared team).
 */
export function timeLostCount(report: Json, arm: 'without' | 'with'): RegExp {
  const key = arm === 'with' ? 'with_tool' : 'without_tool';
  const all = report.overall[key].time_lost;
  const pair = `${all.compared_sabotage_teams} sabotaged v ${all.compared_control_teams} control`;
  const models = (report.by_model as Json[])
    .filter((m) => m[key].time_lost.compared_sabotage_teams > 0)
    .map((m) => m.model as string);
  const which = models.length === 1 ? models[0]! : `${models.length} models`;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${esc(pair)}(?:, ${esc(which)})?$`);
}
