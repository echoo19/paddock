/**
 * Gate 2 (BUILD.md, Phase 2) item 4 on the canonical WASM build: 50 generated tracks, the
 * reference car finishes all of them (3 laps each).
 *
 * The seeds are QA's choice: small seeds, powers of two and their neighbours, both ends of the
 * u32 range, and seeded random u32 values. Each track must be generated deterministically,
 * match track.schema.json with `kind: "generated"` and its generator block, pass the
 * simulator's own track validation (`track_geometry` succeeds and matches its schema), put the
 * start line on a straight at least 30 m from any corner (SIM_API.md), and stay within the
 * generator's documented envelope (DECISIONS.md 2026-11-24: 10 to 14 m wide, at least 5
 * corners turning both ways, at most 2.6 km; the "tightest bend 14 m" there is reported, since
 * the generator's own doc says "near 14 m or wider"). Reported: lap length,
 * corner count, percent off theoretical, and how different the tracks are from each other.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Telemetry, Track, TrackGeometry } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import {
  Rng,
  SimPool,
  assertSchema,
  countIncidents,
  fmt,
  mean,
  pctOff,
  quantile,
  referenceDesign,
  telemetryProblems,
  timeTrial,
  uncleanReasons,
} from './support.js';

const LAPS = 3;
const FIXED_SEEDS = [
  0, 1, 2, 3, 4, 5, 6, 7, 42, 99, 255, 256, 1000, 4096, 31337, 65535, 65536, 99999, 123456, 777777,
  1000000, 8675309, 16777216, 123456789, 987654321, 1234567890, 2147483646, 2147483647, 2147483648,
  2147483649, 3000000000, 3141592653, 4000000000, 4294967293, 4294967294, 4294967295,
];

function chooseSeeds(): number[] {
  const seeds = new Set(FIXED_SEEDS);
  const rng = new Rng(0xc0ffee);
  while (seeds.size < 50) seeds.add(Math.floor(rng.unit() * 4294967296));
  return [...seeds];
}

const seeds = chooseSeeds();
const sim = loadWasmSim();
interface Row {
  seed: number;
  track: Track;
  geom: TrackGeometry;
  t: Telemetry;
}
const rows: Row[] = [];
let pool: SimPool;
let wallMs = 0;

beforeAll(async () => {
  pool = new SimPool();
  const started = performance.now();
  const tracks = await Promise.all(seeds.map((s) => pool.call<Track>('generateTrack', s)));
  const geoms = await Promise.all(
    tracks.map((t) => pool.call<TrackGeometry>('trackGeometry', t.value)),
  );
  const runs = await Promise.all(
    tracks.map((t, i) =>
      pool.call<{ telemetry: Telemetry }>(
        'runTimeTrial',
        timeTrial(referenceDesign, t.value, LAPS, seeds[i]),
      ),
    ),
  );
  wallMs = performance.now() - started;
  seeds.forEach((seed, i) =>
    rows.push({
      seed,
      track: tracks[i]!.value,
      geom: geoms[i]!.value,
      t: runs[i]!.value.telemetry,
    }),
  );
  console.log(
    `item 4: ${seeds.length} generated tracks, ${LAPS} laps each, wall ${fmt(wallMs / 1000, 1)} s`,
  );
}, 600_000);

afterAll(async () => {
  await pool?.close();
});

describe('gate 2 item 4: generated tracks', () => {
  it('uses 50 distinct seeds including large ones', () => {
    expect(new Set(seeds).size).toBe(50);
    expect(seeds.filter((s) => s >= 2 ** 31).length).toBeGreaterThanOrEqual(10);
    expect(seeds).toContain(4294967295);
  });

  it('are deterministic, schema-valid, and accepted by the simulator', () => {
    for (const { seed, track, geom } of rows) {
      expect(JSON.stringify(sim.generateTrack(seed)), `seed ${seed}`).toBe(JSON.stringify(track));
      assertSchema('track', track, `generated ${seed}`);
      expect(track.kind).toBe('generated');
      expect(track.id).toBe(`gen-1-${seed}`);
      expect(track.generator).toEqual({ version: 1, seed });
      assertSchema('track-geometry', geom, `geometry ${seed}`);
      expect(geom.track_id).toBe(track.id);
      // The geometry this process computes equals the worker's.
      expect(JSON.stringify(sim.trackGeometry(track))).toBe(JSON.stringify(geom));
    }
  });

  it('put the start on a straight, 30 m from any corner, and stay in the documented envelope', () => {
    for (const { seed, track, geom } of rows) {
      const label = `seed ${seed}`;
      for (const c of geom.corners) {
        const d = (s: number) => Math.min(s, geom.length_m - s);
        expect(d(c.start_m), `${label} corner ${c.id} start`).toBeGreaterThanOrEqual(30);
        expect(d(c.end_m), `${label} corner ${c.id} end`).toBeGreaterThanOrEqual(30);
      }
      expect(track.width_m, label).toBeGreaterThanOrEqual(10);
      expect(track.width_m, label).toBeLessThanOrEqual(14);
      expect(geom.length_m, label).toBeLessThanOrEqual(2600);
      expect(geom.corners.length, label).toBeGreaterThanOrEqual(5);
      expect(new Set(geom.corners.map((c) => c.direction)).size, label).toBe(2);
      // SIM_API.md / PHYSICS.md section 9: no bend tighter than half the width plus 1 m.
      const tightest = Math.min(...geom.corners.map((c) => c.min_radius_m));
      expect(tightest, label).toBeGreaterThanOrEqual(track.width_m / 2 + 1);
    }
    // DECISIONS.md says "tightest bend 14 m"; the generator's own doc says "near 14 m or
    // wider". Reported, not asserted.
    const under = rows
      .map((r) => ({ seed: r.seed, r: Math.min(...r.geom.corners.map((c) => c.min_radius_m)) }))
      .filter((x) => x.r < 14);
    console.log(
      `tracks whose tightest corner is under 14 m: ${under.length}/${rows.length} ` +
        `(${under.map((x) => `${x.seed}: ${fmt(x.r, 2)} m`).join(', ')})`,
    );
  });

  it('the reference car finishes all 50 (3 laps each)', () => {
    const lines: string[] = [];
    const failed: string[] = [];
    for (const { seed, geom, t } of rows) {
      const flying = t.laps.slice(1).map((l) => pctOff(l.time_s, t.theoretical_lap_s!));
      const unclean = t.laps.flatMap((l) => uncleanReasons(t, l.lap));
      lines.push(
        `  ${String(seed).padStart(10)}: ${fmt(geom.length_m, 0)} m, ${track_width(rows, seed)} m wide, ` +
          `${geom.corners.length} corners (min radius ${fmt(Math.min(...geom.corners.map((c) => c.min_radius_m)), 1)} m), ` +
          `${t.status} ${t.laps_completed}/${LAPS}, best ${t.best_lap_s} vs theoretical ${t.theoretical_lap_s} ` +
          `(${fmt(Math.max(...flying))}% worst flying lap)${unclean.length ? `, UNCLEAN: ${unclean.join('; ')}` : ''}` +
          `${t.penalty_s ? `, penalty ${t.penalty_s}` : ''}`,
      );
      if (t.status !== 'finished' || t.laps_completed !== LAPS)
        failed.push(`seed ${seed}: ${t.status} ${t.laps_completed}`);
    }
    const pcts = rows.flatMap((r) =>
      r.t.laps.slice(1).map((l) => pctOff(l.time_s, r.t.theoretical_lap_s!)),
    );
    const unclean = rows.filter((r) => r.t.laps.some((l) => uncleanReasons(r.t, l.lap).length));
    console.log(
      `${lines.join('\n')}\nflying laps vs theoretical over all tracks: min ${fmt(Math.min(...pcts))}%, ` +
        `median ${fmt(quantile(pcts, 0.5))}%, max ${fmt(Math.max(...pcts))}%; tracks with an unclean lap: ${unclean.length}; ` +
        `lockups ${rows.reduce((a, r) => a + countIncidents(r.t, 'lockup'), 0)}, ` +
        `wheelspin ${rows.reduce((a, r) => a + countIncidents(r.t, 'wheelspin'), 0)}`,
    );
    expect(failed).toEqual([]);
  });

  it('telemetry is schema-valid and consistent on every generated track', () => {
    const problems = rows.flatMap((r) =>
      telemetryProblems(r.t, r.geom, { laps: LAPS, seed: r.seed }).map(
        (p) => `seed ${r.seed}: ${p}`,
      ),
    );
    expect(problems).toEqual([]);
  });

  it('are meaningfully different from each other', () => {
    const shapes = rows.map((r) => JSON.stringify(r.track.control_points));
    expect(new Set(shapes).size).toBe(rows.length);
    const lengths = rows.map((r) => r.geom.length_m);
    const corners = rows.map((r) => r.geom.corners.length);
    const turning = rows.map((r) => r.geom.corners.reduce((a, c) => a + c.angle_deg, 0));
    const lapTimes = rows.map((r) => r.t.best_lap_s!);
    // No two tracks share a length to 1 m and a corner count and a lap time to 0.1 s.
    const signatures = new Set(
      rows.map(
        (r, i) => `${Math.round(lengths[i]!)}-${corners[i]}-${Math.round(lapTimes[i]! * 10)}`,
      ),
    );
    const spread = (xs: number[]) =>
      `${fmt(Math.min(...xs), 0)} to ${fmt(Math.max(...xs), 0)} (mean ${fmt(mean(xs), 0)})`;
    console.log(
      `lengths ${spread(lengths)} m; corners ${Math.min(...corners)} to ${Math.max(...corners)} ` +
        `(${new Set(corners).size} distinct counts); total cornering ${spread(turning)} deg; ` +
        `widths ${[...new Set(rows.map((r) => r.track.width_m))].sort((a, b) => a - b).join(', ')} m; ` +
        `reference best lap ${spread(lapTimes)} s; distinct signatures ${signatures.size}/${rows.length}`,
    );
    expect(signatures.size).toBe(rows.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeGreaterThan(300);
    expect(new Set(corners).size).toBeGreaterThanOrEqual(3);
    expect(Math.max(...lapTimes) / Math.min(...lapTimes)).toBeGreaterThan(1.2);
  });
});

function track_width(all: Row[], seed: number): number {
  return all.find((r) => r.seed === seed)!.track.width_m;
}
