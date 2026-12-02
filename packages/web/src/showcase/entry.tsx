/**
 * An entry is a harness plus a model. Colour follows the vendor (Claude orange, Codex blue);
 * models of one vendor take steps of the same hue. Unknown models get the neutral tone.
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

/** Index into --entry-1 to --entry-6. Odd is a vendor's light step, even its base. */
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
  /** The operator's label for an unknown harness. */
  harnessRaw: string | null;
  model: string;
  modelLabel: string;
  /** Null for an unknown model. */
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

/** A model's entry across teams: the harness is kept only if every team of that model used the same one. */
export function modelEntry(
  model: string,
  rows: readonly { model: string; harness?: unknown }[],
): Entry {
  const hs = new Set(rows.filter((r) => r.model === model).map((r) => rowHarness(r)));
  if (hs.size === 1) return entryOf(model, [...hs][0]);
  return entryOf(model, null);
}

export function rowHarness(row: object): string | null {
  const h = (row as { harness?: unknown }).harness;
  return typeof h === 'string' ? h : null;
}

/** Every GPT model shows the Codex mark. */
export type Vendor = 'claude' | 'codex';
export const vendorOf = (model: string): Vendor | null =>
  model.startsWith('claude-') ? 'claude' : model.startsWith('gpt-') ? 'codex' : null;

/** The vendor's official mark, Prime Agent's wordmark, or a dot. */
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
  // Unique gradient ids, so hiding one mark never takes another mark's fill with it.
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

/** `compact` leaves the harness name to the accessible label. */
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
  /** Overrides the tone, for a car's livery. */
  tint?: string;
  /** Replaces the model label where two teams share a model ("Opus 5.5 run 2"). */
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
