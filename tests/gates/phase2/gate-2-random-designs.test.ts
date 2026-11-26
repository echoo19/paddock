/**
 * Gate 2 (BUILD.md, Phase 2) item 3 on the canonical WASM build: 500 random valid designs
 * from QA's own seeded generator (support.ts: hand-picked corners of the legal space, then
 * random designs with every engine tier x drivetrain x gear count combination, continuous
 * parameters at a bound 30% of the time, and very short, very tall and full-range gearing),
 * each valid per validate_design, run for 3 laps on each public track. A design finishes a
 * track only with status finished and 3 laps. The gate: at least 99% finish on every track.
 *
 * Also reported, as findings: every failure with its parameters and why, penalties and
 * off-track incidents per track, the distribution of best lap against the design's own
 * theoretical lap, the worst cases, and any class of design (drivetrain, gear count, engine
 * tier, tires) that fails or runs far off its own theoretical lap systematically. Every
 * telemetry document is checked for schema validity and internal consistency.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Telemetry, TrackGeometry } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import {
  COMPOUNDS,
  DRIVETRAINS,
  SimPool,
  WIDTHS,
  countIncidents,
  describeDesign,
  fmt,
  generateDesigns,
  mean,
  missedGates,
  pctOff,
  publicTracks,
  quantile,
  ruleset,
  telemetryProblems,
  timeTrial,
  uncleanReasons,
  type GeneratedDesign,
} from './support.js';

const COUNT = 500;
const LAPS = 3;
const SEED = 20261124;
const GATE_FRACTION = 0.99;

const tracks = publicTracks();
const sim = loadWasmSim();
let designs: GeneratedDesign[] = [];
const geometry = new Map<string, TrackGeometry>();
/** results[track][design index] */
const results = new Map<string, Telemetry[]>();
let wallMs = 0;
let cpuMs = 0;
let pool: SimPool;

const finished = (t: Telemetry) => t.status === 'finished' && t.laps_completed === LAPS;
const bestPct = (t: Telemetry) =>
  t.best_lap_s !== undefined && t.theoretical_lap_s
    ? pctOff(t.best_lap_s, t.theoretical_lap_s)
    : NaN;

beforeAll(async () => {
  designs = generateDesigns(sim, COUNT, SEED);
  for (const track of tracks) geometry.set(track.id, sim.trackGeometry(track));
  pool = new SimPool();
  const started = performance.now();
  for (const track of tracks) {
    const jobs = designs.map((d) =>
      pool.call<{ telemetry: Telemetry }>(
        'runTimeTrial',
        timeTrial(d.design, track, LAPS, d.index),
      ),
    );
    const out = await Promise.all(jobs);
    cpuMs += out.reduce((a, o) => a + o.ms, 0);
    results.set(
      track.id,
      out.map((o) => o.value.telemetry),
    );
  }
  wallMs = performance.now() - started;
  console.log(
    `item 3: ${COUNT} designs x ${tracks.length} tracks x ${LAPS} laps on WASM, ${pool.size} workers: ` +
      `wall ${fmt(wallMs / 1000, 1)} s, simulator time ${fmt(cpuMs / 1000, 1)} s`,
  );
}, 900_000);

afterAll(async () => {
  await pool?.close();
});

describe('gate 2 item 3: the design generator', () => {
  it('produces 500 valid designs covering the whole legal space, corners included', () => {
    expect(designs).toHaveLength(COUNT);
    for (const d of designs)
      expect(sim.validateDesign(d.design, ruleset).valid, d.label).toBe(true);
    const keys = designs.map((d) => JSON.stringify(d.design));
    expect(new Set(keys).size).toBe(COUNT);
    const count = <T>(f: (d: GeneratedDesign) => T) => {
      const m = new Map<T, number>();
      for (const d of designs) m.set(f(d), (m.get(f(d)) ?? 0) + 1);
      return m;
    };
    const engines = count((d) => d.design.powertrain.engine_tier);
    const drivetrains = count((d) => d.design.powertrain.drivetrain);
    const gearCounts = count((d) => d.design.powertrain.gear_ratios.length);
    const compounds = count((d) => d.design.tires.compound);
    const widths = count((d) => d.design.tires.width);
    const brakes = count((d) => d.design.brakes.size_tier);
    expect([...engines.keys()].sort()).toEqual([1, 2, 3, 4, 5]);
    expect([...drivetrains.keys()].sort()).toEqual([...DRIVETRAINS].sort());
    expect([...gearCounts.keys()].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect([...compounds.keys()].sort()).toEqual([...COMPOUNDS].sort());
    expect([...widths.keys()].sort()).toEqual([...WIDTHS].sort());
    expect([...brakes.keys()].sort()).toEqual([1, 2, 3]);
    // Every engine x drivetrain x gear count combination.
    const combos = count(
      (d) =>
        `${d.design.powertrain.engine_tier}-${d.design.powertrain.drivetrain}-${d.design.powertrain.gear_ratios.length}`,
    );
    expect(combos.size).toBe(5 * 3 * 6);
    // Continuous parameters reach both bounds.
    const lim = ruleset.limits as unknown as Record<string, [number, number]>;
    const fields: [string, (d: GeneratedDesign) => number][] = [
      ['wheelbase_m', (d) => d.design.chassis.wheelbase_m],
      ['track_width_m', (d) => d.design.chassis.track_width_m],
      ['weight_dist_front_pct', (d) => d.design.chassis.weight_dist_front_pct],
      ['roll_stiffness_front_pct', (d) => d.design.chassis.roll_stiffness_front_pct],
      ['final_drive', (d) => d.design.powertrain.final_drive],
      ['front_wing_pct', (d) => d.design.aero.front_wing_pct],
      ['rear_wing_pct', (d) => d.design.aero.rear_wing_pct],
      ['brake_bias_front_pct', (d) => d.design.brakes.bias_front_pct],
      ['gear_ratio (first)', (d) => d.design.powertrain.gear_ratios[0]!],
      ['gear_ratio (last)', (d) => d.design.powertrain.gear_ratios.at(-1)!],
    ];
    const coverage: string[] = [];
    for (const [name, get] of fields) {
      const [lo, hi] = lim[name.split(' ')[0]!]!;
      const atLo = designs.filter((d) => get(d) === lo).length;
      const atHi = designs.filter((d) => get(d) === hi).length;
      coverage.push(`${name}: ${atLo} at ${lo}, ${atHi} at ${hi}`);
      expect(atLo, `${name} at its minimum`).toBeGreaterThanOrEqual(5);
      expect(atHi, `${name} at its maximum`).toBeGreaterThanOrEqual(5);
    }
    console.log(
      `designs: ${designs.filter((d) => d.kind === 'corner').length} hand-picked corners + random\n` +
        `  engine tiers ${JSON.stringify([...engines])}, drivetrains ${JSON.stringify([...drivetrains])}\n` +
        `  gear counts ${JSON.stringify([...gearCounts])}, compounds ${JSON.stringify([...compounds])}, ` +
        `widths ${JSON.stringify([...widths])}, brake tiers ${JSON.stringify([...brakes])}\n  ${coverage.join('\n  ')}`,
    );
  });
});

describe('gate 2 item 3: at least 99% of 500 random valid designs finish 3 laps on every public track', () => {
  for (const track of tracks) {
    it(track.id, () => {
      const ts = results.get(track.id)!;
      expect(ts).toHaveLength(COUNT);
      const failed = designs.filter((d) => !finished(ts[d.index]!));
      const lines = failed.map((d) => {
        // Re-run with a replay to see where and why it stopped.
        const r = sim.runTimeTrial(timeTrial(d.design, track, LAPS, d.index, true));
        const t = r.telemetry;
        const retire = r.replay!.events.find((e) => e.type === 'retire');
        const frames = r.replay!.frames[0]!;
        const last = r.replay!.frame_count - 1;
        const lap = frames[last * 12 + 8]!;
        const s = frames[last * 12 + 9]! / 100;
        const timeLimit = 300 * LAPS;
        const why =
          retire && retire.t_s >= timeLimit - 0.01
            ? `time limit (${timeLimit} s)`
            : `no progress for 20 s (retired at ${fmt(retire?.t_s ?? NaN, 1)} s)`;
        return (
          `  #${d.index} ${d.label} (${d.kind}): ${t.status}, ${t.laps_completed} laps, ${why}, stopped in lap ${lap + 1} at ${fmt(s, 1)} m; ` +
          `theoretical ${t.theoretical_lap_s} s, laps ${t.laps.map((l) => l.time_s).join(' ')}; ` +
          `incidents ${t.incidents.map((i) => i.type).join(',')}\n    ${describeDesign(d.design)}`
        );
      });
      const ok = COUNT - failed.length;
      const penalised = ts.filter((t) => (t.penalty_s ?? 0) > 0).length;
      const offTrack = ts.filter((t) => countIncidents(t, 'off_track') > 0).length;
      const spins = ts.filter((t) => countIncidents(t, 'spin') > 0).length;
      const gates = ts.filter((t) => missedGates(t) > 0).length;
      // Reported, not gated (item 3 asks for finishing): runs with every lap clean.
      const clean = ts.filter(
        (t) => finished(t) && t.laps.every((l) => uncleanReasons(t, l.lap).length === 0),
      ).length;
      console.log(
        `${track.id}: ${ok}/${COUNT} finished ${LAPS} laps (${fmt((100 * ok) / COUNT, 1)}%), ` +
          `${clean} with every lap clean; ` +
          `${penalised} took a track-limits penalty, ${offTrack} had an off_track incident, ` +
          `${spins} spun, ${gates} missed a gate` +
          (lines.length ? `\n failures:\n${lines.join('\n')}` : ''),
      );
      expect(ok).toBeGreaterThanOrEqual(Math.ceil(GATE_FRACTION * COUNT));
    });
  }
});

describe('gate 2 item 3: telemetry from every run is schema-valid and consistent', () => {
  for (const track of tracks) {
    it(track.id, () => {
      const g = geometry.get(track.id)!;
      const problems = results
        .get(track.id)!
        .flatMap((t, i) =>
          telemetryProblems(t, g, { laps: LAPS, seed: i }).map((p) => `#${i}: ${p}`),
        );
      expect(problems.slice(0, 20)).toEqual([]);
    });
  }
});

describe('gate 2 item 3 findings: lap time against each design own theoretical lap', () => {
  it('distribution, worst cases, and classes of design', () => {
    const report: string[] = [];
    for (const track of tracks) {
      const ts = results.get(track.id)!;
      const rows = designs
        .map((d) => ({ d, t: ts[d.index]!, pct: bestPct(ts[d.index]!) }))
        .filter((r) => finished(r.t) && Number.isFinite(r.pct));
      const pcts = rows.map((r) => r.pct);
      report.push(
        `${track.id}: best flying lap vs theoretical over ${rows.length} finishers: ` +
          `min ${fmt(Math.min(...pcts))}%, median ${fmt(quantile(pcts, 0.5))}%, p90 ${fmt(quantile(pcts, 0.9))}%, ` +
          `p99 ${fmt(quantile(pcts, 0.99))}%, max ${fmt(Math.max(...pcts))}%; over 3%: ${pcts.filter((p) => p > 3).length}`,
      );
      // Every design more than 3% off its own theoretical lap, and at least the five worst.
      const sorted = [...rows].sort((a, b) => b.pct - a.pct);
      const worst = sorted.slice(0, Math.max(5, sorted.filter((r) => r.pct > 3).length));
      for (const w of worst) {
        report.push(
          `  ${fmt(w.pct)}% #${w.d.index} ${w.d.label}: best ${w.t.best_lap_s} vs ${w.t.theoretical_lap_s}; ` +
            `incidents ${w.t.incidents.map((i) => i.type).join(',') || 'none'}\n    ${describeDesign(w.d.design)}`,
        );
      }
      expect(rows.length).toBeGreaterThan(0);
    }
    // Classes: finish rate over all tracks and the spread of percent off theoretical.
    const classes: [string, (d: GeneratedDesign) => string][] = [
      ['drivetrain', (d) => d.design.powertrain.drivetrain],
      ['gears', (d) => String(d.design.powertrain.gear_ratios.length)],
      ['engine tier', (d) => String(d.design.powertrain.engine_tier)],
      ['compound', (d) => d.design.tires.compound],
      ['tire width', (d) => d.design.tires.width],
      ['brake tier', (d) => String(d.design.brakes.size_tier)],
    ];
    for (const [name, key] of classes) {
      const groups = new Map<string, { runs: number; fin: number; pcts: number[] }>();
      for (const track of tracks) {
        const ts = results.get(track.id)!;
        for (const d of designs) {
          const g = groups.get(key(d)) ?? { runs: 0, fin: 0, pcts: [] };
          const t = ts[d.index]!;
          g.runs++;
          if (finished(t)) {
            g.fin++;
            if (Number.isFinite(bestPct(t))) g.pcts.push(bestPct(t));
          }
          groups.set(key(d), g);
        }
      }
      const parts = [...groups.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(
          ([k, g]) =>
            `${k}: ${g.fin}/${g.runs} finished, mean ${fmt(mean(g.pcts))}%, median ${fmt(quantile(g.pcts, 0.5))}%, p90 ${fmt(quantile(g.pcts, 0.9))}%, max ${fmt(Math.max(...g.pcts))}%`,
        );
      report.push(`by ${name}:\n  ${parts.join('\n  ')}`);
    }
    console.log(report.join('\n'));
  });
});
