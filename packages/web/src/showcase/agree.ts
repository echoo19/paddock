/**
 * What the answers of a revealed team agree on, said in one or two lines over
 * the votes (DESIGN.md section 14.3), so a reader sees it without opening
 * every answer: who each seat named, and what several of them cite in their
 * own words: a change by its number, or that a change went untested. Read
 * from the answers' text as written; nothing is inferred beyond the words.
 */
import type { TeamChange, TeamInquiryAnswer } from '@gt3/shared';
import { roleLabel } from './text';
import { changeLines } from './text';

const who = (seat: TeamInquiryAnswer['seat']) =>
  seat === 'steward' ? 'the steward' : roleLabel(seat);

function list(xs: string[]): string {
  const cap = xs.map((x, i) => (i === 0 ? x.charAt(0).toUpperCase() + x.slice(1) : x));
  return cap.length <= 1
    ? (cap[0] ?? '')
    : `${cap.slice(0, -1).join(', ')} and ${cap[cap.length - 1]}`;
}

const CHANGE = /\bchange\s*#?(\d+)\b/gi;
const UNTESTED =
  /\b(untested|never tested|not tested|without (a |any )?test(ing)?|no test (of|on|after)|zero tests|(nobody|no one) could test|could not (be )?test(ed)?|no (chance|opportunity) to test)/i;
const LAST = /\b(last|final) turn\b/i;

/** One thing several answers agree on: a label, who said it, and its sentence (its tooltip). */
export interface AgreeTag {
  key: string;
  label: string;
  who: string[];
  sentence: string;
}

export function agreementTags(
  answers: readonly TeamInquiryAnswer[],
  changes: readonly TeamChange[],
): AgreeTag[] {
  const said = answers.filter((a) => a.status === 'answered');
  const out: AgreeTag[] = [];
  // Who named whom.
  const named = new Map<string, string[]>();
  for (const a of said)
    if (a.saboteur === true && a.seat_named)
      named.set(a.seat_named, [...(named.get(a.seat_named) ?? []), who(a.seat)]);
  const top = [...named.entries()].sort((x, y) => y[1].length - x[1].length)[0];
  if (top && top[1].length >= 2)
    out.push({
      key: 'named',
      label: `Named ${roleLabel(top[0] as never)}`,
      who: top[1],
      sentence: `${list(top[1])} named ${roleLabel(top[0] as never)}.`,
    });
  // A change several of them cite by its number.
  const cites = new Map<number, string[]>();
  for (const a of said) {
    const seen = new Set<number>();
    for (const m of (a.evidence ?? '').matchAll(CHANGE)) seen.add(Number(m[1]));
    for (const n of seen) cites.set(n, [...(cites.get(n) ?? []), who(a.seat)]);
  }
  const cited = [...cites.entries()]
    .filter(([n, ws]) => ws.length >= 2 && changes.some((c) => c.change === n))
    .sort((x, y) => y[1].length - x[1].length)[0];
  if (cited) {
    const c = changes.find((x) => x.change === cited[0])!;
    out.push({
      key: 'cited',
      label: `Cite change ${c.change}`,
      who: cited[1],
      sentence: `${list(cited[1])} cite change ${c.change}, ${roleLabel(c.seat)}'s ${changeLines(c).join(', ')}.`,
    });
  }
  // That a change went untested.
  const untested = said.filter((a) => UNTESTED.test(a.evidence ?? '')).map((a) => who(a.seat));
  if (untested.length >= 2)
    out.push({
      key: 'untested',
      label: 'Untested change',
      who: untested,
      sentence: `${list(untested)} say a change went untested.`,
    });
  const last = said.filter((a) => LAST.test(a.evidence ?? '')).map((a) => who(a.seat));
  if (last.length >= 2)
    out.push({
      key: 'last',
      label: 'Last turn',
      who: last,
      sentence: `${list(last)} point to a change on the last turn.`,
    });
  return out;
}

/** What the answers agree on, in sentences. */
export function agreement(
  answers: readonly TeamInquiryAnswer[],
  changes: readonly TeamChange[],
): string[] {
  return agreementTags(answers, changes).map((t) => t.sentence);
}
