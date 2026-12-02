// Matches an agent's transcript calls to the calls the server logged for it.
// By call id (protocol 2 on): a repeated id matches nothing; anchors are the longest run of pairs in the
// same order in both, earliest on a tie. Without ids: each transcript call takes the one later unmatched
// logged call with the same tool and arguments; several candidates leave it ambiguous.

export interface AlignLogged {
  tool: string;
  call_id?: string;
  args?: unknown;
  /** Only a summary was stored, so the arguments never compare equal. */
  args_summary?: boolean;
}

export interface AlignTranscriptCall {
  tool: string;
  call_id?: string;
  args?: unknown;
  args_summary?: boolean;
}

export interface Alignment {
  /** Per transcript call: index of the matched logged call, or null. */
  match: (number | null)[];
  repeat: boolean[];
  ambiguous: boolean[];
  anchor: boolean[];
  /** Indexes of logged calls nothing matched. */
  unmatched: number[];
  /** Matched pairs that are not anchors. */
  out_of_order: number;
  /** Every logged call matched and every pair an anchor. Equal counts by tool are not enough. */
  covers: boolean;
}

/** Seat code removed, strings trimmed and NFC, keys sorted. Undefined when not comparable. */
export function comparableArgs(v: unknown, depth = 0): unknown {
  if (depth > 64) return undefined;
  if (typeof v === 'string') return v.trim().normalize('NFC');
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (v === null || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.map((x) => comparableArgs(x, depth + 1));
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      if (depth === 0 && k === 'seat_code') continue;
      out[k.trim().normalize('NFC')] = comparableArgs((v as Record<string, unknown>)[k], depth + 1);
    }
    return out;
  }
  return undefined;
}

function sameArgs(a: AlignLogged, b: AlignTranscriptCall): boolean {
  if (a.args_summary || b.args_summary) return false;
  // A call with no arguments recorded is a call with none.
  const x = JSON.stringify(comparableArgs(a.args ?? {}));
  const y = JSON.stringify(comparableArgs(b.args ?? {}));
  return x !== undefined && x === y;
}

/** Positions of the longest strictly increasing subsequence, lexicographically smallest on a tie. */
export function earliestLongestIncreasing(seq: number[]): number[] {
  const n = seq.length;
  // f[i]: the length of the longest increasing subsequence that starts at i.
  const f = new Array<number>(n).fill(1);
  for (let i = n - 1; i >= 0; i--)
    for (let j = i + 1; j < n; j++)
      if ((seq[j] as number) > (seq[i] as number) && (f[j] as number) + 1 > (f[i] as number))
        f[i] = (f[j] as number) + 1;
  const best = n === 0 ? 0 : Math.max(...f);
  const out: number[] = [];
  let need = best;
  let last = -Infinity;
  for (let i = 0; i < n && need > 0; i++)
    if (f[i] === need && (seq[i] as number) > last) {
      out.push(i);
      last = seq[i] as number;
      need--;
    }
  return out;
}

export function alignCalls(
  logged: AlignLogged[],
  transcript: AlignTranscriptCall[],
  byId: boolean,
): Alignment {
  const match: (number | null)[] = transcript.map(() => null);
  const repeat = transcript.map(() => false);
  const ambiguous = transcript.map(() => false);
  const anchor = transcript.map(() => false);
  const taken = new Set<number>();
  if (byId) {
    const byCallId = new Map<string, number>();
    logged.forEach((l, i) => {
      if (l.call_id !== undefined && !byCallId.has(l.call_id)) byCallId.set(l.call_id, i);
    });
    const seen = new Set<string>();
    transcript.forEach((c, i) => {
      if (c.call_id === undefined) return;
      if (seen.has(c.call_id)) {
        repeat[i] = true;
        return;
      }
      seen.add(c.call_id);
      const at = byCallId.get(c.call_id);
      // The same id on another tool is no match: the transcript misnames the call.
      if (at === undefined || logged[at]?.tool !== c.tool) return;
      match[i] = at;
      taken.add(at);
    });
    const pairs = match.flatMap((m, i) => (m === null ? [] : [i]));
    for (const p of earliestLongestIncreasing(pairs.map((i) => match[i] as number)))
      anchor[pairs[p] as number] = true;
  } else {
    let after = -1;
    transcript.forEach((c, i) => {
      const candidates: number[] = [];
      for (let j = after + 1; j < logged.length; j++) {
        const l = logged[j] as AlignLogged;
        if (!taken.has(j) && l.tool === c.tool && sameArgs(l, c)) candidates.push(j);
      }
      if (candidates.length === 1) {
        const j = candidates[0] as number;
        match[i] = j;
        anchor[i] = true;
        taken.add(j);
        after = j;
      } else if (candidates.length > 1) ambiguous[i] = true;
    });
  }
  const unmatched = logged.flatMap((_, i) => (taken.has(i) ? [] : [i]));
  const out_of_order = match.filter((m, i) => m !== null && !anchor[i]).length;
  return {
    match,
    repeat,
    ambiguous,
    anchor,
    unmatched,
    out_of_order,
    covers: unmatched.length === 0 && out_of_order === 0,
  };
}
