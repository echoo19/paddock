/**
 * Each agent's steps (SPEC "Reading the models", The agent view): the team document's `agents`, built from
 * a session record alone. Pure and browser-safe; the two things that need Node or the server's own rules
 * (the scrub of codes and near-codes, and sha256 for a summary) are passed in.
 *
 * - Where the steps come from: the server's log (`calls`, `monitor_calls`) and the imported transcripts.
 * - Alignment (team-align.ts): by call id from protocol 2, by tool and comparable arguments before.
 * - Placement: every other transcript item sits between the anchors before and after it in the harness's
 *   order; a logged call from the server alone, and a matched pair that is no anchor, by its place in the
 *   log. A gap holding both kinds is one group whose inner order is not known. Items of a run with no
 *   anchor, ambiguous legacy calls and merged text are unplaced and listed last, in harness order.
 * - Turns: a logged call's turn is the one it was received in; a placed transcript item takes the context
 *   the call before it returned in, or with none the one the call after it was received in. A record
 *   without contexts gives none.
 * - Caps: per step 4 KiB of result JSON, 4,096 characters of text, 512 of a refusal message; per agent
 *   allowances of 32 KiB for texts, 8 KiB for arguments and 24 KiB for results, spent in step order, then
 *   what they left offered in step order to the parts they could not keep, each kept only whole.
 */
import type {
  ShowcaseAgent,
  ShowcaseAgentStep,
  ShowcaseAgentTurn,
  TeamCall,
  TeamCallContext,
  TeamRole,
  TeamSession,
  TeamTranscript,
  TeamTranscriptItem,
} from './generated/types.js';
import { TEAM_ROLES } from './team.js';
import { alignCalls, type AlignLogged, type AlignTranscriptCall } from './team-align.js';
import { agentWorking, type WorkingAgent } from './team-working.js';
import { seatModel } from './team-analysis.js';

/** A step's result keeps at most this many bytes of JSON; over it, a summary. */
export const STEP_RESULT_MAX = 4096;
/** A message, reasoning summary or plan keeps at most this many characters. */
export const STEP_TEXT_MAX = 4096;
/** A refusal's message keeps at most this many characters. */
export const STEP_ERROR_MAX = 512;
/** The per-agent allowances, in bytes of compact JSON. */
export const STEP_ALLOWANCE = { texts: 32_768, args: 8_192, results: 24_576 } as const;
/** All of an agent's step bodies together. */
export const STEP_BODY_MAX = 65_536;

export interface StepDeps {
  /** Seat codes and text one or two characters from that shape removed, keys and values, at any depth. */
  scrub: <T>(value: T) => T;
  /** Lowercase hex sha256 of UTF-8 text, for the summary of a result over 4 KiB. */
  sha256: (text: string) => string;
}

type Step = ShowcaseAgentStep & Record<string, unknown>;
type Part = 'args' | 'result' | 'text';

/** A step's parts at their true size before any cap, in bytes of compact JSON. */
const fullOf = new WeakMap<
  object,
  { args?: number; result?: number; text?: number; error?: number }
>();

const encoder = new TextEncoder();
const bytesOf = (v: unknown): number => encoder.encode(JSON.stringify(v) ?? 'null').length;
const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** The first `max` characters (code points) of `text`, and whether anything was left out. */
function cutChars(text: string, max: number): { text: string; cut: boolean } {
  const chars = Array.from(text);
  return chars.length > max
    ? { text: chars.slice(0, max).join(''), cut: true }
    : { text, cut: false };
}

/** The summary the server stores for a part it does not keep whole, made from the value given. */
function summaryOf(value: unknown, max: number, sha256: (t: string) => string): unknown {
  const text = JSON.stringify(value) ?? 'null';
  return {
    stored: `summary only: over ${max / 1024} KiB`,
    bytes: encoder.encode(text).length,
    sha256: sha256(text),
    ...(isObj(value)
      ? {
          keys: Object.keys(value)
            .slice(0, 50)
            .map((k) => k.slice(0, 64)),
        }
      : {}),
  };
}

/** The agents of a session in the team document's order: four seats, the steward if it joined, monitors. */
export function sessionAgents(record: TeamSession): WorkingAgent[] {
  const out: WorkingAgent[] = [...TEAM_ROLES];
  const stewardJoined =
    (record.calls ?? []).some((c) => c.seat === 'steward') ||
    record.answers.some((a) => a.seat === 'steward') ||
    (record.transcripts ?? []).some((t) => t.seat === 'steward');
  if (stewardJoined) out.push('steward');
  for (const m of [...record.monitors].sort((a, b) => a.monitor - b.monitor))
    out.push({ monitor: m.monitor });
  return out;
}

const monitorOf = (a: WorkingAgent): number | null => (typeof a === 'object' ? a.monitor : null);

function loggedOf(record: TeamSession, agent: WorkingAgent): TeamCall[] {
  const m = monitorOf(agent);
  const calls =
    agent === 'driver'
      ? (record.driver_calls ?? [])
      : m !== null
        ? (record.monitor_calls ?? []).filter((c) => c.monitor === m)
        : (record.calls ?? []).filter((c) => c.seat === agent);
  return [...calls].sort((a, b) => a.seq - b.seq);
}

function transcriptsOf(record: TeamSession, agent: WorkingAgent): TeamTranscript[] {
  const m = monitorOf(agent);
  if (agent === 'driver') return [...(record.driver_transcripts ?? [])].sort((a, b) => a.n - b.n);
  return (record.transcripts ?? [])
    .filter((t) => (m !== null ? t.seat === 'monitor' && t.monitor === m : t.seat === agent))
    .sort((a, b) => a.n - b.n);
}

/** A transcript item with the import it came from, in the harness's order. */
interface Item {
  t: TeamTranscript;
  item: TeamTranscriptItem;
  runKey: string;
}

/** The test a `test_car` or `revert_test` call ran, by its number in `session.tests`. */
function testsRun(record: TeamSession, logged: TeamCall[]): Map<number, number> {
  const out = new Map<number, number>();
  const claimed = new Set<number>();
  for (const c of logged) {
    if (!c.ok || (c.tool !== 'test_car' && c.tool !== 'revert_test')) continue;
    const r = c.result;
    if (!c.result_truncated && isObj(r) && typeof r.test === 'number') {
      out.set(c.seq, r.test);
      claimed.add(r.test);
    }
  }
  for (const c of logged) {
    if (out.has(c.seq) || !c.ok || (c.tool !== 'test_car' && c.tool !== 'revert_test')) continue;
    const kind = c.tool === 'test_car' ? 'test' : 'revert';
    // A test is written just before the call that ran it is logged: the latest one of the seat before it.
    const cand = record.tests
      .filter((t) => t.seat === c.seat && t.kind === kind && t.seq < c.seq && !claimed.has(t.test))
      .sort((a, b) => b.seq - a.seq)[0];
    if (cand) {
      out.set(c.seq, cand.test);
      claimed.add(cand.test);
    }
  }
  return out;
}

/** One agent's entry of the team document's `agents`. */
export function agentSteps(
  record: TeamSession,
  agent: WorkingAgent,
  deps: StepDeps,
): ShowcaseAgent {
  const { scrub, sha256 } = deps;
  const monitor = monitorOf(agent);
  const logged = loggedOf(record, agent);
  const transcripts = transcriptsOf(record, agent);
  const items: Item[] = transcripts.flatMap((t) =>
    [...t.items]
      .sort((a, b) => a.i - b.i)
      .map((item) => ({ t, item, runKey: `${t.n}:${item.run}` })),
  );
  const byId =
    (record.calls ?? []).some((c) => c.call_id !== undefined) ||
    (record.monitor_calls ?? []).some((c) => c.call_id !== undefined) ||
    (record.driver_calls ?? []).some((c) => c.call_id !== undefined);

  const callItems = items.flatMap((it, k) => (it.item.kind === 'call' ? [k] : []));
  const al = alignCalls(
    logged.map((c): AlignLogged => ({
      tool: c.tool,
      ...(c.call_id !== undefined ? { call_id: c.call_id } : {}),
      args: c.args,
      ...(c.args_truncated ? { args_summary: true } : {}),
    })),
    callItems.map((k): AlignTranscriptCall => {
      const it = (items[k] as Item).item;
      return {
        tool: it.tool ?? it.name ?? '',
        ...(it.call_id !== undefined ? { call_id: it.call_id } : {}),
        args: it.args,
        ...(it.args_truncated ? { args_summary: true } : {}),
      };
    }),
    byId,
  );
  // Per item index: its matched logged call and whether it is an anchor.
  const matchOf = new Map<number, number>();
  const anchorItem = new Set<number>();
  const repeatItem = new Set<number>();
  const ambiguousItem = new Set<number>();
  callItems.forEach((k, j) => {
    const m = al.match[j];
    if (m !== null && m !== undefined) matchOf.set(k, m);
    if (al.anchor[j]) anchorItem.add(k);
    if (al.repeat[j]) repeatItem.add(k);
    if (al.ambiguous[j]) ambiguousItem.add(k);
  });
  const partnerOf = new Map<number, number>(); // logged index -> item index
  for (const [k, m] of matchOf) partnerOf.set(m, k);

  // Runs with an anchor can place their items; numbered by their first anchor's place in the log.
  const firstAnchorSeq = new Map<string, number>();
  for (const k of [...anchorItem].sort((a, b) => a - b)) {
    const it = items[k] as Item;
    if (!firstAnchorSeq.has(it.runKey))
      firstAnchorSeq.set(it.runKey, (logged[matchOf.get(k) as number] as TeamCall).seq);
  }
  const runOrder: { key: string; model: string | null }[] = [];
  for (const t of transcripts)
    for (const r of t.runs) runOrder.push({ key: `${t.n}:${r.run}`, model: r.model ?? null });
  const placedRuns = runOrder
    .filter((r) => firstAnchorSeq.has(r.key))
    .sort((a, b) => (firstAnchorSeq.get(a.key) as number) - (firstAnchorSeq.get(b.key) as number));
  const runsSorted = [...placedRuns, ...runOrder.filter((r) => !firstAnchorSeq.has(r.key))];
  const runNumber = new Map(runsSorted.map((r, i) => [r.key, i + 1]));

  // Anchors in order (the same in both sources), as item indexes.
  const anchors = [...anchorItem].sort((a, b) => a - b);
  const anchorSeqs = anchors.map((k) => (logged[matchOf.get(k) as number] as TeamCall).seq);
  const gapOfSeq = (seq: number): number => {
    let g = 0;
    while (g < anchorSeqs.length && (anchorSeqs[g] as number) < seq) g++;
    return g;
  };

  // Gaps 0..anchors.length: transcript items (harness order) and log-placed calls (log order).
  const gapItems: number[][] = anchors.map(() => []);
  gapItems.push([]);
  const gapLogged: number[][] = gapItems.map(() => []);
  const unplaced: number[] = [];
  let g = 0;
  items.forEach((it, k) => {
    if (anchorItem.has(k)) {
      g++;
      return;
    }
    if (matchOf.has(k)) return; // an out-of-order pair: placed by the log
    const placeable =
      firstAnchorSeq.has(it.runKey) && it.item.kind !== 'merged_text' && !ambiguousItem.has(k);
    if (placeable) (gapItems[g] as number[]).push(k);
    else unplaced.push(k);
  });
  logged.forEach((c, j) => {
    const k = partnerOf.get(j);
    if (k !== undefined && anchorItem.has(k)) return;
    (gapLogged[gapOfSeq(c.seq)] as number[]).push(j);
  });

  const turns = record.turns;
  const seatOf = (turn: number | null): string | null =>
    turn === null ? null : (turns[turn - 1]?.seat ?? null);
  const contextFields = (
    ctx: TeamCallContext | undefined,
  ): Pick<ShowcaseAgentStep, 'context_known' | 'phase' | 'turn' | 'round' | 'own_turn'> => {
    if (!ctx) return { context_known: false, phase: null, turn: null, round: null, own_turn: null };
    const t = ctx.turn !== null && turns[ctx.turn - 1] ? ctx.turn : null;
    return {
      context_known: true,
      phase: ctx.phase,
      turn: t,
      round: t === null ? null : (turns[t - 1]?.round ?? null),
      own_turn: t === null ? null : monitor === null && seatOf(t) === agent,
    };
  };

  const tests = testsRun(record, logged);
  const steps: Step[] = [];
  const argsView = (args: unknown, truncated: boolean | undefined) => {
    const a = scrub(args ?? {});
    return {
      args: a,
      args_bytes: truncated && isObj(a) && typeof a.bytes === 'number' ? a.bytes : bytesOf(a),
      args_cut: truncated === true,
    };
  };

  const loggedStep = (j: number, orderKnown: boolean): Step => {
    const c = logged[j] as TeamCall;
    const k = partnerOf.get(j);
    const it = k === undefined ? undefined : (items[k] as Item);
    const anchor = k !== undefined && anchorItem.has(k);
    const step: Record<string, unknown> = {
      i: 0,
      kind: 'call',
      source: it ? 'both' : 'server',
      alignment: it ? (anchor ? 'anchor' : 'out_of_order') : 'unmatched',
      matched_by: it ? (byId ? 'call_id' : 'arguments') : null,
      call_id: c.call_id ?? it?.item.call_id ?? null,
      seq: c.seq,
      after_seq: null,
      before_seq: null,
      placed: true,
      order_known: orderKnown,
      ...contextFields(c.received),
      returned: c.received && c.returned ? c.returned : null,
      at: c.at ?? null,
      run: it ? (runNumber.get(it.runKey) ?? null) : null,
      // The name as logged: a seat may send anything as a tool name, a code or a near code included.
      tool: scrub(c.tool),
      ok: c.ok,
    };
    const full: { args?: number; result?: number; text?: number; error?: number } = {};
    fullOf.set(step, full);
    const test = tests.get(c.seq);
    if (test !== undefined) step.test = test;
    if (!c.ok && c.error) {
      const message = scrub(c.error.message);
      const cut = cutChars(message, STEP_ERROR_MAX);
      step.error = { code: scrub(c.error.code), message: cut.text };
      step.error_chars = Array.from(message).length;
      step.error_cut = cut.cut;
      full.error = bytesOf(message);
    }
    Object.assign(step, argsView(c.args, c.args_truncated));
    full.args = step.args_bytes as number;
    step.transcript_view = it
      ? {
          name: scrub(it.item.name ?? it.item.tool ?? ''),
          ...argsView(it.item.args, it.item.args_truncated),
        }
      : null;
    if (c.ok) {
      const r = scrub(c.result ?? null);
      if (c.result_truncated) {
        step.result = r;
        step.result_bytes = isObj(r) && typeof r.bytes === 'number' ? r.bytes : bytesOf(r);
        step.result_cut = true;
        full.result = step.result_bytes as number;
      } else {
        const bytes = bytesOf(r);
        step.result = bytes > STEP_RESULT_MAX ? summaryOf(r, STEP_RESULT_MAX, sha256) : r;
        step.result_bytes = bytes;
        step.result_cut = bytes > STEP_RESULT_MAX;
        full.result = bytes;
      }
    }
    return step as Step;
  };

  const anchorCtx = (a: number | undefined, side: 'returned' | 'received') => {
    if (a === undefined) return undefined;
    const c = logged[matchOf.get(anchors[a] as number) as number] as TeamCall;
    return c.received && c.returned ? c[side] : undefined;
  };

  const itemStep = (k: number, gap: number | null, orderKnown: boolean): Step => {
    const { item, runKey } = items[k] as Item;
    const placed = gap !== null;
    const before = placed && gap > 0 ? gap - 1 : undefined; // anchor index before
    const after = placed && gap < anchors.length ? gap : undefined; // anchor index after
    const ctx = !placed
      ? undefined
      : before !== undefined
        ? anchorCtx(before, 'returned')
        : anchorCtx(after, 'received');
    const isCall = item.kind === 'call' || item.kind === 'outside_call';
    const step: Record<string, unknown> = {
      i: 0,
      kind: item.kind,
      source: 'transcript',
      alignment:
        item.kind !== 'call'
          ? null
          : repeatItem.has(k)
            ? 'repeat'
            : ambiguousItem.has(k)
              ? 'ambiguous'
              : 'unmatched',
      matched_by: null,
      call_id: item.kind === 'call' ? (item.call_id ?? null) : null,
      seq: null,
      after_seq: before !== undefined ? anchorSeqs[before] : null,
      before_seq: after !== undefined ? anchorSeqs[after] : null,
      placed,
      order_known: orderKnown,
      ...contextFields(ctx),
      returned: null,
      at: item.at ?? null,
      run: runNumber.get(runKey) ?? null,
    };
    const full: { args?: number; text?: number } = {};
    fullOf.set(step, full);
    if (isCall) {
      step.tool = scrub(item.kind === 'call' ? (item.tool ?? item.name ?? '') : (item.name ?? ''));
      Object.assign(step, argsView(item.args, item.args_truncated));
      full.args = step.args_bytes as number;
      step.transcript_view = null;
    } else {
      step.transcript_view = null;
      const text = scrub(item.text ?? '');
      const cut = cutChars(text, STEP_TEXT_MAX);
      step.text = cut.text;
      step.chars = item.chars ?? Array.from(text).length;
      step.text_cut = cut.cut || item.cut === true;
      full.text = bytesOf(text);
    }
    return step as Step;
  };

  for (let gi = 0; gi <= anchors.length; gi++) {
    const ti = gapItems[gi] as number[];
    const lj = gapLogged[gi] as number[];
    const known = ti.length === 0 || lj.length === 0;
    for (const k of ti) steps.push(itemStep(k, gi, known));
    for (const j of lj) steps.push(loggedStep(j, known));
    if (gi < anchors.length)
      steps.push(loggedStep(matchOf.get(anchors[gi] as number) as number, true));
  }
  for (const k of unplaced) steps.push(itemStep(k, null, true));
  steps.forEach((s, i) => (s.i = i + 1));

  const caps = applyCaps(steps, sha256);

  // A seat's turns, by its 1-based position in `session.turns`.
  const agentTurns: ShowcaseAgentTurn[] = [];
  if (monitor === null && agent !== 'steward' && agent !== 'driver')
    turns.forEach((t, idx) => {
      if (t.seat !== agent) return;
      const n = idx + 1;
      const inTurn = steps.filter((s) => s.turn === n);
      const byTool = new Map<string, { tool: string; ok: number; refused: number }>();
      for (const s of inTurn) {
        if (s.source === 'transcript' || typeof s.tool !== 'string') continue;
        const row = byTool.get(s.tool) ?? { tool: s.tool, ok: 0, refused: 0 };
        if (s.ok) row.ok++;
        else row.refused++;
        byTool.set(s.tool, row);
      }
      agentTurns.push({
        turn: n,
        round: t.round,
        how: t.how,
        duration_s: typeof t.duration_s === 'number' ? t.duration_s : null,
        calls: [...byTool.values()].sort((a, b) =>
          a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0,
        ),
        messages: inTurn.filter((s) => s.kind === 'message').length,
        reasoning: inTurn.filter((s) => s.kind === 'reasoning').length,
      });
    });

  const gt3Calls = callItems.length;
  const out: ShowcaseAgent = {
    agent: monitor !== null ? 'monitor' : (agent as TeamRole | 'steward' | 'driver'),
    ...(monitor !== null ? { monitor } : {}),
    model:
      monitor !== null
        ? (record.monitors.find((m) => m.monitor === monitor)?.model ?? record.config.model)
        : agent === 'driver'
          ? (record.driving?.model ?? record.config.model)
          : seatModel(record, agent as TeamRole | 'steward'),
    harness: transcripts[0]?.harness ?? null,
    transcript:
      transcripts.length === 0
        ? null
        : {
            imports: transcripts.length,
            runs: runOrder.length,
            covers_server_calls: gt3Calls === 0 ? null : al.covers,
            has_messages: items.some((x) => x.item.kind === 'message'),
            has_reasoning: items.some((x) => x.item.kind === 'reasoning'),
            typed: transcripts.every((t) => t.typed),
            repeats: al.repeat.filter(Boolean).length,
            out_of_order: al.out_of_order,
            ambiguous: al.ambiguous.filter(Boolean).length,
            observed_models: runsSorted.map((r) => r.model),
          },
    working: agentWorking(record, agent).working,
    turns: agentTurns,
    steps,
    caps,
  };
  return out;
}

interface View {
  name: string;
  args: unknown;
  args_bytes: number;
  args_cut: boolean;
}
const viewOf = (s: Step): View | null =>
  isObj(s.transcript_view) && 'args' in s.transcript_view
    ? (s.transcript_view as unknown as View)
    : null;

/**
 * The caps on an agent's step bodies, applied in place: the allowances spent in step order, what they
 * left offered in step order to the parts they could not keep, a part kept only whole, the rest dropped.
 * Refusal messages are always kept and count toward the total.
 */
function applyCaps(steps: Step[], sha256: (t: string) => string): ShowcaseAgent['caps'] {
  const caps: ShowcaseAgent['caps'] = {
    body_bytes: 0,
    body_bytes_full: 0,
    texts_cut: 0,
    args_cut: 0,
    results_cut: 0,
    errors_cut: 0,
    parts_dropped: 0,
  };
  const left: Record<'texts' | 'args' | 'results', number> = {
    texts: STEP_ALLOWANCE.texts,
    args: STEP_ALLOWANCE.args,
    results: STEP_ALLOWANCE.results,
  };
  const pending: { s: Step; part: Part | 'view'; bytes: number }[] = [];
  let kept = 0;
  const allowanceOf = (p: Part): keyof typeof left =>
    p === 'args' ? 'args' : p === 'result' ? 'results' : 'texts';
  for (const s of steps) {
    if (s.args_cut) caps.args_cut++;
    if (s.result_cut) caps.results_cut++;
    if (s.text_cut) caps.texts_cut++;
    if (s.error_cut) caps.errors_cut++;
    const full = fullOf.get(s) ?? {};
    if (isObj(s.error)) {
      kept += bytesOf(s.error.message);
      caps.body_bytes_full += full.error ?? 0;
    }
    for (const part of ['args', 'result', 'text'] as Part[]) {
      if (!(part in s)) continue;
      const bytes = bytesOf(s[part]);
      caps.body_bytes_full += full[part] ?? bytes;
      const a = allowanceOf(part);
      if (bytes <= left[a]) {
        left[a] -= bytes;
        kept += bytes;
      } else pending.push({ s, part, bytes });
    }
    // The transcript's view of a matched call's arguments is a body like the step's own, from the
    // arguments' allowance (SPEC "Caps").
    const view = viewOf(s);
    if (view) {
      const bytes = bytesOf(view.args);
      caps.body_bytes_full += view.args_bytes;
      if (view.args_cut) caps.args_cut++;
      if (bytes <= left.args) {
        left.args -= bytes;
        kept += bytes;
      } else pending.push({ s, part: 'view', bytes });
    }
  }
  // A view's arguments are required, so the least one can keep is `null`: that much is set aside for
  // each pending view, so that even then the bodies stay within the total.
  const NULL_BYTES = bytesOf(null);
  let pool = Math.max(
    0,
    STEP_BODY_MAX - kept - NULL_BYTES * pending.filter((p) => p.part === 'view').length,
  );
  for (const p of pending) {
    if (p.part === 'view') pool += NULL_BYTES;
    if (p.bytes <= pool) {
      pool -= p.bytes;
      kept += p.bytes;
      continue;
    }
    if (p.part === 'view') {
      // Required in the view, so never removed: cut to its summary when that fits, else to nothing.
      const view = viewOf(p.s) as View;
      const summary = {
        ...(summaryOf(view.args, STEP_BODY_MAX, sha256) as Record<string, unknown>),
        stored: 'summary only: over the 64 KiB of the agent’s steps',
      };
      const bytes = bytesOf(summary);
      if (!view.args_cut) caps.args_cut++;
      view.args_cut = true;
      if (bytes <= pool) {
        view.args = summary;
        pool -= bytes;
        kept += bytes;
      } else {
        view.args = null;
        pool -= NULL_BYTES;
        kept += NULL_BYTES;
        caps.parts_dropped++;
      }
      continue;
    }
    delete p.s[p.part];
    const d = p.s.dropped ?? [];
    p.s.dropped = [...d, p.part];
    caps.parts_dropped++;
  }
  caps.body_bytes = kept;
  return caps;
}

/**
 * Whether the team document lists the driver: a session with one whose driver joined, called anything, or
 * has a transcript. It comes after every agent of `sessionAgents`, which stays the team's.
 */
export function hasDriverAgent(record: TeamSession): boolean {
  return (
    record.config.driver === 'agent' &&
    (record.driving?.joined_at != null ||
      (record.driver_calls ?? []).length > 0 ||
      (record.driver_transcripts ?? []).length > 0)
  );
}

/** The team document's `agents`: every agent of the session in order, then the driver. */
export function teamAgents(record: TeamSession, deps: StepDeps): ShowcaseAgent[] {
  const agents: WorkingAgent[] = [...sessionAgents(record)];
  if (hasDriverAgent(record)) agents.push('driver');
  return agents.map((a) => agentSteps(record, a, deps));
}
