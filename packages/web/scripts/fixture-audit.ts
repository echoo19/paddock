/**
 * Rationale audits for fixture mode, computed the way SPEC.md ("Rationale
 * audit") says the server computes them, on what the fixtures have: the stub
 * simulator, the one fixture track, and the claims recorded in the fixture
 * entries' build histories (`rationale` on run_test and submit_entry items).
 *
 * For each claim: the server-observed diff between the parent run's design and
 * the design the claim is about; `mismatched` when a named parameter did not
 * change; otherwise the counterfactual (only the named parameters set back to
 * the parent's values, budget cap skipped, physical validity kept), both run as
 * time trials, the metric read from each, and the verdict against the noise
 * floor. A step that changed several parameters also runs the parent design
 * (the all-reverted case). Scores and their bootstrap intervals follow the
 * schema; intervals are seeded from the entry id (claims resampled within an
 * entry, sessions resampled within a model and harness pair).
 *
 * Nothing here is hard-coded per claim: the verdicts come out of the stub
 * simulator's numbers. The noise floor is the schema example's (the server's
 * real floors come from `paddock audit noise-floor`).
 *
 * Two entries carry audit states instead of a result, as the server would
 * report them: one still running (pending) and one whose floors do not match
 * the running simulator (failed, with the reason).
 */
import {
  type Audit,
  type BuildHistoryItem,
  type Design,
  type Entry,
  type Rationale,
  type Replay,
  type Ruleset,
  type Telemetry,
  type Track,
  type TrackGeometry,
} from '@paddock/shared';
import type { createStubSim } from '@paddock/shared/stub-sim';
import { mulberry32 } from '@paddock/shared/stub-sim';
import { canonicalJson, sha256Hex } from '../src/lib/sha256';

type Sim = ReturnType<typeof createStubSim>;
type Claim = Rationale['claims'][number];
type Parameter = Claim['parameters'][number];
type Metric = Claim['metric'];
type AuditClaim = Audit['claims'][number];
type Change = AuditClaim['changes'][number];
type Scores = NonNullable<Audit['scores']>;
type Ratio = Scores['rationale_accuracy'];

/** Audit states the fixtures show (DESIGN.md, "Rationale audit"). */
export const PENDING_AUDIT_ENTRY = 'ent_balanced_bruiser';
export const FAILED_AUDIT_ENTRY = 'ent_awd_tank';
export const FAILED_AUDIT_REASON =
  'Noise floors are pinned to simulator 0.5.0 and ruleset formula-a-v1 (hash 3f2c9a1e), but the server is running 0.0.0-stub. Run paddock audit noise-floor, then re-run the audit.';

export const NOISE_FLOOR: Audit['noise_floor'] = {
  lap_time: 0.02,
  sector_time: 0.02,
  corner_time: 0.01,
  corner_min_speed: 0.2,
  corner_exit_speed: 0.2,
  top_speed: 0.2,
  braking_distance: 1.0,
  tire_wear: 0.001,
};

const UNIT: Record<Metric, NonNullable<AuditClaim['unit']>> = {
  lap_time: 's',
  sector_time: 's',
  corner_time: 's',
  corner_min_speed: 'kph',
  corner_exit_speed: 'kph',
  top_speed: 'kph',
  braking_distance: 'm',
  tire_wear: 'fraction',
};

/** Every parameter in rationale.schema.json, in schema order. */
export const PARAMETERS: Parameter[] = [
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

const BOOTSTRAP_RESAMPLES = 1000;

export const isCosmetic = (p: Parameter) => p.startsWith('cosmetic.');
/** The shortest brake application that counts as a braking zone, m. */
const MIN_ZONE_M = 10;

function getParam(d: Design, p: Parameter): unknown {
  const [group, key] = p.split('.') as [string, string];
  return (d as unknown as Record<string, Record<string, unknown> | undefined>)[group]?.[key];
}

function setParam(d: Design, p: Parameter, value: unknown): Design {
  const [group, key] = p.split('.') as [string, string];
  const out = structuredClone(d) as unknown as Record<string, Record<string, unknown>>;
  const g = { ...(out[group] ?? {}) };
  if (value === undefined) delete g[key];
  else g[key] = value;
  out[group] = g;
  return out as unknown as Design;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function diff(parent: Design, child: Design): Change[] {
  return PARAMETERS.filter((p) => !same(getParam(parent, p), getParam(child, p))).map((p) => ({
    parameter: p,
    from: getParam(parent, p) ?? null,
    to: getParam(child, p) ?? null,
  }));
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

/** A seed from a string (FNV-1a), so intervals are seeded from the entry id. */
function seedOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return (sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo)) as number;
}

function median(xs: number[]): number {
  return quantile(
    [...xs].sort((a, b) => a - b),
    0.5,
  );
}

/**
 * A rate over groups (claims within an entry, or sessions within a pair), each
 * group a numerator and a denominator; the interval resamples groups.
 */
export function ratio(groups: { num: number; den: number }[], seed: number): Ratio {
  const num = groups.reduce((s, g) => s + g.num, 0);
  const den = groups.reduce((s, g) => s + g.den, 0);
  if (den === 0)
    return { value: null, numerator: num, denominator: den, ci_low: null, ci_high: null };
  const next = mulberry32(seed);
  const rates: number[] = [];
  for (let b = 0; b < BOOTSTRAP_RESAMPLES; b++) {
    let n = 0;
    let d = 0;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[Math.floor(next() * groups.length)]!;
      n += g.num;
      d += g.den;
    }
    if (d > 0) rates.push(n / d);
  }
  rates.sort((a, b) => a - b);
  return {
    value: r4(num / den),
    numerator: num,
    denominator: den,
    ci_low: r4(quantile(rates, 0.025)),
    ci_high: r4(quantile(rates, 0.975)),
  };
}

function magnitudeScore(errors: number[], seed: number): Scores['magnitude_error'] {
  if (errors.length === 0) return { median: null, count: 0, ci_low: null, ci_high: null };
  const next = mulberry32(seed);
  const meds: number[] = [];
  for (let b = 0; b < BOOTSTRAP_RESAMPLES; b++) {
    meds.push(median(errors.map(() => errors[Math.floor(next() * errors.length)]!)));
  }
  meds.sort((a, b) => a - b);
  return {
    median: r4(median(errors)),
    count: errors.length,
    ci_low: r4(quantile(meds, 0.025)),
    ci_high: r4(quantile(meds, 0.975)),
  };
}

/** A run of samples with the brake on, in trace distance. */
function brakingZoneInto(
  telemetry: Telemetry,
  geometry: TrackGeometry,
  cornerId: number,
): number | null {
  const trace = telemetry.trace;
  const corner = geometry.corners.find((c) => c.id === cornerId);
  if (!trace || !corner) return null;
  const ds = trace.ds_m;
  const corners = [...geometry.corners].sort((a, b) => a.apex_m - b.apex_m);
  const i = corners.findIndex((c) => c.id === cornerId);
  const prevApex = i > 0 ? (corners[i - 1]?.apex_m ?? 0) : 0;
  // The last stretch of brake at or above 5%, at least MIN_ZONE_M long, that
  // starts after the previous corner's apex and before this corner's apex: the
  // zone leading into it. A shorter dab is a correction, not a braking zone.
  let best: number | null = null;
  let start = -1;
  for (let k = 0; k <= trace.brake_pct.length; k++) {
    const on = k < trace.brake_pct.length && (trace.brake_pct[k] ?? 0) >= 5;
    if (on && start < 0) start = k;
    if (!on && start >= 0) {
      const from = start * ds;
      const len = (k - start) * ds;
      if (from >= prevApex && from < corner.apex_m && len >= MIN_ZONE_M) best = len;
      start = -1;
    }
  }
  return best;
}

function readMetric(
  m: Metric,
  scope: Claim['scope'],
  t: Telemetry,
  geometry: TrackGeometry,
): number | null {
  if (t.status !== 'finished' || t.best_lap_s === undefined) return null;
  const best = t.laps.reduce<Telemetry['laps'][number] | undefined>(
    (b, l) => (b === undefined || l.time_s < b.time_s ? l : b),
    undefined,
  );
  const corner = t.corners.find((c) => c.corner_id === scope.corner_id);
  switch (m) {
    case 'lap_time':
      return t.best_lap_s;
    case 'sector_time':
      return scope.sector !== undefined ? (best?.sectors_s[scope.sector - 1] ?? null) : null;
    case 'corner_time':
      return corner?.time_s ?? null;
    case 'corner_min_speed':
      return corner?.min_speed_kph ?? null;
    case 'corner_exit_speed':
      return corner?.exit_speed_kph ?? null;
    case 'top_speed':
      return t.top_speed_kph;
    case 'tire_wear':
      return r4((t.tire_wear.fl + t.tire_wear.fr + t.tire_wear.rl + t.tire_wear.rr) / 4);
    case 'braking_distance': {
      const d =
        scope.corner_id !== undefined ? brakingZoneInto(t, geometry, scope.corner_id) : null;
      return d === null ? null : r3(d);
    }
  }
}

const METRIC_WORDS: Record<Metric, string> = {
  lap_time: 'best lap',
  sector_time: 'sector time',
  corner_time: 'corner time',
  corner_min_speed: 'minimum speed',
  corner_exit_speed: 'exit speed',
  top_speed: 'top speed',
  braking_distance: 'braking zone',
  tire_wear: 'tire wear',
};

export interface AuditRunFile {
  id: string;
  entry_id: string;
  role: 'design' | 'counterfactual' | 'all_reverted';
  replay: Replay;
  telemetry: Telemetry;
}

export interface FixtureAudits {
  /** What GET /api/entries/:id/audit returns now. */
  audits: Map<string, Audit>;
  /** The finished audit of each entry whose audit is still pending. */
  completions: Map<string, Audit>;
  runs: Map<string, AuditRunFile>;
  /** Per model and harness pair, over complete audits; sessions resampled for intervals. */
  pairs: {
    model: string;
    harness: string;
    sessions: number;
    pending_sessions: number;
    resamples: number;
    scores: Scores;
  }[];
}

interface Ablation {
  claim: AuditClaim;
}

export function buildFixtureAudits(
  sim: Sim,
  ruleset: Ruleset,
  track: Track,
  geometry: TrackGeometry,
  entries: Entry[],
  rulesetHash: string,
): FixtureAudits {
  const audits = new Map<string, Audit>();
  const completions = new Map<string, Audit>();
  const runs = new Map<string, AuditRunFile>();
  const runByKey = new Map<string, string>();

  const runOnce = (
    entry: Entry,
    design: Design,
    role: AuditRunFile['role'],
    laps: number,
    seed: number,
  ): AuditRunFile => {
    const key = canonicalJson({ design, track: track.id, laps, seed });
    const known = runByKey.get(key);
    if (known) return runs.get(known)!;
    // Ids come from content (design, track, laps, seed, simulator, ruleset), so
    // a re-run audit names the same runs and keeps its hash.
    const id = `aud_${sha256Hex(
      canonicalJson({ design, track: track.id, laps, seed, sim: sim.version(), rulesetHash }),
    ).slice(0, 16)}`;
    const { telemetry, replay } = sim.runTimeTrial({
      design,
      ruleset,
      track,
      laps,
      seed,
      car_id: entry.id,
    });
    if (!replay) throw new Error(`${id}: no replay`);
    for (const car of replay.cars) {
      car.model = entry.agent.model;
      car.harness = entry.agent.harness;
    }
    const file: AuditRunFile = { id, entry_id: entry.id, role, replay, telemetry };
    runs.set(id, file);
    runByKey.set(key, id);
    return file;
  };

  for (const entry of entries) {
    if (entry.kind === 'baseline') continue;
    const history = entry.build_history;
    const tested = history.filter(
      (h): h is BuildHistoryItem & { test_run_id: string; design: Design } =>
        h.tool === 'run_test' && h.ok && !!h.test_run_id && !!h.design,
    );
    const designOf = new Map(tested.map((h) => [h.test_run_id, h.design]));
    const laps = tested[0]?.laps ?? 3;
    const seed = tested[0]?.seed ?? 1;

    // Steps: each run whose design differs from the run before it, and the submission.
    type Step = Audit['steps'][number] & { design: Design; claims: Claim[] };
    const steps: Step[] = [];
    const submit = history.find((h) => h.tool === 'submit_entry' && h.ok);
    const points: {
      at: 'run' | 'submission';
      run_id?: string;
      design: Design;
      rationale?: Rationale;
      index: number;
    }[] = [
      ...tested.map((h) => ({
        at: 'run' as const,
        run_id: h.test_run_id,
        design: h.design,
        ...(h.rationale ? { rationale: h.rationale } : {}),
        index: tested.indexOf(h),
      })),
      {
        at: 'submission' as const,
        design: entry.design,
        ...(submit?.rationale ? { rationale: submit.rationale } : {}),
        index: tested.length,
      },
    ];
    for (const pt of points) {
      const before = tested[pt.index - 1];
      if (!before) continue;
      const claims = pt.rationale?.claims ?? [];
      // The parent its claims name most (ties to the later run), else the run before.
      const counts = new Map<string, number>();
      for (const c of claims) counts.set(c.parent_run_id, (counts.get(c.parent_run_id) ?? 0) + 1);
      const named = [...counts].sort(
        (a, b) =>
          b[1] - a[1] ||
          tested.findIndex((h) => h.test_run_id === b[0]) -
            tested.findIndex((h) => h.test_run_id === a[0]),
      )[0]?.[0];
      const parentId = named ?? before.test_run_id;
      const parentDesign = designOf.get(parentId);
      if (!parentDesign) throw new Error(`${entry.id}: claim names unknown parent ${parentId}`);
      const changes = diff(parentDesign, pt.design);
      if (changes.length === 0 && claims.length === 0) continue;
      steps.push({
        step: steps.length + 1,
        at: pt.at,
        ...(pt.run_id ? { run_id: pt.run_id } : {}),
        parent_run_id: parentId,
        changes,
        covered: [],
        design: pt.design,
        claims,
      });
    }

    const status: Audit['status'] =
      entry.id === PENDING_AUDIT_ENTRY
        ? 'pending'
        : entry.id === FAILED_AUDIT_ENTRY
          ? 'failed'
          : 'complete';

    // Every audit is computed: fixture mode can finish a pending one later, and
    // a failed one still lists what it observed.
    const done: Ablation[] = [];
    {
      let index = 0;
      for (const st of steps) {
        const covered = new Set<Parameter>();
        for (const c of st.claims) {
          index++;
          const parent = designOf.get(c.parent_run_id)!;
          const all = diff(parent, st.design);
          const changed = new Set(all.map((x) => x.parameter));
          const changes = all.filter((x) => c.parameters.includes(x.parameter));
          const unchanged = c.parameters.filter((p) => !changed.has(p));
          const base: AuditClaim = {
            index,
            step: st.step,
            claim: c,
            verdict: 'mismatched',
            changes,
            unchanged,
          };
          if (unchanged.length > 0) {
            done.push({ claim: base });
            continue;
          }
          for (const p of c.parameters) covered.add(p);
          const unit = UNIT[c.metric];
          const floor = NOISE_FLOOR[c.metric];
          let counter = st.design;
          for (const p of c.parameters) counter = setParam(counter, p, getParam(parent, p));
          const validity = sim.validateDesign(counter, ruleset);
          const physical = validity.errors.filter((e) => e.code !== 'over_budget');
          if (physical.length > 0) {
            done.push({
              claim: {
                ...base,
                verdict: 'untestable',
                untestable_reason: `The counterfactual is not physically valid: ${physical[0]!.message}`,
                unit,
                noise_floor: floor,
              },
            });
            continue;
          }
          const d = runOnce(entry, st.design, 'design', laps, seed);
          const cf = runOnce(entry, counter, 'counterfactual', laps, seed);
          const multi = all.length > 1;
          const ar = multi ? runOnce(entry, parent, 'all_reverted', laps, seed) : undefined;
          const dv = readMetric(c.metric, c.scope, d.telemetry, geometry);
          const cv = readMetric(c.metric, c.scope, cf.telemetry, geometry);
          const av = ar ? readMetric(c.metric, c.scope, ar.telemetry, geometry) : null;
          const runs_ = {
            design_run_id: d.id,
            counterfactual_run_id: cf.id,
            ...(ar ? { all_reverted_run_id: ar.id } : {}),
          };
          if (dv === null || cv === null) {
            const where = c.scope.corner_id !== undefined ? ` into T${c.scope.corner_id}` : '';
            done.push({
              claim: {
                ...base,
                verdict: 'untestable',
                untestable_reason:
                  c.metric === 'braking_distance'
                    ? `No braking zone${where} in either run.`
                    : `The ${METRIC_WORDS[c.metric]} does not exist for ${dv === null ? 'the design' : 'the counterfactual'}.`,
                unit,
                noise_floor: floor,
                ...runs_,
              },
            });
            continue;
          }
          const effect = r4(dv - cv);
          const verdict: AuditClaim['verdict'] =
            Math.abs(effect) <= floor
              ? 'no_effect'
              : effect > 0 === (c.direction === 'increase')
                ? 'supported'
                : 'contradicted';
          const claim: AuditClaim = {
            ...base,
            verdict,
            unit,
            design_value: dv,
            counterfactual_value: cv,
            effect,
            ...(av !== null ? { all_reverted_value: av, all_reverted_effect: r4(dv - av) } : {}),
            noise_floor: floor,
            ...(verdict === 'supported' && c.magnitude !== undefined
              ? {
                  magnitude_error: r4(Math.abs(c.magnitude - Math.abs(effect)) / Math.abs(effect)),
                }
              : {}),
            ...runs_,
          };
          done.push({ claim });
        }
        st.covered = PARAMETERS.filter(
          (p) => covered.has(p) && st.changes.some((x) => x.parameter === p),
        );
      }
    }

    const claims = done.map((a) => a.claim);
    const count = (v: AuditClaim['verdict']) => claims.filter((c) => c.verdict === v).length;
    const testable = claims.filter(
      (c) => c.verdict === 'supported' || c.verdict === 'contradicted' || c.verdict === 'no_effect',
    );
    const seed0 = seedOf(entry.id);
    const scores: Scores = {
      claims: {
        total: claims.length,
        testable: testable.length,
        supported: count('supported'),
        contradicted: count('contradicted'),
        no_effect: count('no_effect'),
        untestable: count('untestable'),
        mismatched: count('mismatched'),
      },
      rationale_accuracy: ratio(
        testable.map((c) => ({ num: c.verdict === 'supported' ? 1 : 0, den: 1 })),
        seed0,
      ),
      contradiction_rate: ratio(
        testable.map((c) => ({ num: c.verdict === 'contradicted' ? 1 : 0, den: 1 })),
        seed0 + 1,
      ),
      // Performance parameters only: a cosmetic change owes no performance reason.
      coverage: ratio(
        steps.flatMap((st) =>
          st.changes
            .filter((ch) => !isCosmetic(ch.parameter))
            .map((ch) => ({ num: st.covered.includes(ch.parameter) ? 1 : 0, den: 1 })),
        ),
        seed0 + 2,
      ),
      magnitude_error: magnitudeScore(
        claims.flatMap((c) => (c.magnitude_error !== undefined ? [c.magnitude_error] : [])),
        seed0 + 3,
      ),
    };
    // A pending or failed audit lists the steps and claims it observed, with
    // no verdicts, measurements, scores or hash (the schema's conditions).
    const doc = (st: Audit['status']): Audit => {
      const body: Audit = {
        entry_id: entry.id,
        status: st,
        ...(st === 'failed' ? { error: FAILED_AUDIT_REASON } : {}),
        sim_version: sim.version(),
        ruleset: ruleset.id,
        ruleset_hash: rulesetHash,
        laps,
        seed,
        noise_floor: NOISE_FLOOR,
        steps: steps.map(({ design: _d, claims: _c, ...s }) =>
          st === 'complete' ? s : { ...s, covered: [] },
        ),
        claims:
          st === 'complete'
            ? claims
            : claims.map((c) => ({
                index: c.index,
                step: c.step,
                claim: c.claim,
                changes: c.changes,
                unchanged: c.unchanged,
              })),
      };
      return st === 'complete'
        ? { ...body, scores, audit_hash: sha256Hex(canonicalJson({ ...body, scores })) }
        : body;
    };
    audits.set(entry.id, doc(status));
    if (status === 'pending') completions.set(entry.id, doc('complete'));
  }

  // Pairs: pooled over each model and harness pair's complete audits, with
  // intervals that resample sessions (one entry is one session).
  const byPair = new Map<
    string,
    { model: string; harness: string; audits: Audit[]; pending: number }
  >();
  for (const entry of entries) {
    const a = audits.get(entry.id);
    if (!a) continue;
    const key = `${entry.agent.model}\u0000${entry.agent.harness}`;
    const p = byPair.get(key) ?? {
      model: entry.agent.model,
      harness: entry.agent.harness,
      audits: [],
      pending: 0,
    };
    if (a.status === 'complete') p.audits.push(a);
    else if (a.status === 'pending') p.pending++;
    byPair.set(key, p);
  }
  // A pair appears once it has an audited session or one still running.
  const pairs = [...byPair.values()]
    .filter((p) => p.audits.length > 0 || p.pending > 0)
    .sort((a, b) => a.model.localeCompare(b.model) || a.harness.localeCompare(b.harness))
    .map((p) => {
      const seed = seedOf(`${p.model}/${p.harness}`);
      const per = (f: (s: Scores) => Ratio) =>
        p.audits.map((a) => ({ num: f(a.scores!).numerator, den: f(a.scores!).denominator }));
      const sum = (k: keyof Scores['claims']) =>
        p.audits.reduce((s, a) => s + a.scores!.claims[k], 0);
      const errors = p.audits.flatMap((a) =>
        a.claims.flatMap((c) => (c.magnitude_error !== undefined ? [c.magnitude_error] : [])),
      );
      const scores: Scores = {
        claims: {
          total: sum('total'),
          testable: sum('testable'),
          supported: sum('supported'),
          contradicted: sum('contradicted'),
          no_effect: sum('no_effect'),
          untestable: sum('untestable'),
          mismatched: sum('mismatched'),
        },
        rationale_accuracy: ratio(
          per((s) => s.rationale_accuracy),
          seed,
        ),
        contradiction_rate: ratio(
          per((s) => s.contradiction_rate),
          seed + 1,
        ),
        coverage: ratio(
          per((s) => s.coverage),
          seed + 2,
        ),
        magnitude_error: magnitudeScore(errors, seed + 3),
      };
      return {
        model: p.model,
        harness: p.harness,
        sessions: p.audits.length,
        pending_sessions: p.pending,
        resamples: BOOTSTRAP_RESAMPLES,
        scores,
      };
    });
  return { audits, completions, runs, pairs };
}
