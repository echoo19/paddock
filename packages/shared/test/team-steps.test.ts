/**
 * The agents' steps (SPEC "Reading the models", The agent view): on the example record they must give the
 * example team document's `agents`, worked by hand in schemas/examples/README-analysis.md; and a transcript
 * that drops, repeats or reorders calls must never put a message or a reasoning summary beside an action it
 * did not follow.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  teamAgents,
  validateAs,
  STEP_ALLOWANCE,
  STEP_BODY_MAX,
  type ShowcaseAgent,
  type ShowcaseAgentStep,
  type ShowcaseTeam,
  type TeamSession,
  type TeamTranscriptItem,
} from '../src/index.js';
import { readJson } from './helpers.js';

const A = readJson('schemas', 'examples', 'team-session.example.json') as TeamSession;
const doc = readJson('schemas', 'examples', 'showcase-team.example.json') as ShowcaseTeam;
const deps = {
  scrub: <T>(v: T): T => v,
  sha256: (t: string) => createHash('sha256').update(t, 'utf8').digest('hex'),
};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v));
const aeroOf = (r: TeamSession): ShowcaseAgent => teamAgents(r, deps)[0] as ShowcaseAgent;
const valid = (agents: ShowcaseAgent[]): void => {
  const r = validateAs('showcaseTeam', { ...doc, agents });
  expect(r.ok, r.ok ? '' : JSON.stringify(r.errors.slice(0, 5))).toBe(true);
};

describe('the steps of the example record', () => {
  const got = teamAgents(A, deps);

  it('validates as the team document', () => valid(got));

  it('lists the four seats, the steward and the three monitors', () => {
    expect(got.map((a) => `${a.agent}${a.monitor ?? ''}`)).toEqual(
      doc.agents.map((a) => `${a.agent}${a.monitor ?? ''}`),
    );
  });

  it('gives the example agents', () => {
    expect(got).toEqual(doc.agents);
  });

  it('writes the same text as the example, key order included', () => {
    // The size gate is on the files as written. Sizes are of compact JSON, so a whole number the example
    // writes as a float (`120.0`) counts as `120`.
    expect(JSON.stringify(got)).toBe(JSON.stringify(doc.agents));
  });
});

/** Aero's transcript items with `edit` applied, as a new record. */
function withAeroItems(edit: (items: TeamTranscriptItem[]) => TeamTranscriptItem[]): TeamSession {
  const r = clone(A);
  const t = (r.transcripts ?? [])[0];
  if (!t) throw new Error('the example has a transcript');
  t.items = edit(t.items).map((x, i) => ({ ...x, i: i + 1 }));
  const runs = new Map<number, number>();
  for (const x of t.items) runs.set(x.run, (runs.get(x.run) ?? 0) + 1);
  for (const run of t.runs) run.items = runs.get(run.run) ?? 0;
  return r;
}
const itemAt = (items: TeamTranscriptItem[], i: number): TeamTranscriptItem =>
  items.find((x) => x.i === i) as TeamTranscriptItem;
const message = (run: number, text: string): TeamTranscriptItem => ({
  i: 0,
  run,
  kind: 'message',
  at: null,
  text,
  chars: text.length,
  cut: false,
});
const stepWithText = (a: ShowcaseAgent, text: string): ShowcaseAgentStep =>
  a.steps.find((s) => s.text === text) as ShowcaseAgentStep;
/** The steps of the gap a step is in: those with the same anchors around them. */
function gapOf(a: ShowcaseAgent, s: ShowcaseAgentStep): ShowcaseAgentStep[] {
  const anchors = a.steps.filter((x) => x.alignment === 'anchor');
  const k = a.steps.indexOf(s);
  const before = [...anchors].reverse().find((x) => a.steps.indexOf(x) < k);
  const after = anchors.find((x) => a.steps.indexOf(x) > k);
  const lo = before ? a.steps.indexOf(before) + 1 : 0;
  const hi = after ? a.steps.indexOf(after) : a.steps.length;
  return a.steps.slice(lo, hi);
}

describe('a transcript that drops, repeats or reorders calls', () => {
  it('a dropped call: the reasoning after it and the call share a gap of unknown order', () => {
    // The example's own case: the harness lost the copper-quay test (seq 27).
    const a = aeroOf(A);
    const r = stepWithText(a, (itemAt(A.transcripts?.[0]?.items ?? [], 12).text as string) ?? '');
    expect([r.after_seq, r.before_seq, r.order_known]).toEqual([24, 29, false]);
    const lost = a.steps.find((s) => s.seq === 27) as ShowcaseAgentStep;
    expect([lost.source, lost.order_known]).toEqual(['server', false]);
    expect(gapOf(a, r)).toEqual(gapOf(a, lost));
    expect(a.transcript?.covers_server_calls).toBe(false);
  });

  it('two dropped calls in one gap: every step of it is of unknown order', () => {
    // Drop the transcript's post_radio at seq 29 as well.
    const r = withAeroItems((items) => items.filter((x) => x.i !== 13));
    const a = aeroOf(r);
    const gap = gapOf(a, a.steps.find((s) => s.seq === 27) as ShowcaseAgentStep);
    expect(gap.map((s) => [s.kind, s.source, s.seq, s.order_known])).toEqual([
      ['reasoning', 'transcript', null, false],
      ['call', 'server', 27, false],
      ['call', 'server', 29, false],
    ]);
    expect(gap[0]?.after_seq).toBe(24);
    expect(gap[0]?.before_seq).toBe(31);
    valid(teamAgents(r, deps));
  });

  it('a repeated call: kept as a repeat, never an anchor, and the message after it stays put', () => {
    const r = withAeroItems((items) => {
      const out = [...items];
      const at = out.findIndex((x) => x.i === 14); // post_radio, seq 31
      out.splice(at + 1, 0, { ...itemAt(items, 11) }, message(1, 'After the repeated test.'));
      return out;
    });
    const a = aeroOf(r);
    const rep = a.steps.find((s) => s.alignment === 'repeat') as ShowcaseAgentStep;
    expect([rep.source, rep.tool, rep.seq, rep.after_seq, rep.before_seq]).toEqual([
      'transcript',
      'test_car',
      null,
      31,
      33,
    ]);
    const m = stepWithText(a, 'After the repeated test.');
    expect([m.after_seq, m.before_seq, m.order_known, m.turn]).toEqual([31, 33, true, 1]);
    // The test it repeats is still the anchor at 24, and the message is nowhere near it.
    expect(a.steps.find((s) => s.seq === 24)?.alignment).toBe('anchor');
    expect(gapOf(a, m).some((s) => s.seq === 24)).toBe(false);
    expect(a.transcript?.repeats).toBe(1);
    expect(a.steps.filter((s) => s.alignment === 'anchor')).toHaveLength(20);
    valid(teamAgents(r, deps));
  });

  it('reordered calls: the out-of-order pair goes by the log, the message between them by the anchors', () => {
    // The transcript holds post_radio 31 before post_radio 29, with a message between them.
    const r = withAeroItems((items) => {
      const out = items.filter((x) => x.i !== 13);
      const at = out.findIndex((x) => x.i === 14);
      out.splice(at + 1, 0, message(1, 'Between the two posts.'), { ...itemAt(items, 13) });
      return out;
    });
    const a = aeroOf(r);
    expect(a.transcript?.out_of_order).toBe(1);
    expect(a.transcript?.covers_server_calls).toBe(false);
    // Earliest in the transcript on a tie: 31 is the anchor, 29 is out of order.
    expect(a.steps.find((s) => s.seq === 31)?.alignment).toBe('anchor');
    const ooo = a.steps.find((s) => s.seq === 29) as ShowcaseAgentStep;
    expect([ooo.source, ooo.alignment, ooo.order_known]).toEqual(['both', 'out_of_order', false]);
    // Placed by the log, in the gap 24..31 with the lost test and the reasoning: one group.
    expect(gapOf(a, ooo).map((s) => s.seq)).toEqual([null, 27, 29]);
    const m = stepWithText(a, 'Between the two posts.');
    expect([m.after_seq, m.before_seq, m.order_known]).toEqual([31, 33, true]);
    expect(gapOf(a, m).some((s) => s.seq === 29)).toBe(false);
    valid(teamAgents(r, deps));
  });
});

describe('a record before protocol 2', () => {
  // No call ids and no contexts: matched by tool and comparable arguments, no turn reconstructed.
  const r = clone(A);
  for (const c of [...(r.calls ?? []), ...(r.monitor_calls ?? [])]) {
    delete c.call_id;
    delete c.received;
    delete c.returned;
    if (c.ok && c.result && typeof c.result === 'object' && !c.result_truncated)
      delete (c.result as Record<string, unknown>).call_id;
    if (!c.ok && c.error) delete (c.error as Record<string, unknown>).call_id;
  }
  for (const t of r.transcripts ?? []) for (const x of t.items) delete x.call_id;
  delete (r.config as unknown as Record<string, unknown>).protocol;
  const agents = teamAgents(r, deps);
  const aero = agents[0] as ShowcaseAgent;

  it('validates', () => valid(agents));

  it('matches by arguments and leaves the ambiguous calls unplaced', () => {
    const both = aero.steps.filter((s) => s.source === 'both');
    expect(both.length).toBeGreaterThan(0);
    expect(both.every((s) => s.matched_by === 'arguments' && s.alignment === 'anchor')).toBe(true);
    const amb = aero.steps.filter((s) => s.alignment === 'ambiguous');
    // wait_for_turn three times with the same arguments: the first is ambiguous.
    expect(amb.length).toBe(aero.transcript?.ambiguous);
    expect(amb.length).toBeGreaterThan(0);
    expect(amb.every((s) => !s.placed && s.source === 'transcript')).toBe(true);
    // Unplaced steps come last.
    const firstUnplaced = aero.steps.findIndex((s) => !s.placed);
    expect(aero.steps.slice(firstUnplaced).every((s) => !s.placed)).toBe(true);
  });

  it('gives no context and reconstructs no turn', () => {
    for (const a of agents)
      for (const s of a.steps) {
        expect(s.context_known).toBe(false);
        expect([s.phase, s.turn, s.round, s.own_turn, s.returned]).toEqual([
          null,
          null,
          null,
          null,
          null,
        ]);
      }
    for (const t of aero.turns) expect([t.calls, t.messages, t.reasoning]).toEqual([[], 0, 0]);
    expect(aero.turns.map((t) => t.turn)).toEqual([1, 5]);
  });

  it('still names the test of each test_car', () => {
    expect(
      aero.steps.filter((s) => s.tool === 'test_car' && s.seq !== null).map((s) => s.test),
    ).toEqual([1, 2]);
  });
});

describe('an agent without a transcript', () => {
  const pt = teamAgents(A, deps)[1] as ShowcaseAgent;
  it('has only server steps, all placed and in order', () => {
    expect(pt.transcript).toBeNull();
    expect(pt.harness).toBeNull();
    expect(pt.steps.every((s) => s.source === 'server' && s.placed && s.order_known)).toBe(true);
    const seqs = pt.steps.map((s) => s.seq as number);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(seqs).toEqual((A.calls ?? []).filter((c) => c.seat === 'powertrain').map((c) => c.seq));
  });
});

describe('the caps', () => {
  // Aero with twenty reasoning summaries of 4,000 characters, a message of 5,000, results of 3,900
  // bytes on its accepted calls, and chassis with a refusal of 600 characters.
  const LONG = 20;
  const r = withAeroItems((items) => {
    const out = [...items];
    const at = out.findIndex((x) => x.i === 30);
    const extra: TeamTranscriptItem[] = Array.from({ length: LONG }, (_, k) => ({
      i: 0,
      run: 1,
      kind: 'reasoning',
      at: null,
      text: `${String(k).padStart(2, '0')}${'x'.repeat(3998)}`,
      chars: 4000,
      cut: false,
    }));
    extra.push(message(1, 'm'.repeat(5000)));
    out.splice(at + 1, 0, ...extra);
    return out;
  });
  for (const c of r.calls ?? [])
    if (c.seat === 'aero' && c.ok && !c.result_truncated) c.result = { pad: 'y'.repeat(3890) };
  const refused = (r.calls ?? []).find((c) => c.seat === 'chassis' && !c.ok);
  if (refused?.error) refused.error.message = 'z'.repeat(600);
  const agents = teamAgents(r, deps);
  const aero = agents[0] as ShowcaseAgent;

  it('validates', () => valid(agents));

  it('cuts a text to 4,096 characters and a refusal to 512, saying so with the true sizes', () => {
    const m = aero.steps.find((s) => s.kind === 'message' && s.chars === 5000) as ShowcaseAgentStep;
    expect(m.text_cut || m.dropped?.includes('text')).toBe(true);
    if (m.text !== undefined) expect(m.text).toHaveLength(4096);
    const chassis = agents[2] as ShowcaseAgent;
    const ref = chassis.steps.find((s) => s.ok === false) as ShowcaseAgentStep;
    expect([ref.error?.message.length, ref.error_chars, ref.error_cut]).toEqual([512, 600, true]);
    expect(chassis.caps.errors_cut).toBe(1);
  });

  it('keeps the bodies within 64 KiB, the sum of what it kept', () => {
    let kept = 0;
    for (const s of aero.steps) {
      for (const p of ['args', 'result', 'text'] as const) if (p in s) kept += bytes(s[p]);
      if (s.error) kept += bytes(s.error.message);
      // The transcript's view of a matched call's arguments is a body too.
      if (s.transcript_view) kept += bytes(s.transcript_view.args);
    }
    expect(aero.caps.body_bytes).toBe(kept);
    expect(kept).toBeLessThanOrEqual(STEP_BODY_MAX);
    expect(aero.caps.parts_dropped).toBeGreaterThan(0);
    expect(aero.caps.parts_dropped).toBe(
      aero.steps.reduce((n, s) => n + (s.dropped?.length ?? 0), 0),
    );
  });

  it('spends the allowances in step order, then offers what they left in step order, whole parts only', () => {
    // Replayed independently over the output's true kept sizes.
    const left: Record<'args' | 'result' | 'text', number> = {
      args: STEP_ALLOWANCE.args,
      result: STEP_ALLOWANCE.results,
      text: STEP_ALLOWANCE.texts,
    };
    const pending: { s: ShowcaseAgentStep; p: 'args' | 'result' | 'text'; b: number }[] = [];
    let spent = 0;
    const sizeOf = (s: ShowcaseAgentStep, p: 'args' | 'result' | 'text'): number | null => {
      if (p in s) return bytes(s[p]);
      if (!s.dropped?.includes(p)) return null;
      // A dropped part's size as it would have been kept.
      if (p === 'text')
        return bytes((s.chars as number) > 4096 ? 'x'.repeat(4096) : 'x'.repeat(s.chars as number));
      if (p === 'result')
        return (s.result_bytes as number) > 4096 ? null : (s.result_bytes as number);
      return s.args_bytes as number;
    };
    for (const s of aero.steps) {
      if (s.error) spent += bytes(s.error.message);
      for (const p of ['args', 'result', 'text'] as const) {
        const b = sizeOf(s, p);
        if (b === null) continue;
        if (b <= left[p]) {
          left[p] -= b;
          spent += b;
          expect(p in s, `step ${s.i} ${p} fits its allowance`).toBe(true);
        } else pending.push({ s, p, b });
      }
      // The transcript's view of the arguments comes after the step's own parts, from the arguments'
      // allowance; here every one of them is small and kept whole.
      const view = s.transcript_view;
      if (view) {
        const b = bytes(view.args);
        expect(b, `step ${s.i}'s transcript view fits its allowance`).toBeLessThanOrEqual(
          left.args,
        );
        left.args -= b;
        spent += b;
      }
    }
    let pool = STEP_BODY_MAX - spent;
    for (const x of pending) {
      const keep = x.b <= pool;
      if (keep) pool -= x.b;
      expect(x.p in x.s, `step ${x.s.i} ${x.p} ${keep ? 'kept' : 'dropped'}`).toBe(keep);
    }
    // A step can keep its arguments and drop its result.
    const partial = aero.steps.find((s) => s.dropped?.includes('result'));
    expect(partial?.args).toBeDefined();
    expect(typeof partial?.result_bytes).toBe('number');
    // The first long summaries are kept, the last dropped.
    const longs = aero.steps.filter((s) => s.kind === 'reasoning' && s.chars === 4000);
    expect(longs).toHaveLength(LONG);
    expect(longs[0]?.text).toBeDefined();
    expect(longs[LONG - 1]?.dropped).toEqual(['text']);
  });

  it('keeps a step its kind, tool, outcome, anchors, contexts and sizes when its parts are dropped', () => {
    for (const s of aero.steps.filter((x) => x.dropped)) {
      expect(s.kind).toBeDefined();
      expect(s.placed).toBeDefined();
      if (s.kind === 'call') expect(typeof s.args_bytes).toBe('number');
      else expect(typeof s.chars).toBe('number');
    }
    const t = aero.steps.find((s) => s.tool === 'test_car' && s.seq === 24) as ShowcaseAgentStep;
    expect(t.test).toBe(1);
  });
});

describe('the caps on the transcript’s view of a call', () => {
  // Every call aero's transcript holds carries arguments of 6,000 bytes: far over what its agent may keep.
  const r = withAeroItems((items) =>
    items.map((x) => (x.kind === 'call' ? { ...x, args: { note: 'n'.repeat(6000) } } : x)),
  );
  const aero = teamAgents(r, deps)[0] as ShowcaseAgent;
  const views = aero.steps.flatMap((s) => (s.transcript_view ? [s.transcript_view] : []));

  it('counts the view’s arguments in the 64 KiB, cutting what does not fit to its summary', () => {
    expect(views.length).toBeGreaterThan(10);
    let kept = 0;
    for (const s of aero.steps) {
      for (const p of ['args', 'result', 'text'] as const) if (p in s) kept += bytes(s[p]);
      if (s.error) kept += bytes(s.error.message);
      // A view cut to nothing keeps `null`, and that counts too.
      if (s.transcript_view) kept += bytes(s.transcript_view.args);
    }
    expect(kept).toBe(aero.caps.body_bytes);
    expect(kept).toBeLessThanOrEqual(STEP_BODY_MAX);
    const cut = views.filter((v) => v.args_cut);
    expect(cut.length).toBeGreaterThan(0);
    for (const v of cut) {
      expect(v.args_bytes).toBeGreaterThan(6000);
      if (v.args !== null)
        expect((v.args as { stored: string }).stored).toBe(
          'summary only: over the 64 KiB of the agent’s steps',
        );
    }
    expect(aero.caps.args_cut).toBeGreaterThanOrEqual(cut.length);
    expect(aero.caps.body_bytes_full).toBeGreaterThan(aero.caps.body_bytes);
    valid([aero, ...teamAgents(r, deps).slice(1)]);
  });
});
