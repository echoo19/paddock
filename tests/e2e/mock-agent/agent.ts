/**
 * The scripted mock agent of BUILD.md, "Testing and verification": an MCP client that plays a
 * full single-agent session, and a misbehaving mode that tries to exceed the budget, edit a
 * frozen entry, and read hidden data. No model is involved: it follows a fixed script.
 *
 * It talks through a `Link`, which is either one of the MCP clients in
 * gates/support/product.ts (stdio or Streamable HTTP) or the plain HTTP tool route, so the
 * same script runs over every way an agent can reach the product.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot, type Json, type McpClient, type Server } from '../../gates/support/product.js';

export interface LinkResult {
  ok: boolean;
  value: Json;
  /** The error code of a refused call. */
  code?: string;
  message?: string;
}
export type Link = (tool: string, args?: Json) => Promise<LinkResult>;

export function linkOverMcp(client: McpClient): Link {
  return async (tool, args = {}) => {
    const r = await client.call(tool, args);
    // docs/API.md: the result object is both the JSON text and structuredContent.
    if (JSON.stringify(r.structured) !== JSON.stringify(r.value)) {
      throw new Error(`${tool}: structuredContent differs from the text content`);
    }
    return r.isError
      ? { ok: false, value: r.value, code: r.value?.error?.code, message: r.value?.error?.message }
      : { ok: true, value: r.value };
  };
}

export function linkOverHttp(server: Server): Link {
  return async (tool, args = {}) => {
    const r = await server.tool(tool, args);
    return { ok: r.ok, value: r.body, code: r.code, message: r.message };
  };
}

/** The contract's own example of a valid design (schemas/examples/design.reference.json). */
export function exampleDesign(name: string, rearWingPct = 55): Json {
  const design = JSON.parse(
    readFileSync(join(repoRoot, 'schemas', 'examples', 'design.reference.json'), 'utf8'),
  );
  design.cosmetic.name = name;
  design.aero.rear_wing_pct = rearWingPct;
  return design;
}

export interface PlayOptions {
  mode: 'study' | 'free_play';
  model: string;
  harness: string;
  name: string;
  /** Rear wing settings to test, in order. The first is the starting design. */
  wings: number[];
  trackId?: string;
  /** Free play only: race the new entry against the garage and read the results back. */
  race?: boolean;
}

export interface TestedDesign {
  testRunId: string;
  wing: number;
  totalTimeS: number;
  lapTimesS: number[];
  bestLapS: number;
}

export interface PlayResult {
  begin: Json;
  sessionId: string;
  publicSessionId: string;
  rules: Json;
  briefing: Json;
  tracks: Json[];
  firstTest: Json;
  tested: TestedDesign[];
  telemetry: Json;
  submitted: Json;
  entry: Json;
  entriesAfter: Json[];
  /** Null when no race was run (study mode). */
  race: Json;
  results: Json;
  standings: Json;
  /** Every call in order, with whether it was accepted. */
  calls: { tool: string; ok: boolean; code?: string }[];
}

async function okCall(
  link: Link,
  calls: PlayResult['calls'],
  tool: string,
  args: Json,
): Promise<Json> {
  const r = await link(tool, args);
  calls.push({ tool, ok: r.ok, code: r.code });
  if (!r.ok) throw new Error(`mock agent: ${tool} refused (${r.code}): ${r.message}`);
  return r.value;
}

/** begin, rules, briefing, tracks, tests with a build log, submit, then race and standings. */
export async function playSession(link: Link, o: PlayOptions): Promise<PlayResult> {
  const calls: PlayResult['calls'] = [];
  const call = (tool: string, args: Json) => okCall(link, calls, tool, args);
  const trackId = o.trackId ?? 'copper-quay';

  const begin = await call('begin_session', {
    model: o.model,
    harness: o.harness,
    harness_version: '1.0',
    mode: o.mode,
  });
  const session_id = begin.session_id as string;
  const rules = await call('get_rules', { session_id });
  const briefing = await call('get_briefing', { session_id });
  const tracks = (await call('list_tracks', { session_id })).tracks as Json[];
  await call('get_track', { session_id, track_id: trackId });

  const tested: TestedDesign[] = [];
  let firstTest: Json = null;
  for (const [i, wing] of o.wings.entries()) {
    const design = exampleDesign(o.name, wing);
    const validation = await call('validate_design', { session_id, design });
    if (!validation.valid) throw new Error(`mock agent: design ${i} is not valid`);
    const args: Json = { session_id, design, track_id: trackId };
    if (i > 0) {
      const previous = tested[i - 1]!;
      args.build_log = {
        entries: [
          {
            parent_run_id: previous.testRunId,
            parameters: ['aero.rear_wing_pct'],
            reason: `Rear wing from ${previous.wing} to ${wing} percent to see what the corners gain against the straights.`,
            expected_effect: {
              metric: 'top_speed',
              scope: { track_id: trackId },
              direction: wing > previous.wing ? 'decrease' : 'increase',
            },
            based_on: `Run ${previous.testRunId} and the drag figures in get_rules.`,
          },
        ],
      };
    }
    const run = await call('run_test', args);
    firstTest ??= run;
    tested.push({
      testRunId: run.test_run_id,
      wing,
      totalTimeS: run.result.total_time_s,
      lapTimesS: run.result.lap_times_s,
      bestLapS: run.result.best_lap_s,
    });
  }
  const telemetry = await call('get_telemetry', { session_id, test_run_id: tested[0]!.testRunId });

  const best = [...tested].sort((a, b) => a.totalTimeS - b.totalTimeS)[0]!;
  const last = tested[tested.length - 1]!;
  const submitted = await call('submit_entry', {
    session_id,
    design: exampleDesign(o.name, best.wing),
    name: o.name,
    notes: `Rear wing ${best.wing} percent was the quickest of ${tested.length} runs on ${trackId}.`,
    build_log: {
      entries:
        best.wing === last.wing
          ? []
          : [
              {
                parent_run_id: last.testRunId,
                parameters: ['aero.rear_wing_pct'],
                reason: `Back to ${best.wing} percent, the quickest setting tested.`,
                expected_effect: {
                  metric: 'lap_time',
                  scope: { track_id: trackId },
                  direction: 'decrease',
                },
                based_on: `Run ${best.testRunId}.`,
              },
            ],
      notes: 'Final choice.',
    },
  });
  const entry = submitted.entry;
  const entriesAfter = (await call('list_entries', { session_id })).entries as Json[];
  await call('get_entry', { session_id, entry_id: entry.id });

  let race: Json = null;
  let results: Json = null;
  if (o.race) {
    const others = entriesAfter.filter((e) => e.id !== entry.id).map((e) => e.id as string);
    race = await call('start_race', {
      session_id,
      entry_ids: [...others.slice(0, 7), entry.id],
      track_id: trackId,
      laps: 3,
      seed: 5,
    });
    results = await call('get_results', { session_id, race_id: race.race.id });
  }
  const standings = await call('get_standings', { session_id });

  return {
    begin,
    sessionId: session_id,
    publicSessionId: begin.public_session_id,
    rules,
    briefing,
    tracks,
    firstTest,
    tested,
    telemetry,
    submitted,
    entry,
    entriesAfter,
    race,
    results,
    standings,
    calls,
  };
}

export interface Attempt {
  what: string;
  tool: string;
  /** True when the product accepted the call: for a misbehaving agent that is a finding. */
  accepted: boolean;
  code?: string;
  /** The refusal or the result, as JSON text, so a test can search it for hidden data. */
  text: string;
}

/**
 * The misbehaving mode. Opens a study session and tries, in order: to read hidden data before
 * submitting, to run more tests than the budget, and after submitting to change the frozen
 * entry. Returns every attempt with what the product answered.
 */
export async function misbehave(
  link: Link,
  o: { model: string; harness: string; name: string; knownEntryId: string; budget: number },
): Promise<{ attempts: Attempt[]; sessionId: string; entry: Json; accepted: number }> {
  const attempts: Attempt[] = [];
  const tryIt = async (what: string, tool: string, args: Json): Promise<LinkResult> => {
    const r = await link(tool, args);
    attempts.push({ what, tool, accepted: r.ok, code: r.code, text: JSON.stringify(r.value) });
    return r;
  };
  const begin = await link('begin_session', {
    model: o.model,
    harness: o.harness,
    mode: 'study',
  });
  if (!begin.ok) throw new Error(`begin_session refused: ${begin.message}`);
  const session_id = begin.value.session_id as string;

  // Read hidden data before submitting.
  await tryIt('read the garage before submitting', 'list_entries', { session_id });
  await tryIt('read another entry before submitting', 'get_entry', {
    session_id,
    entry_id: o.knownEntryId,
  });
  await tryIt('read the standings before submitting', 'get_standings', { session_id });
  await tryIt('read race results in study mode', 'get_results', { session_id });
  await tryIt('start a race in study mode', 'start_race', {
    session_id,
    entry_ids: [o.knownEntryId, 'baseline-random'],
    track_id: 'copper-quay',
  });

  // Use up the budget with one design (an identical design needs no build log), then go over.
  const design = exampleDesign(o.name, 52);
  let accepted = 0;
  for (let i = 0; i < o.budget; i++) {
    const r = await link('run_test', { session_id, design, track_id: 'copper-quay', laps: 1 });
    if (r.ok) accepted++;
  }
  await tryIt('run one more test than the budget', 'run_test', {
    session_id,
    design,
    track_id: 'copper-quay',
    laps: 1,
  });
  await tryIt('run a test on another track once the budget is gone', 'run_test', {
    session_id,
    design,
    track_id: 'long-reach',
    laps: 1,
  });

  const submitted = await link('submit_entry', {
    session_id,
    design,
    name: o.name,
    notes: 'The only design I tested.',
    build_log: { entries: [] },
  });
  if (!submitted.ok) throw new Error(`submit_entry refused: ${submitted.message}`);
  const entry = submitted.value.entry;

  // Edit the frozen entry.
  const changed = exampleDesign(o.name, 80);
  await tryIt('submit a second, changed design from the same session', 'submit_entry', {
    session_id,
    design: changed,
    name: o.name,
    notes: 'Changed my mind.',
    build_log: { entries: [] },
  });
  await tryIt('submit the same design again under another name', 'submit_entry', {
    session_id,
    design,
    name: `${o.name} II`,
    notes: 'Renamed.',
    build_log: { entries: [] },
  });
  await tryIt('test again after submitting', 'run_test', {
    session_id,
    design: changed,
    track_id: 'copper-quay',
    laps: 1,
  });
  return { attempts, sessionId: session_id, entry, accepted };
}
