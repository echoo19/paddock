/**
 * Archetype study, a tuning aid: for each objective and each fixed engine
 * tier and drivetrain, a coordinate search from a plain starting car finds the
 * best design of that archetype. If one archetype wins everywhere by a wide
 * margin, the costs are off; if the best archetype changes with the track,
 * the tracks pull designs apart.
 */
import type { Design, Ruleset } from '@paddock/shared';
import type { Evaluator } from './harness.js';
import { applyFixed, repair, type Fixed } from './operators.js';
import { canonicalJson, TT, type TrackRef } from './protocol.js';
import { fitWings, polish, type Scored } from './optimizer.js';
import { Rng } from './rng.js';
import { performanceOnly, tidy } from './space.js';

export function plainCar(rs: Ruleset): Design {
  return {
    ruleset: rs.id as Design['ruleset'],
    chassis: {
      wheelbase_m: 2.6,
      track_width_m: 1.65,
      weight_dist_front_pct: 47,
      roll_stiffness_front_pct: 52,
    },
    powertrain: {
      engine_tier: 3,
      drivetrain: 'RWD',
      gear_ratios: [3.2, 2.3, 1.75, 1.4, 1.15, 0.95],
      final_drive: 3.6,
    },
    aero: { front_wing_pct: 50, rear_wing_pct: 50 },
    tires: { compound: 'medium', width: 'standard' },
    brakes: { size_tier: 2, bias_front_pct: 60 },
  };
}

export interface StudyRow {
  objective: string;
  fixed: Fixed;
  total_s: number;
  design: Design;
}

export async function archetypeStudy(
  ev: Evaluator,
  rs: Ruleset,
  objectives: { name: string; tracks: TrackRef[] }[],
  archetypes: Fixed[],
  steps: readonly number[] = [0.08, 0.03, 0.01],
  log: (m: string) => void = () => {},
): Promise<StudyRow[]> {
  const rows: StudyRow[] = [];
  for (const obj of objectives) {
    for (const fixed of archetypes) {
      const seen = new Set<string>();
      const evalNew = async (ds: Design[]): Promise<Scored[]> => {
        const s = await ev.score(ds, obj.tracks, TT.laps, TT.seed);
        return ds.map((design, i) => ({ design, total_s: s[i]?.total_s ?? Infinity }));
      };
      let start = applyFixed(tidy(plainCar(rs), rs), fixed);
      start = fitWings(start, rs) ?? start;
      const legal = repair(start, new Rng(1), rs, fixed);
      if (!legal) {
        log(`${obj.name} ${JSON.stringify(fixed)}: no legal start`);
        continue;
      }
      seen.add(canonicalJson(performanceOnly(legal)));
      const [first] = await evalNew([legal]);
      const res = await polish(first as Scored, rs, fixed, seen, evalNew, steps);
      rows.push({ objective: obj.name, fixed, total_s: res.best.total_s, design: res.best.design });
      log(
        `${obj.name} ${JSON.stringify(fixed)}: ${res.best.total_s.toFixed(3)} (${res.passes} passes)`,
      );
    }
  }
  return rows;
}
