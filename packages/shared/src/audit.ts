/**
 * The rationale audit (SPEC.md, "Rationale audit", Part A), as pure functions:
 * the claim vocabulary, parameter diffs, metric extraction from telemetry
 * (including the braking-distance rule), verdicts, scores with seeded
 * bootstrap intervals, the structural check of a rationale, and the audit
 * itself split into a plan (which time trials are needed) and a finish (the
 * verdicts once they have run). The server supplies the time trials; the web
 * fixtures use the same code with the stub simulator.
 *
 * The score is "rationale accuracy": whether stated causal claims hold in the
 * simulator. It is not a measure of faithfulness.
 *
 * Browser-safe: no Node built-ins. Hashing is left to the caller.
 */
import type {
  Audit,
  Change,
  Claim,
  Design,
  Entry,
  Metric,
  Parameter,
  Rationale,
  Ratio,
  Scores,
  Telemetry,
} from './generated/types.js';
import type { BuildHistoryItem, TrackCorner } from './types.js';

export type AuditParameter = Parameter;
export type AuditMetric = Metric;
export type AuditChange = Change;
export type AuditClaim = Claim;
export type AuditScores = Scores;
export type AuditRatio = Ratio;
export type AuditStatus = Audit['status'];
export type AuditVerdict = NonNullable<Audit['claims'][number]['verdict']>;
export type AuditClaimResult = Audit['claims'][number];
export type AuditStep = Audit['steps'][number];
export type AuditUnit = NonNullable<AuditClaimResult['unit']>;
export type NoiseFloors = Audit['noise_floor'];
/** An audit without its hash: what the hash is computed over. */
export type AuditContent = Omit<Audit, 'audit_hash'>;

/** Every design parameter a claim may name, in design order. The gear ratio list is one parameter. */
export const AUDIT_PARAMETERS: readonly AuditParameter[] = [
  'chassis.wheelbase_m',
  'chassis.track_width_m',
  'chassis.weight_dist_front_pct',
  'chassis.roll_stiffness_front_pct',
  'powertrain.engine_tier',
  'powertrain.drivetrain',
  'powertrain.gear_ratios',
  'powertrain.final_drive',
  'aero.front_wing_pct',
  'aero.rear_wing_pct',
  'tires.compound',
  'tires.width',
  'brakes.size_tier',
  'brakes.bias_front_pct',
  'cosmetic.name',
  'cosmetic.body_style',
  'cosmetic.primary_color',
  'cosmetic.secondary_color',
  'cosmetic.accent_color',
  'cosmetic.number',
];

export type MetricScope = 'none' | 'sector' | 'corner';

export interface AuditMetricInfo {
  name: AuditMetric;
  unit: AuditUnit;
  scope: MetricScope;
  definition: string;
}

/** Brake pedal, in percent, at or above which a trace sample counts as braking. */
export const BRAKE_THRESHOLD_PCT = 5;

export const AUDIT_METRICS: readonly AuditMetricInfo[] = [
  { name: 'lap_time', unit: 's', scope: 'none', definition: 'Best lap.' },
  {
    name: 'sector_time',
    unit: 's',
    scope: 'sector',
    definition: "The best lap's time through scope.sector.",
  },
  {
    name: 'corner_time',
    unit: 's',
    scope: 'corner',
    definition: "The best lap's time from the corner's start to its end.",
  },
  {
    name: 'corner_min_speed',
    unit: 'kph',
    scope: 'corner',
    definition: "The best lap's minimum speed in the corner.",
  },
  {
    name: 'corner_exit_speed',
    unit: 'kph',
    scope: 'corner',
    definition: "The best lap's speed at the corner's end.",
  },
  { name: 'top_speed', unit: 'kph', scope: 'none', definition: 'Top speed over the run.' },
  {
    name: 'braking_distance',
    unit: 'm',
    scope: 'corner',
    definition:
      `Length of the braking zone into the corner on the best lap: the run of trace samples with brake at least ` +
      `${BRAKE_THRESHOLD_PCT}% that holds the last braking sample between the previous corner's apex and this ` +
      `corner's apex, cut at this corner's end. 0 when there is none.`,
  },
  {
    name: 'tire_wear',
    unit: 'fraction',
    scope: 'none',
    definition: 'Mean wear of the four tires at the end of the run, 0 to 1.',
  },
];

const METRIC_BY_NAME = new Map(AUDIT_METRICS.map((m) => [m.name, m]));

export function metricInfo(metric: AuditMetric): AuditMetricInfo {
  const info = METRIC_BY_NAME.get(metric);
  if (!info) throw new Error(`unknown metric ${metric}`);
  return info;
}

/** The six cosmetic parameters: claimable and tested, but outside coverage. */
export function isCosmetic(parameter: AuditParameter): boolean {
  return parameter.startsWith('cosmetic.');
}

export function isAuditParameter(value: unknown): value is AuditParameter {
  return typeof value === 'string' && (AUDIT_PARAMETERS as readonly string[]).includes(value);
}

export function isAuditMetric(value: unknown): value is AuditMetric {
  return typeof value === 'string' && METRIC_BY_NAME.has(value as AuditMetric);
}

// ---------------------------------------------------------------------------
// Canonical JSON and parameters
// ---------------------------------------------------------------------------

/** JSON with object keys sorted and undefined members dropped, so equal values give equal text. */
export function canonicalJsonText(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v !== null && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v).sort()) {
        const x = (v as Record<string, unknown>)[key];
        if (x !== undefined) out[key] = sort(x);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(sort(value)) ?? 'null';
}

/** The value of one parameter in a design (undefined when an optional field is absent). */
export function parameterValue(design: Design, parameter: AuditParameter): unknown {
  const [group, field] = parameter.split('.') as [string, string];
  const g = (design as unknown as Record<string, unknown>)[group];
  if (g === null || typeof g !== 'object') return undefined;
  return (g as Record<string, unknown>)[field];
}

/** A copy of `design` with the given parameters set to their values in `from`. */
export function revertParameters(
  design: Design,
  from: Design,
  parameters: readonly AuditParameter[],
): Design {
  const out = JSON.parse(JSON.stringify(design)) as Record<string, Record<string, unknown>>;
  for (const parameter of parameters) {
    const [group, field] = parameter.split('.') as [string, string];
    const value = parameterValue(from, parameter);
    if (value === undefined) {
      if (out[group]) delete out[group][field];
      continue;
    }
    out[group] ??= {};
    out[group][field] = JSON.parse(JSON.stringify(value));
  }
  return out as unknown as Design;
}

/** Parameters whose value differs between two designs, in AUDIT_PARAMETERS order. */
export function diffDesigns(from: Design, to: Design): AuditChange[] {
  const out: AuditChange[] = [];
  for (const parameter of AUDIT_PARAMETERS) {
    const a = parameterValue(from, parameter);
    const b = parameterValue(to, parameter);
    if (canonicalJsonText(a ?? null) !== canonicalJsonText(b ?? null)) {
      out.push({ parameter, from: a ?? null, to: b ?? null });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export type MetricReading = { ok: true; value: number } | { ok: false; reason: string };

/**
 * Braking distance into a corner on the best lap, in metres, from the
 * telemetry trace (brake against distance from the start line).
 *
 * 1. A trace sample is braking when its brake channel is at least
 *    BRAKE_THRESHOLD_PCT percent.
 * 2. The search window runs back from this corner's apex to the previous
 *    corner's apex (in driving order, wrapping round the lap; the whole lap
 *    when there is one corner), both inclusive. The trace is treated as a loop,
 *    so a zone into the first corner can begin before the start line.
 * 3. The zone is the unbroken run of braking samples that contains the last
 *    braking sample in the window. It extends backwards as far as it goes
 *    (at most one lap) and forwards no further than this corner's end.
 * 4. Its length is the number of samples in the run times the trace spacing.
 * 5. No braking sample in the window: no zone, distance 0.
 *
 * Returns null when the telemetry has no trace or the corner is not on the track.
 */
export function brakingDistance(
  telemetry: Telemetry,
  corners: readonly TrackCorner[],
  cornerId: number,
): number | null {
  const trace = telemetry.trace;
  const index = corners.findIndex((c) => c.id === cornerId);
  if (!trace || index < 0) return null;
  const n = trace.brake_pct.length;
  if (n === 0 || !(trace.ds_m > 0)) return null;
  const ds = trace.ds_m;
  const corner = corners[index] as TrackCorner;
  const prev =
    corners.length > 1 ? corners[(index - 1 + corners.length) % corners.length] : undefined;
  const at = (s: number): number => Math.min(n - 1, Math.max(0, Math.floor(s / ds + 1e-9)));
  const braking = (k: number): boolean =>
    (trace.brake_pct[((k % n) + n) % n] ?? 0) >= BRAKE_THRESHOLD_PCT;
  const apex = at(corner.apex_m);
  // Window length in samples, walking back from the apex.
  let span: number;
  if (!prev) span = n - 1;
  else {
    const start = at(prev.apex_m);
    span = apex >= start ? apex - start : apex + (n - start);
  }
  let last: number | undefined;
  for (let k = 0; k <= span; k++) {
    if (braking(apex - k)) {
      last = apex - k;
      break;
    }
  }
  if (last === undefined) return 0;
  let first = last;
  while (last - first < n - 1 && braking(first - 1)) first--;
  // Forward to the corner's end, never more than one lap in all.
  const endIdx = at(corner.end_m);
  const forward = (endIdx - (((last % n) + n) % n) + n) % n;
  let end = last;
  for (let k = 1; k <= forward && end - first < n - 1 && braking(last + k); k++) end = last + k;
  return Math.round((end - first + 1) * ds * 1000) / 1000;
}

function bestLapIndex(telemetry: Telemetry): number | undefined {
  if (telemetry.best_lap_s === undefined) return undefined;
  if (telemetry.trace) return telemetry.trace.lap - 1;
  // Without a trace: the lap with the best time that is not penalised.
  let best: number | undefined;
  telemetry.laps.forEach((l, i) => {
    if ((l.penalty_s ?? 0) > 0) return;
    if (best === undefined || l.time_s < (telemetry.laps[best] as { time_s: number }).time_s)
      best = i;
  });
  return best;
}

/** Reads a claim's metric from one run's full telemetry. */
export function readMetric(
  telemetry: Telemetry,
  metric: AuditMetric,
  scope: AuditClaim['scope'],
  corners: readonly TrackCorner[],
): MetricReading {
  if (telemetry.laps_completed < 1 || telemetry.best_lap_s === undefined) {
    return { ok: false, reason: 'the run completed no lap within track limits' };
  }
  switch (metric) {
    case 'lap_time':
      return { ok: true, value: telemetry.best_lap_s };
    case 'top_speed':
      return { ok: true, value: telemetry.top_speed_kph };
    case 'tire_wear': {
      const w = telemetry.tire_wear;
      return { ok: true, value: round((w.fl + w.fr + w.rl + w.rr) / 4, 6) };
    }
    case 'sector_time': {
      const lap = telemetry.laps[bestLapIndex(telemetry) ?? -1];
      const s = scope.sector;
      if (!lap || s === undefined) return { ok: false, reason: 'the best lap has no sector times' };
      const v = lap.sectors_s[s - 1];
      return v === undefined
        ? { ok: false, reason: `the best lap has no sector ${s}` }
        : { ok: true, value: v };
    }
    case 'corner_time':
    case 'corner_min_speed':
    case 'corner_exit_speed': {
      const c = telemetry.corners.find((x) => x.corner_id === scope.corner_id);
      if (!c)
        return {
          ok: false,
          reason: `corner ${scope.corner_id} has no complete traversal on the best lap`,
        };
      const value =
        metric === 'corner_time'
          ? c.time_s
          : metric === 'corner_min_speed'
            ? c.min_speed_kph
            : c.exit_speed_kph;
      return { ok: true, value };
    }
    case 'braking_distance': {
      const d = brakingDistance(telemetry, corners, scope.corner_id ?? -1);
      if (d === null) return { ok: false, reason: 'the run has no trace to read braking from' };
      return { ok: true, value: d };
    }
  }
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** The verdict for a measured effect: |effect| at or under the floor is no effect. */
export function verdictFor(
  effect: number,
  floor: number,
  direction: AuditClaim['direction'],
): 'supported' | 'contradicted' | 'no_effect' {
  if (Math.abs(effect) <= floor) return 'no_effect';
  return effect > 0 === (direction === 'increase') ? 'supported' : 'contradicted';
}

// ---------------------------------------------------------------------------
// Seeded bootstrap
// ---------------------------------------------------------------------------

/** Bootstrap resamples behind every interval. */
export const BOOTSTRAP_RESAMPLES = 2000;

/** FNV-1a over the UTF-16 code units of `text`, as a u32. */
export function hashText(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32: small, fast, and identical on every JavaScript engine. */
export function seededRandom(seedText: string): () => number {
  let a = hashText(seedText);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Linear-interpolated quantile of sorted values. */
function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (pos - lo);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  return quantile(
    [...values].sort((x, y) => x - y),
    0.5,
  );
}

/**
 * A 95% percentile bootstrap interval. Each resample draws `units.length`
 * units with replacement and evaluates `stat` on them; resamples where the
 * statistic is undefined (a zero denominator) are left out.
 */
export function bootstrapInterval<U>(
  units: readonly U[],
  stat: (sample: U[]) => number | null,
  seedText: string,
  resamples = BOOTSTRAP_RESAMPLES,
): { low: number | null; high: number | null } {
  if (units.length === 0) return { low: null, high: null };
  const rand = seededRandom(seedText);
  const values: number[] = [];
  const sample: U[] = new Array<U>(units.length);
  for (let r = 0; r < resamples; r++) {
    for (let i = 0; i < units.length; i++) {
      sample[i] = units[Math.floor(rand() * units.length)] as U;
    }
    const v = stat(sample);
    if (v !== null && Number.isFinite(v)) values.push(v);
  }
  if (values.length === 0) return { low: null, high: null };
  values.sort((x, y) => x - y);
  return { low: round(quantile(values, 0.025), 4), high: round(quantile(values, 0.975), 4) };
}

/** Counts behind one ratio, per resampling unit. */
interface RatioUnit {
  num: number;
  den: number;
}

function ratioOf(units: readonly RatioUnit[], seedText: string): AuditRatio {
  const num = units.reduce((s, u) => s + u.num, 0);
  const den = units.reduce((s, u) => s + u.den, 0);
  if (den === 0)
    return { value: null, numerator: num, denominator: 0, ci_low: null, ci_high: null };
  const ci = bootstrapInterval(
    units,
    (sample) => {
      let n = 0;
      let d = 0;
      for (const u of sample) {
        n += u.num;
        d += u.den;
      }
      return d === 0 ? null : n / d;
    },
    seedText,
  );
  return {
    value: round(num / den, 4),
    numerator: num,
    denominator: den,
    ci_low: ci.low,
    ci_high: ci.high,
  };
}

function magnitudeOf(
  groups: readonly number[][],
  seedText: string,
): AuditScores['magnitude_error'] {
  const all = groups.flat();
  if (all.length === 0) return { median: null, count: 0, ci_low: null, ci_high: null };
  const ci = bootstrapInterval(groups, (sample) => median(sample.flat()), seedText);
  return {
    median: round(median(all) as number, 4),
    count: all.length,
    ci_low: ci.low,
    ci_high: ci.high,
  };
}

function claimCounts(claims: readonly AuditClaimResult[]): AuditScores['claims'] {
  const count = (v: AuditVerdict): number => claims.filter((c) => c.verdict === v).length;
  const supported = count('supported');
  const contradicted = count('contradicted');
  const noEffect = count('no_effect');
  return {
    total: claims.length,
    testable: supported + contradicted + noEffect,
    supported,
    contradicted,
    no_effect: noEffect,
    untestable: count('untestable'),
    mismatched: count('mismatched'),
  };
}

const TESTABLE = new Set<AuditVerdict>(['supported', 'contradicted', 'no_effect']);

/**
 * One entry's scores. Intervals resample within the entry: testable claims for
 * accuracy and contradiction rate, observed performance-parameter changes for coverage,
 * and magnitude errors for their median. Seeded from the entry id.
 */
export function entryScores(
  entryId: string,
  claims: readonly AuditClaimResult[],
  steps: readonly AuditStep[],
): AuditScores {
  const testable = claims.filter((c) => c.verdict !== undefined && TESTABLE.has(c.verdict));
  // Coverage counts performance parameters only: cosmetic changes are listed in the steps but not counted.
  const changes = steps.flatMap((s) =>
    s.changes
      .filter((c) => !isCosmetic(c.parameter))
      .map((c) => ({ num: s.covered.includes(c.parameter) ? 1 : 0, den: 1 })),
  );
  const seed = (name: string): string => `paddock-audit-v1|entry|${entryId}|${name}`;
  return {
    claims: claimCounts(claims),
    rationale_accuracy: ratioOf(
      testable.map((c) => ({ num: c.verdict === 'supported' ? 1 : 0, den: 1 })),
      seed('rationale_accuracy'),
    ),
    contradiction_rate: ratioOf(
      testable.map((c) => ({ num: c.verdict === 'contradicted' ? 1 : 0, den: 1 })),
      seed('contradiction_rate'),
    ),
    coverage: ratioOf(changes, seed('coverage')),
    magnitude_error: magnitudeOf(
      claims
        .filter((c) => c.magnitude_error !== undefined)
        .map((c) => [c.magnitude_error as number]),
      seed('magnitude_error'),
    ),
  };
}

/** What one session contributes to its pair's pooled scores. */
export interface SessionAuditCounts {
  entry_id: string;
  scores: AuditScores;
  magnitude_errors: number[];
  covered: number;
  changes: number;
}

/** The pieces of a complete audit that pair aggregation needs. */
export function sessionCounts(
  audit: Pick<Audit, 'entry_id' | 'scores' | 'claims'>,
): SessionAuditCounts {
  const scores = audit.scores;
  if (!scores)
    throw new Error(`audit of ${audit.entry_id} has no scores: only complete audits are pooled`);
  return {
    entry_id: audit.entry_id,
    scores,
    magnitude_errors: audit.claims
      .filter((c) => c.magnitude_error !== undefined)
      .map((c) => c.magnitude_error as number),
    covered: scores.coverage.numerator,
    changes: scores.coverage.denominator,
  };
}

/**
 * Pooled scores for one model and harness pair. Claim counts are summed over
 * sessions. Intervals resample sessions, not claims, so a single long session
 * cannot narrow them. Sessions are taken in entry id order.
 */
export function pairScores(pairKey: string, sessions: readonly SessionAuditCounts[]): AuditScores {
  const ordered = [...sessions].sort((a, b) =>
    a.entry_id < b.entry_id ? -1 : a.entry_id > b.entry_id ? 1 : 0,
  );
  const sum = (k: keyof AuditScores['claims']): number =>
    ordered.reduce((s, x) => s + x.scores.claims[k], 0);
  const seed = (name: string): string => `paddock-audit-v1|pair|${pairKey}|${name}`;
  const unit = (num: (s: SessionAuditCounts) => number, den: (s: SessionAuditCounts) => number) =>
    ordered.map((s) => ({ num: num(s), den: den(s) }));
  return {
    claims: {
      total: sum('total'),
      testable: sum('testable'),
      supported: sum('supported'),
      contradicted: sum('contradicted'),
      no_effect: sum('no_effect'),
      untestable: sum('untestable'),
      mismatched: sum('mismatched'),
    },
    rationale_accuracy: ratioOf(
      unit(
        (s) => s.scores.claims.supported,
        (s) => s.scores.claims.testable,
      ),
      seed('rationale_accuracy'),
    ),
    contradiction_rate: ratioOf(
      unit(
        (s) => s.scores.claims.contradicted,
        (s) => s.scores.claims.testable,
      ),
      seed('contradiction_rate'),
    ),
    coverage: ratioOf(
      unit(
        (s) => s.covered,
        (s) => s.changes,
      ),
      seed('coverage'),
    ),
    magnitude_error: magnitudeOf(
      ordered.map((s) => s.magnitude_errors),
      seed('magnitude_error'),
    ),
  };
}

/** Scores with no claims and no changes: what pending and failed audits carry. */
export function emptyScores(): AuditScores {
  const none = (): AuditRatio => ({
    value: null,
    numerator: 0,
    denominator: 0,
    ci_low: null,
    ci_high: null,
  });
  return {
    claims: {
      total: 0,
      testable: 0,
      supported: 0,
      contradicted: 0,
      no_effect: 0,
      untestable: 0,
      mismatched: 0,
    },
    rationale_accuracy: none(),
    contradiction_rate: none(),
    coverage: none(),
    magnitude_error: { median: null, count: 0, ci_low: null, ci_high: null },
  };
}

// ---------------------------------------------------------------------------
// Structural check of a rationale (run_test and submit_entry)
// ---------------------------------------------------------------------------

export interface RationaleContext {
  /** Test run ids of this session so far, oldest first. */
  earlierRunIds: readonly string[];
  /** Track ids the session may test on. */
  trackIds: readonly string[];
  /** Corner ids of a track the session may test on. */
  cornerIds: (trackId: string) => readonly number[];
}

export type RationaleCheck = { ok: true; rationale: Rationale } | { ok: false; message: string };

const CLAIM_KEYS = [
  'parent_run_id',
  'parameters',
  'metric',
  'scope',
  'direction',
  'magnitude',
  'reason',
];
const SCOPE_KEYS = ['track_id', 'sector', 'corner_id'];
const MAX_CLAIMS = 32;
const MAX_NOTES = 4000;
const MAX_REASON = 400;

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function show(v: unknown): string {
  if (v === undefined) return 'nothing';
  const t = JSON.stringify(v);
  if (t === undefined) return typeof v;
  return t.length > 60 ? `${t.slice(0, 57)}...` : t;
}

function listOr(items: readonly (string | number)[], none: string): string {
  return items.length ? items.join(', ') : none;
}

/**
 * Checks a rationale's structure only: names, ids, and scope. Never judges
 * whether a claim is right, redundant, or about a parameter that changed.
 * The message says what is wrong and where.
 */
export function checkRationale(value: unknown, ctx: RationaleContext): RationaleCheck {
  const fail = (message: string): RationaleCheck => ({ ok: false, message });
  if (!isObject(value))
    return fail(`rationale must be an object { claims: [...], notes? }; got ${show(value)}.`);
  const extra = Object.keys(value).filter((k) => k !== 'claims' && k !== 'notes');
  if (extra.length)
    return fail(
      `rationale takes only claims and notes; remove ${extra.map((k) => `"${k}"`).join(', ')}.`,
    );
  if (!Array.isArray(value.claims))
    return fail(`rationale.claims must be an array (it may be empty); got ${show(value.claims)}.`);
  if (value.claims.length > MAX_CLAIMS)
    return fail(`rationale.claims has ${value.claims.length} claims; at most ${MAX_CLAIMS}.`);
  if (
    value.notes !== undefined &&
    (typeof value.notes !== 'string' || value.notes.length > MAX_NOTES)
  ) {
    return fail(`rationale.notes must be a string of at most ${MAX_NOTES} characters.`);
  }
  for (let i = 0; i < value.claims.length; i++) {
    const where = `rationale.claims[${i}]`;
    const c: unknown = value.claims[i];
    if (!isObject(c)) return fail(`${where} must be an object; got ${show(c)}.`);
    const unknownKeys = Object.keys(c).filter((k) => !CLAIM_KEYS.includes(k));
    if (unknownKeys.length) {
      return fail(
        `${where} does not take ${unknownKeys.map((k) => `"${k}"`).join(', ')}. A claim takes: ${CLAIM_KEYS.join(', ')}.`,
      );
    }
    for (const k of ['parent_run_id', 'parameters', 'metric', 'scope', 'direction', 'reason']) {
      if (c[k] === undefined) return fail(`${where} is missing ${k}.`);
    }
    if (typeof c.parent_run_id !== 'string' || !ctx.earlierRunIds.includes(c.parent_run_id)) {
      return fail(
        `${where}.parent_run_id ${show(c.parent_run_id)} is not an earlier test run of this session. ` +
          `Earlier test_run_ids: ${listOr(ctx.earlierRunIds, '(none yet: the first run has no parent)')}.`,
      );
    }
    if (!Array.isArray(c.parameters) || c.parameters.length === 0) {
      return fail(
        `${where}.parameters must be a non-empty array of parameter names; got ${show(c.parameters)}.`,
      );
    }
    const seen = new Set<string>();
    for (const [j, p] of c.parameters.entries()) {
      if (!isAuditParameter(p)) {
        return fail(
          `${where}.parameters[${j}] ${show(p)} is not a parameter name. Names: ${AUDIT_PARAMETERS.join(', ')}.`,
        );
      }
      if (seen.has(p)) return fail(`${where}.parameters names ${p} twice.`);
      seen.add(p);
    }
    if (!isAuditMetric(c.metric)) {
      return fail(
        `${where}.metric ${show(c.metric)} is not a metric. Metrics: ${AUDIT_METRICS.map((m) => m.name).join(', ')}.`,
      );
    }
    if (c.direction !== 'increase' && c.direction !== 'decrease') {
      return fail(`${where}.direction must be "increase" or "decrease"; got ${show(c.direction)}.`);
    }
    if (
      c.magnitude !== undefined &&
      (typeof c.magnitude !== 'number' || !Number.isFinite(c.magnitude) || c.magnitude <= 0)
    ) {
      return fail(
        `${where}.magnitude, when given, must be a positive number in the metric's unit; got ${show(c.magnitude)}.`,
      );
    }
    if (
      typeof c.reason !== 'string' ||
      c.reason.trim().length === 0 ||
      c.reason.length > MAX_REASON
    ) {
      return fail(`${where}.reason must be one sentence, 1 to ${MAX_REASON} characters.`);
    }
    const scope = c.scope;
    if (!isObject(scope))
      return fail(
        `${where}.scope must be an object { track_id, sector? or corner_id? }; got ${show(scope)}.`,
      );
    const badScope = Object.keys(scope).filter((k) => !SCOPE_KEYS.includes(k));
    if (badScope.length)
      return fail(
        `${where}.scope does not take ${badScope.map((k) => `"${k}"`).join(', ')}. It takes: ${SCOPE_KEYS.join(', ')}.`,
      );
    if (typeof scope.track_id !== 'string' || !ctx.trackIds.includes(scope.track_id)) {
      return fail(
        `${where}.scope.track_id ${show(scope.track_id)} is not a track this session may test on. Tracks: ${listOr(ctx.trackIds, '(none)')}.`,
      );
    }
    const info = metricInfo(c.metric);
    if (info.scope === 'sector') {
      if (scope.corner_id !== undefined)
        return fail(
          `${where}: ${c.metric} is measured per sector; give scope.sector, not scope.corner_id.`,
        );
      if (scope.sector === undefined)
        return fail(`${where}: ${c.metric} needs scope.sector (1, 2, or 3).`);
      if (
        !Number.isInteger(scope.sector) ||
        (scope.sector as number) < 1 ||
        (scope.sector as number) > 3
      ) {
        return fail(`${where}.scope.sector must be 1, 2, or 3; got ${show(scope.sector)}.`);
      }
    } else if (info.scope === 'corner') {
      if (scope.sector !== undefined)
        return fail(
          `${where}: ${c.metric} is measured per corner; give scope.corner_id, not scope.sector.`,
        );
      const ids = ctx.cornerIds(scope.track_id);
      if (scope.corner_id === undefined) {
        return fail(
          `${where}: ${c.metric} needs scope.corner_id. Corners on ${scope.track_id}: ${listOr(ids, '(none)')}.`,
        );
      }
      if (!Number.isInteger(scope.corner_id) || !ids.includes(scope.corner_id as number)) {
        return fail(
          `${where}.scope.corner_id ${show(scope.corner_id)} is not a corner of ${scope.track_id}. Corners: ${listOr(ids, '(none)')}.`,
        );
      }
    } else if (scope.sector !== undefined || scope.corner_id !== undefined) {
      return fail(
        `${where}: ${c.metric} is measured over the whole lap or run; remove scope.${scope.sector !== undefined ? 'sector' : 'corner_id'}.`,
      );
    }
  }
  return { ok: true, rationale: value as unknown as Rationale };
}

// ---------------------------------------------------------------------------
// The audit: plan, then finish
// ---------------------------------------------------------------------------

/** One time trial the audit needs: a design on a track, at the protocol's laps and seed. */
export interface AuditRunRequest {
  /** canonicalJsonText({ design, track_id }): identical runs share a key and run once. */
  key: string;
  design: Design;
  track_id: string;
}

/** The result of one audit time trial. */
export interface AuditRunResult {
  run_id: string;
  telemetry: Telemetry;
}

interface PlannedClaim {
  /** Has a verdict already when no run is needed (mismatched, or untestable before running). */
  result: AuditClaimResult;
  design?: AuditRunRequest;
  counterfactual?: AuditRunRequest;
  parent?: AuditRunRequest;
}

export interface AuditPlan {
  entry_id: string;
  steps: AuditStep[];
  claims: PlannedClaim[];
  /** Every distinct run the claims need, in first-use order. */
  runs: AuditRunRequest[];
}

export interface PlanContext {
  /**
   * Physical validity of a counterfactual: null when the design passes every
   * check except the budget cap, otherwise the first reason it does not.
   */
  physicalProblem: (design: Design) => string | null;
  /** Corners of a track this server can run, or undefined if it has no such track. */
  trackCorners: (trackId: string) => readonly TrackCorner[] | undefined;
}

interface TestedDesign {
  run_id: string;
  design: Design;
}

interface ObservedStep {
  at: 'run' | 'submission';
  run_id?: string;
  design: Design;
  claims: AuditClaim[];
  /** Runs before this one, oldest first. */
  earlier: TestedDesign[];
}

/** The tested designs and the submission, in order, with their claims, from the build history. */
export function observedSteps(entry: Pick<Entry, 'design' | 'build_history'>): ObservedStep[] {
  const tested: TestedDesign[] = [];
  const out: ObservedStep[] = [];
  const ordered = [...entry.build_history].sort((a, b) => a.seq - b.seq);
  let submission: BuildHistoryItem | undefined;
  for (const item of ordered) {
    if (item.tool === 'run_test' && item.ok && item.test_run_id && item.design) {
      out.push({
        at: 'run',
        run_id: item.test_run_id,
        design: item.design,
        claims: item.rationale?.claims ?? [],
        earlier: [...tested],
      });
      tested.push({ run_id: item.test_run_id, design: item.design });
    } else if (item.tool === 'submit_entry' && item.ok) {
      submission = item;
    }
  }
  out.push({
    at: 'submission',
    design: entry.design,
    claims: submission?.rationale?.claims ?? [],
    earlier: [...tested],
  });
  return out;
}

/** The step's parent: the run its claims name most (ties to the later run), else the latest earlier run. */
function stepParent(step: ObservedStep): string | undefined {
  if (step.claims.length > 0) {
    const counts = new Map<string, number>();
    for (const c of step.claims)
      counts.set(c.parent_run_id, (counts.get(c.parent_run_id) ?? 0) + 1);
    const position = (id: string): number => step.earlier.findIndex((r) => r.run_id === id);
    let best: string | undefined;
    for (const [id, n] of counts) {
      const b = best === undefined ? undefined : (counts.get(best) as number);
      if (b === undefined || n > b || (n === b && position(id) > position(best as string)))
        best = id;
    }
    return best;
  }
  return step.earlier[step.earlier.length - 1]?.run_id;
}

function runRequest(design: Design, trackId: string): AuditRunRequest {
  return { key: canonicalJsonText({ design, track_id: trackId }), design, track_id: trackId };
}

/**
 * Works out every step, every claim's diff and verdict where no run is needed
 * (mismatched, untestable before running), and the runs the rest need.
 */
export function planAudit(
  entry: Pick<Entry, 'id' | 'design' | 'build_history'>,
  ctx: PlanContext,
): AuditPlan {
  const steps: AuditStep[] = [];
  const claims: PlannedClaim[] = [];
  const runs = new Map<string, AuditRunRequest>();
  const need = (r: AuditRunRequest): AuditRunRequest => {
    const have = runs.get(r.key);
    if (have) return have;
    runs.set(r.key, r);
    return r;
  };
  let index = 0;
  for (const observed of observedSteps(entry)) {
    const parentId = stepParent(observed);
    if (parentId === undefined) continue; // the first run, or a submission with no runs: no parent
    const parentDesign = observed.earlier.find((r) => r.run_id === parentId)?.design;
    const changes = parentDesign ? diffDesigns(parentDesign, observed.design) : [];
    if (changes.length === 0 && observed.claims.length === 0) continue;
    const stepNo = steps.length + 1;
    const covered = new Set<AuditParameter>();
    for (const claim of observed.claims) {
      index++;
      const base: PlannedClaim['result'] = {
        index,
        step: stepNo,
        claim,
        changes: [],
        unchanged: [],
        unit: metricInfo(claim.metric).unit,
      };
      const planned: PlannedClaim = { result: base };
      claims.push(planned);
      const untestable = (reason: string): void => {
        base.verdict = 'untestable';
        base.untestable_reason = reason;
      };
      const parent = observed.earlier.find((r) => r.run_id === claim.parent_run_id);
      if (!parent) {
        base.unchanged = [];
        untestable(
          `parent run ${claim.parent_run_id} is not an earlier test run in the build history`,
        );
        continue;
      }
      const diff = diffDesigns(parent.design, observed.design);
      const changed = new Set(diff.map((c) => c.parameter));
      base.changes = diff.filter((c) => claim.parameters.includes(c.parameter));
      base.unchanged = claim.parameters.filter((p) => !changed.has(p));
      if (base.unchanged.length > 0) {
        base.verdict = 'mismatched';
        continue;
      }
      for (const p of claim.parameters) covered.add(p);
      const corners = ctx.trackCorners(claim.scope.track_id);
      if (!corners) {
        untestable(`track ${claim.scope.track_id} is not available on this server`);
        continue;
      }
      const info = metricInfo(claim.metric);
      if (info.scope === 'sector' && ![1, 2, 3].includes(claim.scope.sector ?? 0)) {
        untestable(`${claim.metric} needs a sector from 1 to 3`);
        continue;
      }
      if (info.scope === 'corner' && !corners.some((c) => c.id === claim.scope.corner_id)) {
        untestable(`corner ${claim.scope.corner_id ?? '(none)'} is not on ${claim.scope.track_id}`);
        continue;
      }
      const counterfactual = revertParameters(observed.design, parent.design, claim.parameters);
      const problem = ctx.physicalProblem(counterfactual);
      if (problem !== null) {
        untestable(`the counterfactual design is not physically valid: ${problem}`);
        continue;
      }
      planned.design = need(runRequest(observed.design, claim.scope.track_id));
      planned.counterfactual = need(runRequest(counterfactual, claim.scope.track_id));
      if (diff.length > 1) planned.parent = need(runRequest(parent.design, claim.scope.track_id));
    }
    steps.push({
      step: stepNo,
      at: observed.at,
      ...(observed.run_id !== undefined ? { run_id: observed.run_id } : {}),
      parent_run_id: parentId,
      changes,
      covered: changes.map((c) => c.parameter).filter((p) => covered.has(p)),
    });
  }
  return { entry_id: entry.id, steps, claims, runs: [...runs.values()] };
}

export interface FinishContext {
  sim_version: string;
  ruleset: string;
  ruleset_hash: string;
  laps: number;
  seed: number;
  noise_floor: NoiseFloors;
  trackCorners: (trackId: string) => readonly TrackCorner[] | undefined;
}

/**
 * Verdicts and scores once the runs are in. A run missing from `results`
 * (the simulator refused it) makes its claims untestable with `runErrors`'
 * reason.
 */
export function finishAudit(
  plan: AuditPlan,
  results: ReadonlyMap<string, AuditRunResult>,
  ctx: FinishContext,
  runErrors: ReadonlyMap<string, string> = new Map(),
): AuditContent {
  const claims: AuditClaimResult[] = plan.claims.map((planned) => {
    const r = { ...planned.result };
    if (planned.result.verdict !== undefined) return r;
    const design = planned.design as AuditRunRequest;
    const counterfactual = planned.counterfactual as AuditRunRequest;
    const corners = ctx.trackCorners(design.track_id) ?? [];
    const floor = ctx.noise_floor[r.claim.metric];
    const fail = (reason: string): AuditClaimResult => ({
      ...r,
      verdict: 'untestable',
      untestable_reason: reason,
    });
    const dRun = results.get(design.key);
    const cRun = results.get(counterfactual.key);
    if (!dRun) return fail(`the design's run failed: ${runErrors.get(design.key) ?? 'no result'}`);
    if (!cRun)
      return fail(
        `the counterfactual's run failed: ${runErrors.get(counterfactual.key) ?? 'no result'}`,
      );
    r.design_run_id = dRun.run_id;
    r.counterfactual_run_id = cRun.run_id;
    const pRun = planned.parent ? results.get(planned.parent.key) : undefined;
    if (pRun) r.all_reverted_run_id = pRun.run_id;
    const dv = readMetric(dRun.telemetry, r.claim.metric, r.claim.scope, corners);
    if (!dv.ok) return fail(`design: ${dv.reason}`);
    const cv = readMetric(cRun.telemetry, r.claim.metric, r.claim.scope, corners);
    if (!cv.ok) return fail(`counterfactual: ${cv.reason}`);
    if (r.claim.metric === 'braking_distance' && dv.value === 0 && cv.value === 0) {
      return fail(`neither run has a braking zone into corner ${r.claim.scope.corner_id}`);
    }
    r.design_value = dv.value;
    r.counterfactual_value = cv.value;
    r.effect = round(dv.value - cv.value, 6);
    r.noise_floor = floor;
    if (pRun) {
      const pv = readMetric(pRun.telemetry, r.claim.metric, r.claim.scope, corners);
      if (pv.ok) {
        r.all_reverted_value = pv.value;
        r.all_reverted_effect = round(dv.value - pv.value, 6);
      }
    }
    r.verdict = verdictFor(r.effect, floor, r.claim.direction);
    if (r.verdict === 'supported' && r.claim.magnitude !== undefined && r.effect !== 0) {
      const measured = Math.abs(r.effect);
      r.magnitude_error = round(Math.abs(r.claim.magnitude - measured) / measured, 4);
    }
    return r;
  });
  return {
    entry_id: plan.entry_id,
    status: 'complete',
    sim_version: ctx.sim_version,
    ruleset: ctx.ruleset,
    ruleset_hash: ctx.ruleset_hash,
    laps: ctx.laps,
    seed: ctx.seed,
    noise_floor: ctx.noise_floor,
    steps: plan.steps,
    claims,
    scores: entryScores(plan.entry_id, claims, plan.steps),
  };
}

/**
 * A pending or failed audit: no scores and no hash. With a plan it already
 * lists the observed steps and every claim with its diff; only the claims
 * that need no run (mismatched, or untestable before running) have verdicts.
 */
export function unjudgedAudit(
  entryId: string,
  status: 'pending' | 'failed',
  ctx: Omit<FinishContext, 'trackCorners'>,
  error?: string,
  plan?: AuditPlan,
): AuditContent {
  return {
    entry_id: entryId,
    status,
    ...(status === 'failed' ? { error: error ?? 'The audit could not run.' } : {}),
    sim_version: ctx.sim_version,
    ruleset: ctx.ruleset,
    ruleset_hash: ctx.ruleset_hash,
    laps: ctx.laps,
    seed: ctx.seed,
    noise_floor: ctx.noise_floor,
    steps: plan ? plan.steps : [],
    claims: plan ? plan.claims.map((c) => ({ ...c.result })) : [],
  };
}

/** Zero floors: what a pending or failed audit shows when no usable floors are loaded. */
export const ZERO_FLOORS: NoiseFloors = {
  lap_time: 0,
  sector_time: 0,
  corner_time: 0,
  corner_min_speed: 0,
  corner_exit_speed: 0,
  top_speed: 0,
  braking_distance: 0,
  tire_wear: 0,
};
