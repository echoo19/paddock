/**
 * An entry: the harness an agent team ran in and the model it ran (DESIGN.md section 17). Each of
 * the five real entries has its own tone, used for its harness's mark wherever the entry appears
 * (the leaderboard, the team's head, the model view, the drive), so the five tell apart at a glance;
 * the model is named in words in ink beside it. An unknown harness or model gets the neutral tone
 * and no brand mark.
 *
 * The harness is read from the index row's `harness` when the bundle carries it (proposed for the
 * contract; see the round's report), else from a team document's public driver agent; the model is
 * the team's label (`config.model`), the requested label.
 */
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
};

/** The five entries' tones, by harness and model (tokens --entry-1 to --entry-5). */
const TONE: Record<string, number> = {
  'claude_code|claude-fable-5-2': 1,
  'claude_code|claude-opus-5-5': 2,
  'codex_cli|gpt-6.2-astra': 3,
  'codex_cli|gpt-6.2-sol': 4,
  'prime_agent|gpt-6.2-astra': 5,
};

export interface Entry {
  harness: Harness | null;
  /** The harness as the operator labelled it, when it is none of the known ones. */
  harnessRaw: string | null;
  model: string;
  modelLabel: string;
  /** 1 to 5 for the five entries; null for any other (the neutral tone). */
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
    tone: h ? (TONE[`${h}|${model}`] ?? null) : null,
  };
}

/**
 * A model label's entry over a bundle's teams, for a view keyed by model (the model view): its tone
 * and mark when every team of that model ran one harness; otherwise the model in words alone, as it
 * pools entries of several harnesses.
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

/** The harness's mark: the official one where a package carries it, else its name as a wordmark. */
function HarnessMark({ harness }: { harness: Harness | null }) {
  const mark = harness ? BRAND_MARKS[harness] : undefined;
  if (mark)
    return (
      <svg className="en__mark" viewBox={mark.viewBox} aria-hidden="true" focusable="false">
        {mark.paths.map((p, i) => (
          <path
            key={i}
            d={p.d}
            fillRule={p.evenOdd ? 'evenodd' : undefined}
            clipRule={p.evenOdd ? 'evenodd' : undefined}
          />
        ))}
      </svg>
    );
  if (harness === 'prime_agent')
    return (
      <span className="en__word" aria-hidden="true">
        Prime
      </span>
    );
  return <span className="en__dot" aria-hidden="true" />;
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
}: {
  entry: Entry;
  compact?: boolean;
  className?: string;
}) {
  const harness = entry.harness ? HARNESS_LABEL[entry.harness] : entry.harnessRaw;
  return (
    <span
      className={`en ${className}`}
      data-tone={entry.tone ?? 'none'}
      data-testid="entry"
      data-harness={entry.harness ?? 'unknown'}
      data-model={entry.model}
      aria-label={harness ? `${entry.modelLabel}, ${harness}` : entry.modelLabel}
      title={harness ? `${entry.modelLabel} in ${harness}` : entry.modelLabel}
    >
      <HarnessMark harness={entry.harness} />
      <span className="en__model">{entry.modelLabel}</span>
      {harness && !compact ? <span className="en__harness">{harness}</span> : null}
    </span>
  );
}
