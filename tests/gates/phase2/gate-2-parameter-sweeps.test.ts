/**
 * A first look at whether each design parameter can matter (BUILD.md Phase 3 asks that every
 * parameter change lap time by at least 0.5% on at least one track; that is Phase 3's gate,
 * not this one). From the reference car, each parameter is swept across its full legal range
 * one at a time on the canonical WASM build, 2 laps per public track, and the best lap is
 * compared. Asserted here: every one-parameter variant of the reference car is valid and
 * finishes on every public track with a clean last lap and consistent telemetry. Reported: the largest best-lap change
 * per parameter and track, and which setting was quickest.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Design, Telemetry, TrackGeometry } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import {
  SimPool,
  fmt,
  publicTracks,
  referenceDesign,
  ruleset,
  telemetryProblems,
  timeTrial,
  uncleanReasons,
} from './support.js';

const LAPS = 2;
type Edit = (d: Design) => void;

const lim = ruleset.limits as unknown as Record<string, [number, number]>;
const spread = (name: string, n = 5): number[] => {
  const [lo, hi] = lim[name]!;
  return Array.from(
    { length: n },
    (_, i) => Math.round((lo + ((hi - lo) * i) / (n - 1)) * 1000) / 1000,
  );
};
const refRatios = referenceDesign.powertrain.gear_ratios;

/** Gear sets of 1 to 6 gears spanning the reference car's first to last ratio. */
function gearSet(n: number): number[] {
  if (n === 1) return [1.65];
  const [first, last] = [refRatios[0]!, refRatios.at(-1)!];
  return Array.from(
    { length: n },
    (_, i) => Math.round(first * (last / first) ** (i / (n - 1)) * 1000) / 1000,
  );
}

const sweeps: { param: string; values: { label: string; edit: Edit }[] }[] = [
  ...(
    [
      ['wheelbase_m', 'chassis'],
      ['track_width_m', 'chassis'],
      ['weight_dist_front_pct', 'chassis'],
      ['roll_stiffness_front_pct', 'chassis'],
    ] as const
  ).map(([name, group]) => ({
    param: name,
    values: spread(name).map((v) => ({
      label: String(v),
      edit: (d: Design) => {
        (d[group] as Record<string, number>)[name] = v;
      },
    })),
  })),
  {
    // The reference car with a tier 5 engine is over the budget cap under the frozen prices, so
    // that one cell pays for it with hard tires, the smallest single change that fits. It is
    // labelled so the report does not read it as a one-parameter change.
    param: 'engine_tier',
    values: [1, 2, 3, 4, 5].map((v) => {
      const plain: Edit = (d) => void (d.powertrain.engine_tier = v);
      const probe = structuredClone(referenceDesign);
      plain(probe);
      if (loadWasmSim().validateDesign(probe, ruleset).valid)
        return { label: String(v), edit: plain };
      return {
        label: `${v} (hard tires to fit the cap)`,
        edit: (d: Design) => {
          plain(d);
          d.tires.compound = 'hard';
        },
      };
    }),
  },
  {
    param: 'drivetrain',
    values: ['FWD', 'RWD', 'AWD'].map((v) => ({
      label: v,
      edit: (d) => void (d.powertrain.drivetrain = v as Design['powertrain']['drivetrain']),
    })),
  },
  {
    param: 'gear count',
    values: [1, 2, 3, 4, 5, 6].map((n) => ({
      label: `${n} [${gearSet(n).join(' ')}]`,
      edit: (d) => void (d.powertrain.gear_ratios = gearSet(n)),
    })),
  },
  {
    param: 'gear ratio scale',
    values: [0.6, 0.8, 1, 1.2, 1.4].map((k) => ({
      label: `x${k}`,
      edit: (d) =>
        void (d.powertrain.gear_ratios = refRatios.map((r) => Math.round(r * k * 1000) / 1000)),
    })),
  },
  {
    param: 'final_drive',
    values: spread('final_drive').map((v) => ({
      label: String(v),
      edit: (d) => void (d.powertrain.final_drive = v),
    })),
  },
  {
    param: 'front_wing_pct',
    values: spread('front_wing_pct').map((v) => ({
      label: String(v),
      edit: (d) => void (d.aero.front_wing_pct = v),
    })),
  },
  {
    param: 'rear_wing_pct',
    values: spread('rear_wing_pct').map((v) => ({
      label: String(v),
      edit: (d) => void (d.aero.rear_wing_pct = v),
    })),
  },
  {
    param: 'tire compound',
    values: ['soft', 'medium', 'hard'].map((v) => ({
      label: v,
      edit: (d) => void (d.tires.compound = v as Design['tires']['compound']),
    })),
  },
  {
    param: 'tire width',
    values: ['narrow', 'standard', 'wide'].map((v) => ({
      label: v,
      edit: (d) => void (d.tires.width = v as Design['tires']['width']),
    })),
  },
  {
    param: 'brake tier',
    values: [1, 2, 3].map((v) => ({
      label: String(v),
      edit: (d) => void (d.brakes.size_tier = v),
    })),
  },
  {
    param: 'brake_bias_front_pct',
    values: spread('brake_bias_front_pct').map((v) => ({
      label: String(v),
      edit: (d) => void (d.brakes.bias_front_pct = v),
    })),
  },
];

const tracks = publicTracks();
const sim = loadWasmSim();
let pool: SimPool;
const geometry = new Map<string, TrackGeometry>();
interface Cell {
  param: string;
  label: string;
  design: Design;
  byTrack: Map<string, Telemetry>;
}
const cells: Cell[] = [];

beforeAll(async () => {
  pool = new SimPool();
  for (const track of tracks) geometry.set(track.id, sim.trackGeometry(track));
  for (const s of sweeps) {
    for (const v of s.values) {
      const design = structuredClone(referenceDesign);
      v.edit(design);
      cells.push({ param: s.param, label: v.label, design, byTrack: new Map() });
    }
  }
  await Promise.all(
    cells.flatMap((c) =>
      tracks.map(async (track) => {
        const r = await pool.call<{ telemetry: Telemetry }>(
          'runTimeTrial',
          timeTrial(c.design, track, LAPS),
        );
        c.byTrack.set(track.id, r.value.telemetry);
      }),
    ),
  );
}, 600_000);

afterAll(async () => {
  await pool?.close();
});

describe('gate 2 findings: one-at-a-time parameter sweeps from the reference car', () => {
  it('every one-parameter variant is valid and finishes with a clean best lap on every track', () => {
    const problems: string[] = [];
    for (const c of cells) {
      const v = sim.validateDesign(c.design, ruleset);
      if (!v.valid) problems.push(`${c.param}=${c.label}: invalid ${JSON.stringify(v.errors)}`);
      for (const track of tracks) {
        const t = c.byTrack.get(track.id)!;
        for (const p of telemetryProblems(t, geometry.get(track.id)!, { laps: LAPS, seed: 1 })) {
          problems.push(`${c.param}=${c.label} on ${track.id}: ${p}`);
        }
        if (t.status !== 'finished')
          problems.push(`${c.param}=${c.label} on ${track.id}: ${t.status}`);
        else if (uncleanReasons(t, LAPS).length)
          problems.push(
            `${c.param}=${c.label} on ${track.id}: ${uncleanReasons(t, LAPS).join('; ')}`,
          );
      }
    }
    expect(problems).toEqual([]);
  });

  it('reports the largest best-lap change per parameter and track', () => {
    const lines: string[] = [];
    const header = `${'parameter'.padEnd(26)}${tracks.map((t) => t.id.padStart(34)).join('')}`;
    lines.push(header);
    let dead = 0;
    for (const s of sweeps) {
      const mine = cells.filter((c) => c.param === s.param);
      const parts = tracks.map((track) => {
        const times = mine.map((c) => ({
          label: c.label,
          best: c.byTrack.get(track.id)!.best_lap_s!,
        }));
        const best = times.reduce((a, b) => (b.best < a.best ? b : a));
        const worst = times.reduce((a, b) => (b.best > a.best ? b : a));
        const change = (100 * (worst.best - best.best)) / best.best;
        return { change, text: `${fmt(change)}% (best ${best.label.split(' ')[0]})` };
      });
      if (parts.every((p) => p.change < 0.5)) dead++;
      lines.push(`${s.param.padEnd(26)}${parts.map((p) => p.text.padStart(34)).join('')}`);
    }
    lines.push(`parameters under 0.5% on every track: ${dead} of ${sweeps.length}`);
    console.log(lines.join('\n'));
    expect(cells.length).toBeGreaterThan(50);
  });
});
