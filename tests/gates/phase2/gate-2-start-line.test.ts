/**
 * Gate 2 finding (not one of the four gate items): does a real time trial depend on where the
 * start line sits? SPEC "Standard driver" says differences in results come from design, so the
 * same car on the same circuit should get the same flying lap and the same penalties wherever
 * the timing line is. Moving the start only re-orders the control points.
 *
 * Measured on the canonical WASM build, 3 laps from several starts on straights at least 30 m
 * from any corner (SIM_API.md), for the reference car and a 3.2 m wheelbase variant:
 *
 * - the public tracks and a sample of generated tracks: held to zero penalties at every start,
 *   theoretical laps within 0.5% and best flying laps within 1% of each other;
 * - a tight oval (8 m wide, 7 m centerline end radius, 146 m straights), the driver's
 *   documented limit: measured and reported, with more cars from the gate's random set. It is
 *   tighter than anything public (about 11 m radius, 10 to 14 m wide) or generated (about 10 m).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Design, Telemetry, Track, TrackGeometry } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import {
  SimPool,
  fmt,
  generateDesigns,
  pctOff,
  publicTracks,
  referenceDesign,
  timeTrial,
} from './support.js';

const LAPS = 3;
const sim = loadWasmSim();
let pool: SimPool;

beforeAll(() => {
  pool = new SimPool();
});
afterAll(async () => {
  await pool?.close();
});

const longCar: Design = {
  ...referenceDesign,
  chassis: { ...referenceDesign.chassis, wheelbase_m: 3.2 },
};

/** The oval from the driver review: semicircular ends of centerline `radius`, started mid-straight. */
function oval(width: number, radius: number, straight: number): Track {
  const pts: number[][] = [];
  const half = straight / 2;
  for (const x of [0, half / 2, half - 6]) pts.push([x, radius]);
  const arc = (cx: number, from: number) => {
    for (let k = 0; k <= 12; k++) {
      const a = from - (Math.PI * k) / 12;
      pts.push([cx + radius * Math.cos(a), radius * Math.sin(a)]);
    }
  };
  arc(half, Math.PI / 2);
  for (const x of [half - 6, 0, -half + 6]) pts.push([x, -radius]);
  arc(-half, -Math.PI / 2);
  for (const x of [-half + 6, -half / 2]) pts.push([x, radius]);
  return {
    id: 'qa-tight-oval',
    name: 'QA Tight Oval',
    kind: 'mixed',
    width_m: width,
    control_points: pts,
  } as Track;
}

function rotate(track: Track, k: number): Track {
  const p = track.control_points;
  return { ...track, id: `${track.id}-r${k}`, control_points: [...p.slice(k), ...p.slice(0, k)] };
}

/** Control-point indices (other than 0) on a straight whose rotation passes the 30 m rule. */
function startCandidates(track: Track): number[] {
  const p = track.control_points;
  const n = p.length;
  const out: number[] = [];
  for (let i = 1; i < n; i++) {
    const a = p[(i + n - 1) % n]!;
    const b = p[i]!;
    const c = p[(i + 1) % n]!;
    const u = [b[0] - a[0], b[1] - a[1]];
    const v = [c[0] - b[0], c[1] - b[1]];
    if (Math.abs(Math.atan2(u[0]! * v[1]! - u[1]! * v[0]!, u[0]! * v[0]! + u[1]! * v[1]!)) > 0.002)
      continue;
    let g: TrackGeometry;
    try {
      g = sim.trackGeometry(rotate(track, i));
    } catch {
      continue;
    }
    const d = (s: number) => Math.min(s, g.length_m - s);
    if (g.corners.every((c) => d(c.start_m) >= 30 && d(c.end_m) >= 30)) out.push(i);
  }
  return out;
}

/** Up to `max` candidates spread around the lap. */
function spread(c: number[], max: number): number[] {
  if (c.length <= max) return c;
  return Array.from({ length: max }, (_, j) => c[Math.floor(((j + 0.5) * c.length) / max)]!);
}

interface Row {
  start: number;
  t: Telemetry;
  best: number;
  penalty: number;
}

async function byStart(design: Design, track: Track, starts: number[]): Promise<Row[]> {
  const out = await Promise.all(
    starts.map((k) =>
      pool.call<{ telemetry: Telemetry }>(
        'runTimeTrial',
        timeTrial(design, k === 0 ? track : rotate(track, k), LAPS),
      ),
    ),
  );
  return out.map((o, j) => {
    const t = o.value.telemetry;
    const flying = t.laps.slice(1).filter((l) => !(l.penalty_s ?? 0));
    return {
      start: starts[j]!,
      t,
      best: flying.length ? Math.min(...flying.map((l) => l.time_s)) : NaN,
      penalty: t.penalty_s ?? 0,
    };
  });
}

const range = (xs: number[]) => (100 * (Math.max(...xs) - Math.min(...xs))) / Math.min(...xs);

function describeRows(label: string, rows: Row[]): string {
  const th = rows.map((r) => r.t.theoretical_lap_s!);
  const best = rows.map((r) => r.best);
  return (
    `${label}: theoretical spread ${fmt(range(th), 3)}%, best flying spread ${fmt(range(best), 3)}%, ` +
    `penalties ${rows.map((r) => r.penalty).join('/')}\n    ` +
    rows
      .map(
        (r) =>
          `start ${r.start}: ${r.t.status} theory ${fmt(r.t.theoretical_lap_s!, 3)} best flying ${fmt(r.best, 3)} ` +
          `(${fmt(pctOff(r.best, r.t.theoretical_lap_s!))}% off) penalty ${r.penalty} ` +
          `incidents ${r.t.incidents.map((i) => i.type).join(',') || 'none'}`,
      )
      .join('\n    ')
  );
}

const CARS: [string, Design][] = [
  ['reference', referenceDesign],
  ['wheelbase 3.2', longCar],
];

function holdsInvariant(rows: Row[], what: string) {
  for (const r of rows) {
    expect(r.t.status, `${what} start ${r.start}`).toBe('finished');
    expect(r.penalty, `${what} start ${r.start} penalty`).toBe(0);
  }
  expect(range(rows.map((r) => r.t.theoretical_lap_s!)), `${what} theoretical`).toBeLessThan(0.5);
  expect(range(rows.map((r) => r.best)), `${what} best flying lap`).toBeLessThan(1);
}

describe('gate 2 finding: start-line position', () => {
  it('public tracks: same flying laps and no penalties from every start', async () => {
    const report: string[] = [];
    for (const track of publicTracks()) {
      const starts = [0, ...spread(startCandidates(track), 4)];
      expect(starts.length, `${track.id} starts`).toBeGreaterThanOrEqual(3);
      for (const [name, car] of CARS) {
        const rows = await byStart(car, track, starts);
        report.push(describeRows(`${track.id} ${name}`, rows));
        holdsInvariant(rows, `${track.id} ${name}`);
      }
    }
    console.log(`start line, public tracks:\n  ${report.join('\n  ')}`);
  }, 900_000);

  it('generated tracks: same flying laps and no penalties from every start', async () => {
    const report: string[] = [];
    for (const seed of [1, 7, 42, 1000, 65536, 4294967295]) {
      const track = sim.generateTrack(seed);
      const g = sim.trackGeometry(track);
      const minR = Math.min(...g.corners.map((c) => c.min_radius_m));
      const starts = [0, ...spread(startCandidates(track), 3)];
      for (const [name, car] of CARS) {
        const rows = await byStart(car, track, starts);
        report.push(
          describeRows(
            `${track.id} (min radius ${fmt(minR, 1)} m, ${starts.length} starts) ${name}`,
            rows,
          ),
        );
        if (starts.length >= 2) holdsInvariant(rows, `${track.id} ${name}`);
      }
    }
    console.log(`start line, generated tracks:\n  ${report.join('\n  ')}`);
  }, 900_000);

  it('tight oval (8 m wide, 7 m ends): measured, the driver documents it as a known limit', async () => {
    const track = oval(8, 7, 146);
    const starts = [0, ...startCandidates(track)];
    const report: string[] = [`oval starts kept: ${starts.join(', ')}`];
    const cohort = generateDesigns(sim, 500, 20261124).slice(0, 40);
    const cars: [string, Design][] = [
      ...CARS,
      ...cohort.map((d): [string, Design] => [`#${d.index} ${d.label}`, d.design]),
    ];
    let dependent = 0;
    let penaltyDependent = 0;
    let worstSpread = 0;
    let worstCar = '';
    for (const [name, car] of cars) {
      const rows = await byStart(car, track, starts);
      for (const r of rows) expect(r.t.status, `${name} start ${r.start}`).toBe('finished');
      const pens = rows.map((r) => r.penalty);
      const bests = rows.map((r) => r.best).filter(Number.isFinite);
      const s = bests.length === rows.length ? range(bests) : Infinity;
      if (s > 1) dependent++;
      if (Math.max(...pens) !== Math.min(...pens)) penaltyDependent++;
      if (s > worstSpread) {
        worstSpread = s;
        worstCar = name;
      }
      if (
        name === 'reference' ||
        name === 'wheelbase 3.2' ||
        s > 1 ||
        Math.max(...pens) !== Math.min(...pens)
      ) {
        report.push(describeRows(name, rows));
      }
    }
    report.unshift(
      `oval: ${cars.length} cars, ${dependent} with best flying laps more than 1% apart by start ` +
        `(or no clean flying lap from some start), ${penaltyDependent} whose penalties depend on the start; ` +
        `worst spread ${fmt(worstSpread, 2)}% (${worstCar})`,
    );
    console.log(`start line, tight oval:\n  ${report.join('\n  ')}`);
  }, 900_000);
});
