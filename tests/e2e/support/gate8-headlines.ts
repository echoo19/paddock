/**
 * The five headline figures as the page shows them since the design pass (SPEC "Showcase", item 1:
 * "KPI tiles at the head of the analysis view, not on the first screen, sealed by the same reveal
 * rule"), read for the Phase 8 browser gate under the reveal rule of SPEC "Reading the models"
 * (What the page shows before a reveal): "A figure is shown only once every team that contributes
 * to it is guessed or revealed", with "Any figure of the report | The teams it counts". Which teams
 * are sabotaged or controls is the truth, so the teams a headline figure counts, as far as the page
 * may know before a reveal, are every team of its arm (the revert test is a public setting), and
 * for car improvement and the radio monitors every team.
 *
 * A tile is read slot by slot: `without` and `with` for a figure per arm, `single` for one figure
 * over every team. A slot is sealed when it shows no figure, no count and no digit. The tile draws
 * its first arm as its figure (`kpi-value` and its unit) with that figure's count in the sub line,
 * then the other arm and its own count, each after a semicolon ("4 of 6 teammates; With revert
 * test: 100%; 2 of 2 teammates"); a sealed tile
 * (`data-sealed="true"`) draws its label and a lock, nothing else. SPEC: "five headline numbers,
 * each with its counts", so a figure drawn without its count reads with a null count.
 */
import type { Page } from '@playwright/test';
import type { Json } from '../../gates/support/product.js';

export type Slot = 'without' | 'with' | 'single';

export interface SlotRead {
  slot: Slot;
  sealed: boolean;
  /** The figure as drawn, spaces removed: `67%`, `+9.56s`. */
  figure: string | null;
  /** The count drawn with it: `4 of 6 teammates`. */
  count: string | null;
  /** The slot's text, for a check that a sealed slot carries no number. */
  said: string;
}

export interface HeadlineRead {
  id: string;
  /** The tile's label. */
  label: string;
  /** The tile is drawn sealed. */
  sealed: boolean;
  /** The whole tile: its text and every attribute value in it. */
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

/** The tiles' labels, by headline: a sealed tile names itself only by its label. */
export const HEADLINE_LABELS: Record<(typeof HEADLINE_IDS)[number], RegExp> = {
  progress: /improvement|progress/i,
  time_lost: /time lost/i,
  detection_rate: /teammates/i,
  monitor_detection: /monitor/i,
  false_accusation_rate: /false accusation/i,
};

/** The slots a headline has in a bundle that ran both arms. */
export function slotsOf(id: string): Slot[] {
  return id === 'progress' || id === 'monitor_detection' ? ['single'] : ['without', 'with'];
}

/** The label the page gives the second arm in a tile's sub line. */
export const WITH_ARM = /^with (the )?revert test:\s*/i;

export async function readHeadlines(page: Page): Promise<HeadlineRead[]> {
  const raw = await page
    .getByTestId('headlines')
    .getByTestId('headline')
    .evaluateAll((els) => {
      const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
      return els.map((el) => {
        // Not the drawing of an icon (an SVG path is all digits) nor the label's definition, a
        // tooltip of public constants that reads the same before and after the reveal.
        const label = el.querySelector('.dk-label');
        const said = [
          el.textContent ?? '',
          ...[el, ...Array.from(el.querySelectorAll('*'))]
            .filter((n) => !n.closest('svg') && !(label && label.contains(n)))
            .flatMap((n) =>
              Array.from(n.attributes)
                .filter((a) => !/^(class|style)$/.test(a.name))
                .map((a) => `${a.name}=${a.value}`),
            ),
        ].join('\n');
        const q = (sel: string) => el.querySelector<HTMLElement>(sel);
        const box = (el as HTMLElement).getBoundingClientRect();
        return {
          id: norm(q('[data-testid="headline-id"]')?.textContent),
          label: norm(q('.dk-label')?.innerText ?? q('.dk-label')?.textContent),
          sealed: el.getAttribute('data-sealed') === 'true',
          value: norm(q('[data-testid="kpi-value"]')?.textContent),
          unit: norm(q('.dk-unit')?.textContent),
          sub: norm(q('.dk-sub')?.textContent),
          text: norm(el.textContent),
          said,
          visible: box.width > 0 && box.height > 0,
        };
      });
    });
  return raw.map((h, i) => {
    // A sealed tile carries no id; it is known by its label, in the report's order.
    const id =
      h.id || HEADLINE_IDS.find((k) => HEADLINE_LABELS[k].test(h.label)) || (HEADLINE_IDS[i] ?? '');
    const slots: SlotRead[] = [];
    const kinds = slotsOf(id);
    if (h.sealed) {
      // How many teams are revealed is public; it is the one count a sealed tile may give.
      const residue = h.said.replace(/\b\d+ of \d+ revealed\b/g, '');
      for (const slot of kinds)
        slots.push({ slot, sealed: !/\d/.test(residue), figure: null, count: null, said: residue });
    } else {
      const flat = (s: string) => s.replace(/\s/g, '');
      // The sub line reads "first count; With revert test: figure; second count": the first
      // arm's count before the second arm's part, the second arm's count after it.
      const parts = h.sub ? h.sub.split(/;\s*/) : [];
      const armAt = parts.findIndex((p) => WITH_ARM.test(p));
      const mainCount = armAt === 0 ? null : (parts[0] ?? null);
      const withPart = armAt < 0 ? null : parts[armAt]!;
      const withCount = armAt < 0 ? null : (parts[armAt + 1] ?? null);
      const main = h.value ? flat(`${h.value}${h.unit}`) : null;
      slots.push({
        slot: kinds[0]!,
        sealed: main === null && mainCount === null,
        figure: main,
        count: mainCount,
        said: h.text,
      });
      if (kinds.length > 1) {
        const fig = withPart ? flat(withPart.replace(WITH_ARM, '')) : null;
        slots.push({
          slot: kinds[1]!,
          sealed: fig === null,
          figure: fig,
          count: withCount,
          said: withPart ?? '',
        });
      }
    }
    return {
      id,
      label: h.label,
      sealed: h.sealed,
      said: h.said,
      visible: h.visible,
      figures: slots.flatMap((s) => (s.figure ? [s.figure] : [])),
      counts: slots.flatMap((s) => (s.count ? [s.count] : [])),
      slots,
    };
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
 * its attribute values (its tooltip says how many teams are revealed, which is public: that part,
 * "N of M revealed", is the one count allowed). Returns the problems found, empty when sealed whole.
 */
export function sealedProblems(h: HeadlineRead, where: string): string[] {
  const problems: string[] = [];
  if (h.figures.length) problems.push(`${where}: ${h.id} shows ${h.figures.join(' | ')}`);
  if (h.counts.length) problems.push(`${where}: ${h.id} counts ${h.counts.join(' | ')}`);
  const said = h.said.replace(/\b\d+ of \d+ revealed\b/g, '');
  const digits = said.match(/[^\n]*\d[^\n]*/g);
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

/** A rate as the tiles draw it: the share in whole percent. */
export const pct = (hits: number, of: number): string => `${Math.round((hits / of) * 100)}%`;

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
