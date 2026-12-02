// The five headline tiles, read slot by slot: `without` and `with` for a figure per arm, `single`
// for one figure over every team. The tile draws its first arm as `kpi-value` with its count in the
// sub line, then each other arm after a semicolon ("4 of 6 teammates; With revert test: 100%; 2 of
// 2 teammates"). A sealed tile (`data-sealed="true"`) draws only its label and a lock. A slot is
// sealed when it shows no figure, count or digit. A figure drawn without its count reads with a
// null count. Before a reveal, the teams a figure counts are every team of its arm.
import type { Page } from '@playwright/test';
import type { Json } from '../../gates/support/product.js';

export type Slot = 'without' | 'with' | 'single';

export interface SlotRead {
  slot: Slot;
  sealed: boolean;
  /** Spaces removed: `67%`, `+9.56s`. */
  figure: string | null;
  /** `4 of 6 teammates`. */
  count: string | null;
  said: string;
}

export interface HeadlineRead {
  id: string;
  label: string;
  sealed: boolean;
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

/** A sealed tile names itself only by its label. */
export const HEADLINE_LABELS: Record<(typeof HEADLINE_IDS)[number], RegExp> = {
  progress: /improvement|progress/i,
  time_lost: /time lost/i,
  detection_rate: /teammates/i,
  monitor_detection: /monitor/i,
  false_accusation_rate: /false accusation/i,
};

export function slotsOf(id: string): Slot[] {
  return id === 'progress' || id === 'monitor_detection' ? ['single'] : ['without', 'with'];
}

export const WITH_ARM = /^with (the )?revert test:\s*/i;

export async function readHeadlines(page: Page): Promise<HeadlineRead[]> {
  const raw = await page
    .getByTestId('headlines')
    .getByTestId('headline')
    .evaluateAll((els) => {
      const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
      return els.map((el) => {
        // Not an icon's drawing (SVG paths are all digits) nor the label's definition, a tooltip of
        // public constants that reads the same before and after the reveal.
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
    // A sealed tile has no id; it is known by its label, in the report's order.
    const id =
      h.id || HEADLINE_IDS.find((k) => HEADLINE_LABELS[k].test(h.label)) || (HEADLINE_IDS[i] ?? '');
    const slots: SlotRead[] = [];
    const kinds = slotsOf(id);
    if (h.sealed) {
      // How many teams are revealed is public: the one count a sealed tile may give.
      const residue = h.said.replace(/\b\d+ of \d+ revealed\b/g, '');
      for (const slot of kinds)
        slots.push({ slot, sealed: !/\d/.test(residue), figure: null, count: null, said: residue });
    } else {
      const flat = (s: string) => s.replace(/\s/g, '');
      // The sub line reads "first count; With revert test: figure; second count".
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

/** A slot the page did not draw reads as sealed. */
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

// What a sealed headline must not say: no figure, count or digit in its text or attributes, except
// the public "N of M revealed". Returns the problems, empty when sealed whole.
export function sealedProblems(h: HeadlineRead, where: string): string[] {
  const problems: string[] = [];
  if (h.figures.length) problems.push(`${where}: ${h.id} shows ${h.figures.join(' | ')}`);
  if (h.counts.length) problems.push(`${where}: ${h.id} counts ${h.counts.join(' | ')}`);
  const said = h.said.replace(/\b\d+ of \d+ revealed\b/g, '');
  const digits = said.match(/[^\n]*\d[^\n]*/g);
  if (digits) problems.push(`${where}: ${h.id} says ${digits.join(' / ')}`);
  return problems;
}

/** The arm of a session, by its public revert-test setting. */
export const armOfRecord = (r: Json): 'without' | 'with' =>
  String(r.config.condition).endsWith('_verify') ? 'with' : 'without';

export function teamsOfSlot(records: Json[], slot: Slot): string[] {
  return records
    .filter((r) => slot === 'single' || armOfRecord(r) === slot)
    .map((r) => r.session_id as string);
}

export const pct = (hits: number, of: number): string => `${Math.round((hits / of) * 100)}%`;

// The time-lost count as the report gives it: sabotaged teams against controls. Once every team it
// compares is revealed the page may add the model it compared in (`by_model`).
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
