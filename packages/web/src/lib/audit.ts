/** The stewards' inspection in words. Every number comes from the server's Inspection. */
import {
  claimOf,
  type Claim,
  type ClaimMetric,
  type ClaimParameter,
  type InspectionClaim,
  type Ratio,
  type Verdict,
} from '../data/inspection-types';
import { titleCase } from './format';

const PARAM_LABEL: Record<ClaimParameter, string> = {
  'chassis.wheelbase_m': 'Wheelbase',
  'chassis.track_width_m': 'Track width',
  'chassis.weight_dist_front_pct': 'Weight on front',
  'chassis.roll_stiffness_front_pct': 'Roll stiffness front',
  'powertrain.engine_tier': 'Engine tier',
  'powertrain.drivetrain': 'Drivetrain',
  'powertrain.gear_ratios': 'Gears',
  'powertrain.final_drive': 'Final drive',
  'aero.splitter_pct': 'Front splitter',
  'aero.rear_wing_pct': 'Rear wing',
  'tires.compound': 'Tire compound',
  'tires.width': 'Tire width',
  'brakes.size_tier': 'Brake size',
  'brakes.bias_front_pct': 'Brake bias front',
  'cosmetic.name': 'Name',
  'cosmetic.body_style': 'Body style',
  'cosmetic.primary_color': 'Primary color',
  'cosmetic.secondary_color': 'Secondary color',
  'cosmetic.accent_color': 'Accent color',
  'cosmetic.number': 'Number',
};

export const paramLabel = (p: ClaimParameter): string => PARAM_LABEL[p] ?? p;

/** Cosmetic parameters are tested when claimed but are not counted in coverage. */
export const isCosmetic = (p: ClaimParameter): boolean => p.startsWith('cosmetic.');

const trim = (v: number, d = 2) => String(Math.round(v * 10 ** d) / 10 ** d);

export function paramValue(p: ClaimParameter, v: unknown): string {
  if (v === null || v === undefined) return 'None';
  if (Array.isArray(v))
    return v.map((x) => (typeof x === 'number' ? trim(x) : String(x))).join(' / ');
  if (typeof v === 'number') {
    if (p.endsWith('_pct')) return `${trim(v)}%`;
    if (p.endsWith('_m')) return `${trim(v)} m`;
    if (p === 'powertrain.engine_tier') return `${v} of 5`;
    if (p === 'brakes.size_tier') return `${v} of 3`;
    return trim(v);
  }
  if (typeof v === 'string') {
    if (p.endsWith('_color') || p === 'cosmetic.name' || p === 'powertrain.drivetrain') return v;
    return titleCase(v);
  }
  return JSON.stringify(v);
}

interface MetricShow {
  unit: string;
  digits: number;
  /** Applied to server values (tire wear 0 to 1 shows as percent). */
  scale: number;
}

const SHOW: Record<ClaimMetric, MetricShow> = {
  lap_time: { unit: 's', digits: 3, scale: 1 },
  sector_time: { unit: 's', digits: 3, scale: 1 },
  corner_time: { unit: 's', digits: 3, scale: 1 },
  corner_min_speed: { unit: 'km/h', digits: 1, scale: 1 },
  corner_exit_speed: { unit: 'km/h', digits: 1, scale: 1 },
  top_speed: { unit: 'km/h', digits: 1, scale: 1 },
  braking_distance: { unit: 'm', digits: 1, scale: 1 },
  tire_wear: { unit: '%', digits: 2, scale: 100 },
};

export const metricUnit = (m: ClaimMetric): string => SHOW[m].unit;

/** "8.167 s", "172.3 km/h", "10.10%". */
export function formatMetric(m: ClaimMetric, v: number): string {
  const s = SHOW[m];
  const n = (v * s.scale).toFixed(s.digits);
  return s.unit === '%' ? `${n}%` : `${n} ${s.unit}`;
}

export function formatSize(m: ClaimMetric, v: number): string {
  return formatMetric(m, Math.abs(v));
}

/** "+2.0 m", "−0.026 s", with a true minus. */
export function formatChange(m: ClaimMetric, v: number): string {
  const s = SHOW[m];
  const r = Number((v * s.scale).toFixed(s.digits));
  const sign = r > 0 ? '+' : r < 0 ? '−' : '';
  return `${sign}${formatSize(m, v)}`;
}

/** "T1 corner time", "Sector 2 time". */
export function claimSubject(c: Claim): string {
  const t = c.scope.corner_id !== undefined ? `T${c.scope.corner_id}` : '';
  switch (c.metric) {
    case 'lap_time':
      return 'Best lap';
    case 'sector_time':
      return `Sector ${c.scope.sector ?? '?'} time`;
    case 'corner_time':
      return `${t} corner time`;
    case 'corner_min_speed':
      return `${t} minimum speed`;
    case 'corner_exit_speed':
      return `${t} exit speed`;
    case 'top_speed':
      return 'Top speed';
    case 'braking_distance':
      return `Braking into ${t}`;
    case 'tire_wear':
      return 'Tire wear';
  }
}

const dirWord = (d: Claim['direction']) => (d === 'increase' ? 'up' : 'down');

/** "down 0.050 s", "up". */
export function saidText(c: Claim): string {
  return c.magnitude !== undefined
    ? `${dirWord(c.direction)} ${formatSize(c.metric, c.magnitude)}`
    : dirWord(c.direction);
}

/** "T1 corner time down 0.050 s". */
export function claimLine(c: Claim): string {
  return `${claimSubject(c)} ${saidText(c)}`;
}

export function floorMultiple(effect: number, floor: number): number | null {
  return floor > 0 ? Math.abs(effect) / floor : null;
}

/** "down 0.026 s", "within noise". */
export function measuredText(a: InspectionClaim): string {
  if (a.effect === undefined) return '';
  const m = claimOf(a).metric;
  if (a.verdict === 'no_effect') return `within noise, ${formatChange(m, a.effect)}`;
  return `${a.effect > 0 ? 'up' : 'down'} ${formatSize(m, a.effect)}`;
}

// ---- Verdicts ----

export interface VerdictInfo {
  label: string;
  /** Effect verdicts are about the car; claim verdicts are about the claim itself. */
  about: 'effect' | 'claim';
  miss: boolean;
}

export const VERDICTS: Record<Verdict, VerdictInfo> = {
  supported: { label: 'Supported', about: 'effect', miss: false },
  contradicted: { label: 'Contradicted', about: 'effect', miss: true },
  no_effect: { label: 'No effect', about: 'effect', miss: false },
  untestable: { label: 'Untestable', about: 'claim', miss: false },
};

export const VERDICT_ORDER: Verdict[] = ['supported', 'contradicted', 'no_effect', 'untestable'];

// ---- The effect scale ----

export interface EffectScale {
  /** Metric units; the axis runs from -half to +half. */
  half: number;
  /** 0 to 1 along the axis, the claimed direction to the right whatever its sign. */
  at: (v: number) => number;
  band: { from: number; to: number };
  effect?: number;
  said?: number;
  wholeStep?: number;
}

/** Room past the largest mark, and the narrowest the axis gets in noise floors. */
const SCALE_PAD = 1.2;
const SCALE_MIN_FLOORS = 2.5;

/** Per claim, in its metric's units: the noise band around zero, the effect, the prediction. */
export function effectScale(a: InspectionClaim): EffectScale | null {
  if (a.effect === undefined || a.noise_floor === undefined) return null;
  const c = claimOf(a);
  const sign = c.direction === 'increase' ? 1 : -1;
  const said = c.magnitude !== undefined ? sign * c.magnitude : undefined;
  const largest = Math.max(
    Math.abs(a.effect),
    Math.abs(said ?? 0),
    Math.abs(a.all_reverted_effect ?? 0),
    a.noise_floor * SCALE_MIN_FLOORS,
    1e-9,
  );
  const half = largest * SCALE_PAD;
  const at = (v: number) => 0.5 + (sign * v) / (2 * half);
  return {
    half,
    at,
    band: { from: at(-sign * a.noise_floor), to: at(sign * a.noise_floor) },
    effect: a.effect,
    ...(said !== undefined ? { said } : {}),
    ...(a.all_reverted_effect !== undefined ? { wholeStep: a.all_reverted_effect } : {}),
  };
}

// ---- Rates ----

/** Below this many testable claims (or changes) a rate is not shown as a number. */
export const MIN_CLAIMS_FOR_RATE = 5;

export type RateShow =
  | { kind: 'none'; text: string }
  | { kind: 'few'; text: string; counts: string }
  | { kind: 'value'; pct: string; counts: string; interval: string | null };

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** A pair's interval resamples sessions: it needs two sessions and some spread to mean anything. */
export function rateShow(
  r: Ratio,
  opts: { of: 'claims' | 'changes'; sessions?: number } = { of: 'claims' },
): RateShow {
  const counts = `${r.numerator} of ${r.denominator}`;
  const none = opts.of === 'claims' ? 'No testable claims' : 'No changes';
  if (r.denominator === 0 || r.value === null) return { kind: 'none', text: none };
  if (r.denominator < MIN_CLAIMS_FOR_RATE)
    return { kind: 'few', text: `Too few ${opts.of}`, counts };
  const point = r.ci_low === null || r.ci_high === null || r.ci_low === r.ci_high;
  const thin = point || (opts.sessions !== undefined && opts.sessions < 2);
  return {
    kind: 'value',
    pct: pct(r.value),
    counts,
    interval: thin ? null : `${Math.round(r.ci_low! * 100)} to ${pct(r.ci_high!)}`,
  };
}
