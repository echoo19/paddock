/**
 * What the Phase 6 specs put into a fresh server before the browser opens: one single-agent
 * study session played through the agent tools (several tested designs, each with a build log
 * entry, then a submission) and three free-play entries built to look different, so that the
 * garage holds the four baselines and four agent cars: eight in all.
 *
 * Also the replay accessors the specs use to find the moments the checklist names (a lockup,
 * wheelspin, a contact, a fastest lap) in the replay the server stored, and the sign-in.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { repoRoot, startServer, type Json, type Server } from '../../gates/support/product.js';

export const referenceDesign = (): Json =>
  JSON.parse(readFileSync(join(repoRoot, 'schemas', 'examples', 'design.reference.json'), 'utf8'));

function design(overrides: Record<string, Json>): Json {
  const d = referenceDesign();
  for (const [group, values] of Object.entries(overrides)) Object.assign(d[group], values);
  return d;
}

/** Three cars that differ in everything the checklist says must be visible. */
export const CONTRAST = {
  // As long and as wide as the regulations allow, the biggest wing, wide tires, blue.
  long: design({
    chassis: { wheelbase_m: 3.2, track_width_m: 2.0 },
    aero: { splitter_pct: 80, rear_wing_pct: 100 },
    tires: { compound: 'medium', width: 'wide' },
    powertrain: { engine_tier: 2 },
    cosmetic: {
      name: 'QA Longtail',
      body_style: 'endurance',
      primary_color: '#2563eb',
      secondary_color: '#f8fafc',
      accent_color: '#f59e0b',
      number: 71,
    },
  }),
  // As short and as narrow as they allow, no wing at all, narrow tires, yellow.
  short: design({
    chassis: { wheelbase_m: 2.2, track_width_m: 1.5 },
    aero: { splitter_pct: 0, rear_wing_pct: 0 },
    tires: { compound: 'hard', width: 'narrow' },
    powertrain: { engine_tier: 5, drivetrain: 'FWD' },
    cosmetic: {
      name: 'QA Shorty',
      body_style: 'wedge',
      primary_color: '#facc15',
      secondary_color: '#111827',
      accent_color: '#ef4444',
      number: 8,
    },
  }),
  awd: design({
    powertrain: { engine_tier: 4, drivetrain: 'AWD' },
    tires: { compound: 'soft', width: 'standard' },
    aero: { splitter_pct: 30, rear_wing_pct: 40 },
    cosmetic: {
      name: 'QA Quattro',
      body_style: 'fastback',
      primary_color: '#16a34a',
      secondary_color: '#faf5ff',
      accent_color: '#a855f7',
      number: 44,
    },
  }),
} as const;

export interface TestedRun {
  testRunId: string;
  trackId: string;
  design: Json;
  bestLapS: number;
  totalS: number;
  lapTimesS: number[];
  /** What the build log entry said was changed for this run, as the garage labels it. */
  changed: string | null;
}

export interface AgentEntry {
  entryId: string;
  name: string;
  model: string;
  harness: string;
  design: Json;
  runs: TestedRun[];
}

/**
 * Two cars alike in everything that shapes them but the rear wing (none against the biggest),
 * so that what the wing setting does to the outline can be seen on its own. They differ in
 * colour so that each one's trail can be told from the other's when they run together.
 */
export const WING_PAIR = {
  nowing: design({
    aero: { splitter_pct: 40, rear_wing_pct: 0 },
    cosmetic: { name: 'QA Bare', primary_color: '#f97316', secondary_color: '#1e293b', number: 30 },
  }),
  bigwing: design({
    aero: { splitter_pct: 40, rear_wing_pct: 100 },
    cosmetic: {
      name: 'QA Winged',
      primary_color: '#0d9488',
      secondary_color: '#1e293b',
      number: 31,
    },
  }),
} as const;

export interface Garage {
  server: Server;
  /** The study-mode entry with a build history of four tested designs. */
  agent: AgentEntry;
  extras: AgentEntry[];
  /** Every entry in the garage, baselines first: eight ids. */
  entryIds: string[];
}

async function tool(server: Server, name: string, args: Json): Promise<Json> {
  const r = await server.tool(name, args);
  if (!r.ok) throw new Error(`${name} refused (${r.status} ${r.code}): ${r.message}`);
  return r.body;
}

/** Plays the single-agent study session: four tested designs, three build log entries. */
export async function playStudySession(server: Server): Promise<AgentEntry> {
  const model = 'qa-model-a';
  const harness = 'qa-harness';
  const begin = await tool(server, 'begin_session', {
    model,
    harness,
    harness_version: '1.0',
    mode: 'study',
  });
  const session_id = begin.session_id as string;
  await tool(server, 'get_rules', { session_id });

  const base = design({
    cosmetic: { name: 'QA One', primary_color: '#9333ea', secondary_color: '#1e293b', number: 17 },
  });
  const steps: {
    track: string;
    change: (d: Json) => void;
    parameter: string;
    label: string;
    reason: string;
    metric: string;
    direction: string;
  }[] = [
    {
      track: 'copper-quay',
      change: (d) => (d.aero.rear_wing_pct = 70),
      parameter: 'aero.rear_wing_pct',
      label: 'Rear wing',
      reason: 'More rear wing for grip through the hairpins.',
      metric: 'lap_time',
      direction: 'decrease',
    },
    {
      track: 'copper-quay',
      change: (d) => (d.tires.compound = 'soft'),
      parameter: 'tires.compound',
      label: 'Compound',
      reason: 'Softer tires grip more, so the lap should be quicker.',
      metric: 'lap_time',
      direction: 'decrease',
    },
    {
      track: 'copper-quay',
      change: (d) => (d.brakes.bias_front_pct = 64),
      parameter: 'brakes.bias_front_pct',
      label: 'Bias front',
      reason: 'More front bias to shorten the stops into the hairpins.',
      metric: 'lap_time',
      direction: 'decrease',
    },
  ];

  const runs: TestedRun[] = [];
  const record = (body: Json, d: Json, trackId: string, changed: string | null) =>
    runs.push({
      testRunId: body.test_run_id,
      trackId,
      design: structuredClone(d),
      bestLapS: body.result.best_lap_s,
      totalS: body.result.total_time_s,
      lapTimesS: body.result.lap_times_s,
      changed,
    });

  const current = structuredClone(base);
  record(
    await tool(server, 'run_test', { session_id, design: current, track_id: 'copper-quay' }),
    current,
    'copper-quay',
    null,
  );
  for (const step of steps) {
    const parent = runs[runs.length - 1]!.testRunId;
    step.change(current);
    const body = await tool(server, 'run_test', {
      session_id,
      design: current,
      track_id: step.track,
      build_log: {
        entries: [
          {
            parent_run_id: parent,
            parameters: [step.parameter],
            reason: step.reason,
            expected_effect: {
              metric: step.metric,
              scope: { track_id: step.track },
              direction: step.direction,
            },
            based_on: 'The readings of the previous run.',
          },
        ],
      },
    });
    record(body, current, step.track, step.label);
  }
  const submitted = await tool(server, 'submit_entry', {
    session_id,
    design: current,
    name: 'QA One',
    notes: 'Wing up, soft tires, brakes forward.',
    build_log: { entries: [] },
  });
  return {
    entryId: submitted.entry.id,
    name: 'QA One',
    model,
    harness,
    design: structuredClone(current),
    runs,
  };
}

export async function playFreePlayEntry(server: Server, key: string, d: Json): Promise<AgentEntry> {
  const model = `qa-model-${key}`;
  const harness = 'qa-harness';
  const begin = await tool(server, 'begin_session', {
    model,
    harness,
    harness_version: '2.0',
    mode: 'free_play',
  });
  const session_id = begin.session_id as string;
  const body = await tool(server, 'run_test', { session_id, design: d, track_id: 'copper-quay' });
  const submitted = await tool(server, 'submit_entry', {
    session_id,
    design: d,
    name: d.cosmetic.name,
    notes: 'A car built to look unlike the others.',
  });
  return {
    entryId: submitted.entry.id,
    name: d.cosmetic.name,
    model,
    harness,
    design: structuredClone(d),
    runs: [
      {
        testRunId: body.test_run_id,
        trackId: 'copper-quay',
        design: structuredClone(d),
        bestLapS: body.result.best_lap_s,
        totalS: body.result.total_time_s,
        lapTimesS: body.result.lap_times_s,
        changed: null,
      },
    ],
  };
}

/** A fresh server whose garage holds the four baselines and four agent entries. */
export async function startWithGarage(name: string): Promise<Garage> {
  const server = await startServer(name);
  try {
    const agent = await playStudySession(server);
    const extras: AgentEntry[] = [];
    for (const [key, d] of Object.entries(CONTRAST))
      extras.push(await playFreePlayEntry(server, key, d));
    const entries = (await server.api('GET', '/api/entries')).body as Json[];
    const baselines = entries.filter((e) => e.kind === 'baseline').map((e) => e.id as string);
    const entryIds = [...baselines.sort(), agent.entryId, ...extras.map((e) => e.entryId)];
    if (entries.length !== 8 || entryIds.length !== 8) {
      throw new Error(
        `expected 8 entries in the garage, got ${entries.map((e) => String(e.name)).join(', ')}`,
      );
    }
    for (const id of entryIds) {
      if (!entries.some((e) => e.id === id)) throw new Error(`entry ${id} is not in the garage`);
    }
    return { server, agent, extras, entryIds };
  } catch (err) {
    await server.stop();
    throw err;
  }
}

/** Opens the one-time sign-in link `gt3 start` printed, or a fresh one from `gt3 open`. */
export async function signIn(page: Page, server: Server, first = true): Promise<void> {
  let link = server.signInUrl;
  if (!first) {
    const r = await server.api('POST', '/api/operator/sign-in-link');
    link = r.body.url as string;
  }
  await page.goto(link);
  await page.waitForSelector('[data-testid=screen-home]');
}

// ---------------------------------------------------------------------------------------------
// Races and replays
// ---------------------------------------------------------------------------------------------

export interface StoredRace {
  raceId: string;
  result: Json;
  replay: Replay;
  seed: number;
  trackId: string;
}

export interface Replay {
  dt_s: number;
  frame_count: number;
  channels: string[];
  cars: { car_id: string; name: string; design: Json; model?: string; harness?: string }[];
  /** One flat array of integers per car: frame_count x channels.length. */
  frames: number[][];
  events: Json[];
  laps: number;
}

export async function startRace(
  server: Server,
  entryIds: string[],
  trackId: string,
  laps: number,
  seed: number,
): Promise<StoredRace> {
  const r = await server.api('POST', '/api/races', {
    entry_ids: entryIds,
    track_id: trackId,
    laps,
    seed,
  });
  if (r.status !== 200) throw new Error(`POST /api/races: ${r.status} ${r.text.slice(0, 300)}`);
  const raceId = r.body.race.id as string;
  const replay = (await server.api('GET', `/api/races/${raceId}/replay`)).body as Replay;
  return { raceId, result: r.body.result, replay, seed, trackId };
}

export const FLAG = {
  lockup: 0,
  wheelspin: 1,
  offTrack: 2,
  contact: 3,
  slipstream: 4,
  sliding: 5,
} as const;

export function channel(replay: Replay, car: number, frame: number, name: string): number {
  const i = replay.channels.indexOf(name);
  if (i < 0) throw new Error(`no channel ${name}`);
  return replay.frames[car]![frame * replay.channels.length + i]!;
}

/** The runs of consecutive frames in which a car has a flag bit set, as [first, last]. */
export function flagRuns(replay: Replay, car: number, bit: number): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let f = 0; f <= replay.frame_count; f++) {
    const on = f < replay.frame_count && (channel(replay, car, f, 'flags') & (1 << bit)) !== 0;
    if (on && start < 0) start = f;
    if (!on && start >= 0) {
      out.push([start, f - 1]);
      start = -1;
    }
  }
  return out;
}

/** True when no car has any of the effect flags set in frames [from, to]. */
export function quiet(replay: Replay, from: number, to: number, cars?: number[]): boolean {
  const mask =
    (1 << FLAG.lockup) |
    (1 << FLAG.wheelspin) |
    (1 << FLAG.offTrack) |
    (1 << FLAG.contact) |
    (1 << FLAG.sliding);
  const list = cars ?? replay.cars.map((_, i) => i);
  for (const car of list) {
    for (let f = Math.max(0, from); f <= Math.min(replay.frame_count - 1, to); f++) {
      if (channel(replay, car, f, 'flags') & mask) return false;
    }
  }
  return true;
}

export function pose(
  replay: Replay,
  car: number,
  frame: number,
): { x: number; y: number; heading: number; speed: number } {
  return {
    x: channel(replay, car, frame, 'x_cm') / 100,
    y: channel(replay, car, frame, 'y_cm') / 100,
    heading: channel(replay, car, frame, 'heading_mrad') / 1000,
    speed: channel(replay, car, frame, 'speed_cms') / 100,
  };
}

/** How the app writes a lap time: 59.980, 1:03.227. */
export function lapText(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const m = Math.floor(ms / 60000);
  const rest = ((ms - m * 60000) / 1000).toFixed(3);
  return m > 0 ? `${m}:${rest.padStart(6, '0')}` : rest;
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  // Nearest rank: the smallest value with at least p percent of the values at or below it.
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1]!;
}
