/**
 * Gate 2 (BUILD.md, Phase 2) items 1 and 2 on the canonical WASM build, plus the supporting
 * checks that need only the reference car:
 *
 * - Item 1: the reference car (schemas/examples/design.reference.json) completes 10 clean laps
 *   on each public track. Clean: status finished, no off_track, track_limits, spin or contact
 *   incident on any lap, and no penalty. Lockup and wheelspin do not make a lap unclean.
 * - Item 2: its lap time is within 3% of the theoretical speed-profile lap time
 *   (`theoretical_lap_s`), measured on flying laps (lap 2 on; lap 1 has the standing start,
 *   reported separately).
 * - Supporting: public tracks and their geometry match the schemas and SPEC ("one tight and
 *   technical, one high-speed, one mixed"); telemetry and replays are schema-valid and
 *   internally consistent; time trials are deterministic (byte-identical responses, also in
 *   two fresh processes), independent of the seed, cosmetics, `car_id`, `name` and
 *   `record_replay` except for the hash where the request is hashed; and the theoretical lap
 *   does not depend on where the start line is.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SimError,
  type Design,
  type SimEngine,
  type Telemetry,
  type Track,
  type TrackGeometry,
} from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import {
  assertSchema,
  countIncidents,
  fmt,
  mean,
  pctOff,
  publicTracks,
  referenceDesign,
  replayProblems,
  repoRoot,
  ruleset,
  telemetryProblems,
  timeTrial,
  uncleanReasons,
} from './support.js';

const LAPS = 10;
const GATE_PCT = 3;

let sim: SimEngine;
const tracks = publicTracks();
const geometry = new Map<string, TrackGeometry>();
const runs = new Map<
  string,
  { t: Telemetry; replay: NonNullable<ReturnType<SimEngine['runTimeTrial']>['replay']> }
>();

beforeAll(() => {
  sim = loadWasmSim();
  for (const track of tracks) {
    geometry.set(track.id, sim.trackGeometry(track));
    const r = sim.runTimeTrial(timeTrial(referenceDesign, track, LAPS, 1, true));
    if (!r.replay) throw new Error('replay not recorded');
    runs.set(track.id, { t: r.telemetry, replay: r.replay });
  }
}, 300_000);

describe('gate 2: public tracks', () => {
  it('are three schema-valid tracks the simulator accepts: one tight, one fast, one mixed', () => {
    expect(tracks).toHaveLength(3);
    expect(tracks.map((t) => t.kind).sort()).toEqual(['fast', 'mixed', 'tight']);
    for (const track of tracks) {
      assertSchema('track', track, track.id);
      const g = geometry.get(track.id)!;
      assertSchema('track-geometry', g, `${track.id} geometry`);
      expect(g.track_id).toBe(track.id);
      // SIM_API.md: the start line is on a straight, at least 30 m from any corner.
      for (const c of g.corners) {
        const dist = (s: number) => Math.min(s, g.length_m - s);
        expect(dist(c.start_m), `${track.id} corner ${c.id} start`).toBeGreaterThanOrEqual(30);
        expect(dist(c.end_m), `${track.id} corner ${c.id} end`).toBeGreaterThanOrEqual(30);
      }
      console.log(
        `${track.id} (${track.kind}): ${fmt(g.length_m, 1)} m, ${g.width_m} m wide, ` +
          `${g.corners.length} corners, tightest radius ${fmt(Math.min(...g.corners.map((c) => c.min_radius_m)), 1)} m`,
      );
    }
  });

  it('the tight track has the tightest corners and the fast track the highest top speed', () => {
    const byKind = (kind: string) => tracks.find((t) => t.kind === kind)!;
    const radius = (t: Track) => {
      const g = geometry.get(t.id)!;
      return mean(g.corners.map((c) => c.min_radius_m));
    };
    const avgSpeed = (t: Track) => {
      const run = runs.get(t.id)!.t;
      return geometry.get(t.id)!.length_m / run.best_lap_s!;
    };
    expect(radius(byKind('tight'))).toBeLessThan(radius(byKind('fast')));
    expect(avgSpeed(byKind('fast'))).toBeGreaterThan(avgSpeed(byKind('mixed')));
    expect(avgSpeed(byKind('mixed'))).toBeGreaterThan(avgSpeed(byKind('tight')));
    for (const t of tracks) {
      console.log(
        `${t.id}: mean corner radius ${fmt(radius(t), 1)} m, reference average ${fmt(avgSpeed(t) * 3.6, 1)} km/h`,
      );
    }
  });
});

describe('gate 2 item 1: the reference car completes 10 clean laps on each public track', () => {
  for (const track of tracks) {
    it(track.id, () => {
      const { t } = runs.get(track.id)!;
      const lockups = countIncidents(t, 'lockup');
      const wheelspin = countIncidents(t, 'wheelspin');
      console.log(
        `${track.id}: ${t.status}, ${t.laps_completed}/${LAPS} laps, total ${t.total_time_s} s, ` +
          `penalty ${t.penalty_s ?? 0} s; lockup ${lockups}, wheelspin ${wheelspin}, incidents ${t.incidents.length}\n` +
          `  laps: ${t.laps.map((l) => l.time_s.toFixed(3)).join(' ')}`,
      );
      expect(t.status).toBe('finished');
      expect(t.laps_completed).toBe(LAPS);
      expect(t.penalty_s).toBeUndefined();
      const unclean = t.laps.flatMap((l) => uncleanReasons(t, l.lap));
      expect(unclean).toEqual([]);
    });
  }
});

describe('gate 2 item 2: lap time within 3% of the theoretical speed-profile lap', () => {
  for (const track of tracks) {
    it(track.id, () => {
      const { t } = runs.get(track.id)!;
      const theo = t.theoretical_lap_s!;
      // The export gives the number the telemetry reports (telemetry rounds times to 1 ms).
      const exported = sim.theoreticalLap({ design: referenceDesign, ruleset, track }).lap_time_s;
      expect(Math.round(exported * 1000) / 1000).toBe(theo);
      const flying = t.laps.slice(1).map((l) => pctOff(l.time_s, theo));
      const lap1 = pctOff(t.laps[0]!.time_s, theo);
      console.log(
        `${track.id}: theoretical ${theo} s; flying laps vs theoretical: best ${fmt(Math.min(...flying))}%, ` +
          `worst ${fmt(Math.max(...flying))}%, mean ${fmt(mean(flying))}%; lap 1 (standing start) ${fmt(lap1)}%`,
      );
      expect(flying).toHaveLength(LAPS - 1);
      for (const pct of flying) expect(Math.abs(pct)).toBeLessThanOrEqual(GATE_PCT);
      // The car never beats its own grip-limited profile by more than rounding.
      expect(Math.min(...flying)).toBeGreaterThan(-0.05);
    });
  }
});

describe('gate 2: telemetry and replays are schema-valid and consistent', () => {
  for (const track of tracks) {
    it(track.id, () => {
      const { t, replay } = runs.get(track.id)!;
      const g = geometry.get(track.id)!;
      expect(telemetryProblems(t, g, { laps: LAPS, seed: 1 })).toEqual([]);
      expect(replayProblems(replay, t, g)).toEqual([]);
      // Reference flying laps carry every corner of the geometry.
      expect(t.corners.map((c) => c.corner_id)).toEqual(g.corners.map((c) => c.id));
      expect(t.trace!.lap).toBeGreaterThan(1);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Determinism and invariances
// ---------------------------------------------------------------------------------------------

const requireRaw = createRequire(import.meta.url);
interface RawWasm {
  run_time_trial(json: string): string;
  sim_version(): string;
}
const rawWasm = (): RawWasm =>
  requireRaw(join(repoRoot, 'crates', 'sim-wasm', 'pkg', 'sim_wasm.js')) as RawWasm;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Telemetry without the fields a request change is allowed to move. */
function strip(t: Telemetry, keys: (keyof Telemetry)[]): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...t };
  for (const k of keys) delete copy[k];
  return copy;
}

describe('gate 2: determinism', () => {
  const requests = () => tracks.map((track) => timeTrial(referenceDesign, track, 2, 7, true));

  it('the same request twice gives byte-identical output, in this process and two fresh ones', () => {
    const wasm = rawWasm();
    const local = requests().map((req) => {
      const a = wasm.run_time_trial(JSON.stringify(req));
      const b = wasm.run_time_trial(JSON.stringify(req));
      expect(a).toBe(b);
      const parsed = JSON.parse(a) as { ok: boolean; value: { telemetry: Telemetry } };
      expect(parsed.ok).toBe(true);
      return {
        version: wasm.sim_version(),
        sha256: sha(a),
        replay_hash: parsed.value.telemetry.replay_hash,
      };
    });
    const child = () => {
      const out = spawnSync(process.execPath, [join(import.meta.dirname, 'tt-child.mjs')], {
        input: JSON.stringify(requests()),
        cwd: join(repoRoot, 'tests'),
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
      });
      expect(out.status, out.stderr).toBe(0);
      return JSON.parse(out.stdout) as typeof local;
    };
    expect(child()).toEqual(local);
    expect(child()).toEqual(local);
  });

  it('record_replay: false gives the same telemetry and replay hash', () => {
    for (const track of tracks) {
      const withReplay = sim.runTimeTrial(timeTrial(referenceDesign, track, 2, 7, true));
      const without = sim.runTimeTrial(timeTrial(referenceDesign, track, 2, 7, false));
      expect(without.replay).toBeUndefined();
      expect(JSON.stringify(without.telemetry)).toBe(JSON.stringify(withReplay.telemetry));
      expect(withReplay.replay!.hash).toBe(without.telemetry.replay_hash);
    }
  });

  it('the seed does not change a time trial (only the hash of the request)', () => {
    for (const track of tracks) {
      const base = sim.runTimeTrial(timeTrial(referenceDesign, track, 2, 0, true));
      for (const seed of [1, 12345, 2 ** 31, 4294967295]) {
        const other = sim.runTimeTrial(timeTrial(referenceDesign, track, 2, seed, true));
        expect(other.telemetry.seed).toBe(seed);
        expect(strip(other.telemetry, ['seed', 'replay_hash'])).toEqual(
          strip(base.telemetry, ['seed', 'replay_hash']),
        );
        expect(other.replay!.frames).toEqual(base.replay!.frames);
        expect(other.replay!.events).toEqual(base.replay!.events);
        expect(other.telemetry.replay_hash).not.toBe(base.telemetry.replay_hash);
      }
    }
  });

  it('cosmetic fields, car_id and name do not change a time trial', () => {
    const track = tracks[0]!;
    const base = sim.runTimeTrial(timeTrial(referenceDesign, track, 2, 3, true));
    const variants: {
      label: string;
      design: Design;
      extra?: { car_id?: string; name?: string };
    }[] = [];
    const noCosmetic = structuredClone(referenceDesign) as Design & { cosmetic?: unknown };
    delete noCosmetic.cosmetic;
    variants.push({ label: 'no cosmetic block', design: noCosmetic });
    const restyled = structuredClone(referenceDesign);
    restyled.cosmetic = {
      name: 'Something Else Entirely',
      body_style: 'wedge',
      primary_color: '#000000',
      secondary_color: '#ffffff',
      accent_color: '#123456',
      number: 99,
    };
    variants.push({ label: 'other cosmetics', design: restyled });
    variants.push({
      label: 'car_id and name',
      design: referenceDesign,
      extra: { car_id: 'x-1', name: 'Renamed' },
    });
    for (const v of variants) {
      assertSchema('design', v.design, v.label);
      expect(sim.validateDesign(v.design, ruleset).valid, v.label).toBe(true);
      const other = sim.runTimeTrial({ ...timeTrial(v.design, track, 2, 3, true), ...v.extra });
      expect(strip(other.telemetry, ['replay_hash']), v.label).toEqual(
        strip(base.telemetry, ['replay_hash']),
      );
      expect(other.replay!.frames, v.label).toEqual(base.replay!.frames);
      expect(other.replay!.events, v.label).toEqual(base.replay!.events);
    }
  });

  it('rejects generator seeds outside u32 with invalid_request', () => {
    for (const bad of [-1, 4294967296, 1.5, Number.NaN]) {
      let caught: unknown;
      try {
        sim.generateTrack(bad);
      } catch (err) {
        caught = err;
      }
      expect(caught, String(bad)).toBeInstanceOf(SimError);
      expect((caught as SimError).code).toBe('invalid_request');
    }
    // The raw export too, not only the TypeScript wrapper.
    const wasm = requireRaw(join(repoRoot, 'crates', 'sim-wasm', 'pkg', 'sim_wasm.js')) as {
      generate_track(seed: number): string;
    };
    for (const bad of [-1, 4294967296, 1.5]) {
      const env = JSON.parse(wasm.generate_track(bad)) as { ok: boolean; error?: { code: string } };
      expect(env.ok, String(bad)).toBe(false);
      expect(env.error!.code).toBe('invalid_request');
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Start-line invariance
// ---------------------------------------------------------------------------------------------

/** Indices whose neighbours are in line with them (a straight), by the turn angle there. */
function straightIndices(points: number[][]): number[] {
  const n = points.length;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = points[(i + n - 1) % n]!;
    const b = points[i]!;
    const c = points[(i + 1) % n]!;
    const u = [b[0]! - a[0]!, b[1]! - a[1]!];
    const v = [c[0]! - b[0]!, c[1]! - b[1]!];
    const cross = u[0]! * v[1]! - u[1]! * v[0]!;
    const dot = u[0]! * v[0]! + u[1]! * v[1]!;
    if (Math.abs(Math.atan2(cross, dot)) < 0.002) out.push(i);
  }
  return out;
}

describe('gate 2: start-line invariance of the theoretical lap', () => {
  for (const track of tracks) {
    it(track.id, () => {
      const base = sim.theoreticalLap({ design: referenceDesign, ruleset, track }).lap_time_s;
      const candidates = straightIndices(track.control_points).filter((i) => i !== 0);
      const results: string[] = [];
      let accepted = 0;
      for (const i of candidates) {
        const rotated: Track = {
          ...track,
          id: `${track.id}-r${i}`,
          control_points: [...track.control_points.slice(i), ...track.control_points.slice(0, i)],
        };
        let g: TrackGeometry;
        try {
          g = sim.trackGeometry(rotated);
        } catch {
          continue;
        }
        // Keep only rotations that put the start line on a straight, 30 m from any corner.
        const ok = g.corners.every((c) => {
          const d = (s: number) => Math.min(s, g.length_m - s);
          return d(c.start_m) >= 30 && d(c.end_m) >= 30;
        });
        if (!ok) continue;
        assertSchema('track', rotated, rotated.id);
        assertSchema('track-geometry', g, `${rotated.id} geometry`);
        accepted++;
        const lap = sim.theoreticalLap({
          design: referenceDesign,
          ruleset,
          track: rotated,
        }).lap_time_s;
        const pct = pctOff(lap, base);
        results.push(
          `start at point ${i}: ${lap} s (${fmt(pct, 3)}%), length ${fmt(g.length_m, 2)} m`,
        );
        expect(Math.abs(pct), `${track.id} rotated to point ${i}`).toBeLessThan(0.5);
        expect(Math.abs(g.length_m - geometry.get(track.id)!.length_m)).toBeLessThan(0.5);
      }
      console.log(
        `${track.id}: theoretical ${base} s at the original start\n  ${results.join('\n  ')}`,
      );
      expect(accepted, `${track.id}: rotations kept`).toBeGreaterThanOrEqual(2);
    });
  }
});
