/**
 * One-at-a-time sweeps of each parameter across its range from a base car, on each public track.
 * Gearing is swept by gear count (ends kept, spaced evenly) and by overall ratio scale.
 */
import type { Design, Ruleset } from '@gt3/shared';
import type { Evaluator } from './harness.js';
import { continuousParam, geometricGears, setOverall } from './operators.js';
import { TT, type TrackRef } from './protocol.js';
import {
  COMPOUNDS,
  DRIVETRAINS,
  isLegal,
  overallRatioRange,
  range,
  TIRE_WIDTHS,
  tidy,
  type Parameter,
} from './space.js';

export const CONTINUOUS_POINTS = 11;

export interface SweepRow {
  name: string;
  parameter: Parameter;
  values: (number | string)[];
  /** Null where the design was not legal. */
  times: { track_id: string; scored_s: (number | null)[] }[];
  /** (max - min) / min over the legal values. */
  change: { track_id: string; pct: number }[];
  max: { track_id: string; pct: number };
  illegal: (number | string)[];
}

function linspace(lo: number, hi: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));
}

export function sweepDesigns(
  base: Design,
  rs: Ruleset,
): { name: string; parameter: Parameter; values: (number | string)[]; designs: Design[] }[] {
  const rows: {
    name: string;
    parameter: Parameter;
    values: (number | string)[];
    designs: Design[];
  }[] = [];
  const cont = (parameter: Parameter): void => {
    const c = continuousParam(base, parameter);
    if (!c) throw new Error(parameter);
    const values = linspace(...range(rs, c.key), CONTINUOUS_POINTS).map(
      (v) => Math.round(v * 1000) / 1000,
    );
    const designs = values.map((v) => {
      const d = structuredClone(base);
      continuousParam(d, parameter)?.set(v);
      return tidy(d, rs);
    });
    rows.push({ name: parameter, parameter, values, designs });
  };
  const disc = <T extends string | number>(
    parameter: Parameter,
    values: readonly T[],
    set: (d: Design, v: T) => void,
  ): void => {
    rows.push({
      name: parameter,
      parameter,
      values: [...values],
      designs: values.map((v) => {
        const d = structuredClone(base);
        set(d, v);
        return tidy(d, rs);
      }),
    });
  };
  const tiers = (k: 'engine_tier' | 'brake_tier'): number[] => {
    const [lo, hi] = range(rs, k);
    return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  };
  cont('wheelbase');
  cont('track_width');
  cont('weight_distribution');
  cont('roll_stiffness');
  disc('engine_tier', tiers('engine_tier'), (d, v) => (d.powertrain.engine_tier = v));
  disc('drivetrain', DRIVETRAINS, (d, v) => (d.powertrain.drivetrain = v));
  const overall = base.powertrain.gear_ratios.map((r) => r * base.powertrain.final_drive);
  const first = overall[0] ?? 10;
  const last = overall[overall.length - 1] ?? 3;
  const [cmin, cmax] = range(rs, 'gear_count');
  const counts = Array.from({ length: cmax - cmin + 1 }, (_, i) => cmin + i);
  rows.push({
    name: 'gearing: count',
    parameter: 'gearing',
    values: counts,
    designs: counts.map((n) => {
      const d = structuredClone(base);
      setOverall(d, geometricGears(n, first, last), rs);
      return tidy(d, rs);
    }),
  });
  const [gmin, gmax] = overallRatioRange(rs);
  const sLo = gmin / Math.min(...overall);
  const sHi = gmax / Math.max(...overall);
  const scales = linspace(Math.log(sLo), Math.log(sHi), CONTINUOUS_POINTS).map(
    (x) => Math.round(Math.exp(x) * 1000) / 1000,
  );
  rows.push({
    name: 'gearing: ratio scale',
    parameter: 'gearing',
    values: scales,
    designs: scales.map((s) => {
      const d = structuredClone(base);
      setOverall(
        d,
        overall.map((g) => g * s),
        rs,
      );
      return tidy(d, rs);
    }),
  });
  cont('splitter');
  cont('rear_wing');
  disc('tire_compound', COMPOUNDS, (d, v) => (d.tires.compound = v));
  disc('tire_width', TIRE_WIDTHS, (d, v) => (d.tires.width = v));
  disc('brake_tier', tiers('brake_tier'), (d, v) => (d.brakes.size_tier = v));
  cont('brake_bias');
  return rows;
}

export async function sensitivity(
  ev: Evaluator,
  base: Design,
  rs: Ruleset,
  tracks: readonly TrackRef[],
  laps: number = TT.laps,
  seed: number = TT.seed,
): Promise<SweepRow[]> {
  const rows = sweepDesigns(base, rs);
  const legal = rows.flatMap((r) => r.designs.filter((d) => isLegal(d, rs)));
  const scores = await ev.score(legal, tracks, laps, seed);
  let k = 0;
  return rows.map((r) => {
    const per = r.designs.map((d) => (isLegal(d, rs) ? scores[k++] : null));
    const times = tracks.map((t, j) => ({
      track_id: t.id,
      scored_s: per.map((s) => (s ? (s.tracks[j]?.scored_s ?? null) : null)),
    }));
    const change = times.map((t) => {
      const xs = t.scored_s.filter((x): x is number => x !== null);
      const lo = Math.min(...xs);
      const hi = Math.max(...xs);
      return { track_id: t.track_id, pct: xs.length > 1 ? ((hi - lo) / lo) * 100 : 0 };
    });
    const max = change.reduce((a, b) => (b.pct > a.pct ? b : a));
    return {
      name: r.name,
      parameter: r.parameter,
      values: r.values,
      times,
      change,
      max,
      illegal: r.values.filter((_, i) => !isLegal(r.designs[i] as Design, rs)),
    };
  });
}
