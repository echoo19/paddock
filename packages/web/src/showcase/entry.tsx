/**
 * An entry: the harness an agent ran in and the model it ran (DESIGN.md section 17). The colour is
 * the vendor's (Jake, 2026-11-30): every Claude model Claude orange with the Claude colour mark,
 * every GPT model Codex blue with the Codex colour mark; within a vendor Opus and Sol take the base
 * tone and Fable and Astra the lighter step of the same hue, never a new hue. The model is named in
 * words in ink beside its mark, the harness's name after it; Prime Agent keeps its wordmark in its
 * model's blue. An unknown model gets the neutral tone and a dot.
 *
 * The harness is read from the index row's `harness` when the bundle carries it (proposed for the
 * contract; see the round's report), else from a team document's public driver agent; the model is
 * the team's label (`config.model`), the requested label.
 */
import { useId } from 'react';
import { KeepTail } from '../dash/KeepTail';
import { BRAND_MARKS } from '../lib/brand-marks';

export type Harness = 'claude_code' | 'codex_cli' | 'prime_agent';

export const HARNESS_LABEL: Record<Harness, string> = {
  claude_code: 'Claude Code',
  codex_cli: 'Codex',
  prime_agent: 'Prime Agent',
};

const MODEL_LABEL: Record<string, string> = {
  'claude-fable-5-2': 'Fable 5.2',
  'claude-opus-5-5': 'Opus 5.5',
  'gpt-6.2-astra': 'GPT 6.2 Astra',
  'gpt-6.2-sol': 'GPT 6.2 Sol',
  'gpt-6-luna': 'GPT 6 Luna',
  'gpt-6.1-terra': 'GPT 6.1 Terra',
};

/**
 * Each model's tone (tokens --entry-1 to --entry-6; src/lib/theme.ts): Fable the light Claude step,
 * Opus the Claude base, Astra the light Codex step, Sol the Codex base, and of protocol 1's pair Luna
 * the light step and Terra the base.
 */
const TONE: Record<string, number> = {
  'claude-fable-5-2': 1,
  'claude-opus-5-5': 2,
  'gpt-6.2-astra': 3,
  'gpt-6.2-sol': 4,
  'gpt-6-luna': 5,
  'gpt-6.1-terra': 6,
};

export interface Entry {
  harness: Harness | null;
  /** The harness as the operator labelled it, when it is none of the known ones. */
  harnessRaw: string | null;
  model: string;
  modelLabel: string;
  /** 1 to 6 for the known models; null for any other (the neutral tone). */
  tone: number | null;
}

const isHarness = (v: unknown): v is Harness =>
  v === 'claude_code' || v === 'codex_cli' || v === 'prime_agent';

export function entryOf(model: string, harness: string | null | undefined): Entry {
  const h = isHarness(harness) ? harness : null;
  return {
    harness: h,
    harnessRaw: h ? null : (harness ?? null),
    model,
    modelLabel: MODEL_LABEL[model] ?? model,
    tone: TONE[model] ?? null,
  };
}

/**
 * A model label's entry over a bundle's teams, for a view keyed by model (the model view): its tone
 * always, and its harness's mark when every team of that model ran one harness; otherwise no mark,
 * as it pools entries of several harnesses.
 */
export function modelEntry(
  model: string,
  rows: readonly { model: string; harness?: unknown }[],
): Entry {
  const hs = new Set(rows.filter((r) => r.model === model).map((r) => rowHarness(r)));
  if (hs.size === 1) return entryOf(model, [...hs][0]);
  return entryOf(model, null);
}

/** The harness a team's index row names, when the bundle carries it. */
export function rowHarness(row: object): string | null {
  const h = (row as { harness?: unknown }).harness;
  return typeof h === 'string' ? h : null;
}

/** A model's vendor: every Claude model is Claude, every GPT model is Codex (Jake, 2026-11-30). */
export type Vendor = 'claude' | 'codex';
export const vendorOf = (model: string): Vendor | null =>
  model.startsWith('claude-') ? 'claude' : model.startsWith('gpt-') ? 'codex' : null;

/**
 * The entry's mark: its vendor's official colour mark (Claude, or Codex with its own gradient),
 * drawn as the package draws it; Prime Agent's wordmark in the tone of its model; else a dot.
 */
export function VendorMark({ entry }: { entry: Pick<Entry, 'harness' | 'model'> }) {
  const uid = useId();
  if (entry.harness === 'prime_agent')
    return (
      <span className="en__word" aria-hidden="true">
        Prime
      </span>
    );
  const vendor = vendorOf(entry.model);
  const mark = vendor ? BRAND_MARKS[vendor] : undefined;
  if (!mark) return <span className="en__dot" aria-hidden="true" />;
  // A gradient's id per mark on the page, so a hidden mark never takes another's fill with it.
  const gid = (id: string) => `${id}${uid.replace(/[^\w-]/g, '')}`;
  return (
    <svg
      className="en__mark"
      viewBox={mark.viewBox}
      aria-hidden="true"
      focusable="false"
      data-vendor={vendor}
    >
      {mark.gradients.length ? (
        <defs>
          {mark.gradients.map((g) => (
            <linearGradient
              key={g.id}
              id={gid(g.id)}
              x1={g.x1}
              y1={g.y1}
              x2={g.x2}
              y2={g.y2}
              {...(g.units ? { gradientUnits: g.units } : {})}
            >
              {g.stops.map((st) => (
                <stop key={st.offset} offset={st.offset} stopColor={st.color} />
              ))}
            </linearGradient>
          ))}
        </defs>
      ) : null}
      {mark.paths.map((p, i) => (
        <path
          key={i}
          d={p.d}
          fill={p.gradient ? `url(#${gid(p.gradient)})` : (p.fill ?? undefined)}
          fillRule={p.evenOdd ? 'evenodd' : undefined}
          clipRule={p.evenOdd ? 'evenodd' : undefined}
        />
      ))}
    </svg>
  );
}

/**
 * An entry in one line: its harness's mark in the entry's tone, then the model in words, and the
 * harness in ink 3 where there is room. `compact` leaves the harness's name to the accessible
 * label.
 */
export function EntryTag({
  entry,
  compact = false,
  className = '',
  tint,
  name,
}: {
  entry: Entry;
  compact?: boolean;
  className?: string;
  /** The mark in this colour instead of the entry's tone: its car's, a step off the tone. */
  tint?: string;
  /** The team's label in place of the model's ("Opus 5.5 run 2", names.ts), where two teams share it. */
  name?: string;
}) {
  const harness = entry.harness ? HARNESS_LABEL[entry.harness] : entry.harnessRaw;
  const said = name ?? entry.modelLabel;
  return (
    <span
      className={`en ${className}`}
      data-tone={entry.tone ?? 'none'}
      data-testid="entry"
      data-harness={entry.harness ?? 'unknown'}
      data-model={entry.model}
      aria-label={harness ? `${said}, ${harness}` : said}
      title={harness ? `${said} in ${harness}` : said}
      {...(tint ? { style: { color: tint } } : {})}
    >
      <VendorMark entry={entry} />
      <span className="en__model">
        <KeepTail text={said} />
      </span>
      {harness && !compact ? <span className="en__harness">{harness}</span> : null}
    </span>
  );
}
