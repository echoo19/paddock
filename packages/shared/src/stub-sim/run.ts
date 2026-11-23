/**
 * Time-stepped toy kinematics for time trials and races. Each car follows the
 * centerline (races: with a small lateral offset) at the speed of its own
 * grip-limited speed profile, launching from a standing start. No contact.
 */
import type {
  Design,
  PerWheel,
  RaceResult,
  Replay,
  Ruleset,
  Telemetry,
  Track,
  TrackGeometry,
} from '../generated/types.js';
import { REPLAY_CHANNELS, FLAG, REPLAY_FORMAT } from '../replay-format.js';
import type { ClassificationRow, ReplayEvent, TelemetryCorner } from '../types.js';
import type { CarModel } from './design.js';
import { poseAt, type Geometry } from './geometry.js';
import { canonicalJson, clamp, mod, mulberry32, round, sha256Hex, subSeed } from './util.js';

const DT = 0.01;
const FRAME_EVERY = 5; // 20 Hz
const FRAME_DT = DT * FRAME_EVERY;
const SECONDS_PER_LAP_LIMIT = 300;
const NO_PROGRESS_LIMIT_S = 20;
const SLIP_FACTOR = 0.2;
const COOL_DOWN_PACE = 0.55;
/** Finished cars slow to a stop within this fraction of a lap, so they never cross the line again. */
const COOL_DOWN_LAPS = 0.4;

export interface RunCar {
  car_id: string;
  name: string;
  design: Design;
  model?: string;
  harness?: string;
  car: CarModel;
}

export interface RunInput {
  kind: 'time_trial' | 'race';
  simVersion: string;
  ruleset: Ruleset;
  track: Track;
  geo: Geometry;
  geometry: TrackGeometry;
  laps: number;
  seed: number;
  cars: RunCar[];
  contact: boolean;
  /** Request fields that identify the run, hashed into replay_hash and result_hash. */
  hashInputs: unknown;
}

// ---------------------------------------------------------------------------
// Speed profile

/** Flying-lap speed at every centerline sample: corner limits, then accel and braking passes. */
export function speedProfile(car: CarModel, geo: Geometry, wear: number, pace = 1): Float64Array {
  const n = geo.n;
  const v = new Float64Array(n);
  let i0 = 0;
  for (let i = 0; i < n; i++) {
    v[i] = car.cornerSpeed(geo.kappa[i] ?? 0, wear);
    if ((v[i] ?? 0) < (v[i0] ?? 0)) i0 = i;
  }
  for (let k = 1; k <= n; k++) {
    const i = (i0 + k) % n;
    const p = (i - 1 + n) % n;
    const vp = v[p] ?? 0;
    const a = car.accel(vp, geo.kappa[p] ?? 0, wear);
    const cand = Math.sqrt(Math.max(0, vp * vp + 2 * a * geo.ds));
    if (cand < (v[i] ?? 0)) v[i] = cand;
  }
  for (let k = 1; k <= n; k++) {
    const i = (i0 - k + 2 * n) % n;
    const nx = (i + 1) % n;
    const vn = v[nx] ?? 0;
    const d = car.decel(vn, geo.kappa[nx] ?? 0, wear);
    const cand = Math.sqrt(vn * vn + 2 * d * geo.ds);
    if (cand < (v[i] ?? 0)) v[i] = cand;
  }
  if (pace !== 1) for (let i = 0; i < n; i++) v[i] = (v[i] ?? 0) * pace;
  return v;
}

export function profileLapTime(profile: Float64Array, ds: number): number {
  let t = 0;
  const n = profile.length;
  for (let i = 0; i < n; i++) {
    const a = profile[i] ?? 0;
    const b = profile[(i + 1) % n] ?? 0;
    t += (2 * ds) / Math.max(1e-6, a + b);
  }
  return t;
}

function profileAt(profile: Float64Array, geo: Geometry, s: number): number {
  const f = mod(s, geo.length) / geo.ds;
  const i = Math.floor(f) % geo.n;
  const j = (i + 1) % geo.n;
  const u = f - Math.floor(f);
  return (profile[i] ?? 0) + ((profile[j] ?? 0) - (profile[i] ?? 0)) * u;
}

// ---------------------------------------------------------------------------
// Simulation state

type Wheels = [number, number, number, number]; // fl, fr, rl, rr

interface Trace {
  t: number[];
  speed: number[];
  throttle: number[];
  brake: number[];
  gear: number[];
  lat: number[];
  lon: number[];
}

interface LapRecord {
  lap: number;
  time: number;
  sectors: [number, number, number];
  top: number;
  min: number;
  wearEnd: Wheels;
  trace: Trace;
  startT: number;
  endT: number;
}

interface CarState {
  index: number;
  spec: RunCar;
  rng: () => number;
  basePace: number;
  pace: number;
  s0: number;
  laneStart: number;
  laneTarget: number;
  s: number;
  v: number;
  a: number;
  throttle: number;
  brake: number;
  gear: number;
  steer: number;
  latG: number;
  lonG: number;
  wear: Wheels;
  profile: Float64Array;
  lapsDone: number;
  lapStartT: number;
  sectorStartT: number;
  sectorIdx: number;
  sectorTimes: number[];
  lapTop: number;
  lapMin: number;
  trace: Trace;
  nextSample: number;
  laps: LapRecord[];
  finished: boolean;
  finishT: number;
  finishS: number;
  dnf: boolean;
  top: number;
  peakLat: number;
  peakBrake: number;
  peakAccel: number;
  progressS: number;
  progressT: number;
  overtakes: number;
}

function emptyTrace(): Trace {
  return { t: [], speed: [], throttle: [], brake: [], gear: [], lat: [], lon: [] };
}

function meanWear(w: Wheels): number {
  return (w[0] + w[1] + w[2] + w[3]) / 4;
}

function perWheel(w: Wheels): PerWheel {
  return {
    fl: round(Math.min(1, w[0]), 4),
    fr: round(Math.min(1, w[1]), 4),
    rl: round(Math.min(1, w[2]), 4),
    rr: round(Math.min(1, w[3]), 4),
  };
}

function kph(v: number, decimals = 1): number {
  return round(v * 3.6, decimals);
}

// ---------------------------------------------------------------------------

export interface RunOutput {
  telemetry?: Telemetry;
  result?: RaceResult;
  replay: Replay;
  theoreticalLapS: number[];
}

export function simulate(input: RunInput): RunOutput {
  const { geo, laps, cars } = input;
  const L = geo.length;
  const n = geo.n;
  const g = cars[0]?.car.g ?? 9.81;
  const timeLimit = SECONDS_PER_LAP_LIMIT * laps;
  const events: ReplayEvent[] = [];
  const width = input.track.width_m;
  const lengthCmMax = Math.ceil(L * 100) - 1;
  /** Sector boundaries passed since the car first crossed the line (negative on the grid). */
  const sectorCount = (s: number): number => Math.floor((3 * s) / L);
  const lapOf = (s: number): number => (s < 0 ? -1 : Math.floor(sectorCount(s) / 3));

  const states: CarState[] = cars.map((spec, index) => {
    const rng = mulberry32(subSeed(input.seed, 1000 + index));
    const race = input.kind === 'race';
    const basePace = race ? 1 - 0.006 * rng() : 1;
    const row = Math.floor(index / 2);
    const col = index % 2;
    const s0 = race ? -(6 + row * 8 + col * 4) : 0;
    const laneStart = race ? (col === 0 ? -1 : 1) * (width / 4) : 0;
    const laneTarget = race ? (rng() * 2 - 1) * (width / 6) : 0;
    const pace = basePace * (1 - (race ? 0.002 : 0.001) * rng());
    return {
      index,
      spec,
      rng,
      basePace,
      pace,
      s0,
      laneStart,
      laneTarget,
      s: s0,
      v: 0,
      a: 0,
      throttle: 0,
      brake: 0,
      gear: 1,
      steer: 0,
      latG: 0,
      lonG: 0,
      wear: [0, 0, 0, 0],
      profile: speedProfile(spec.car, geo, 0, pace),
      lapsDone: 0,
      lapStartT: 0,
      sectorStartT: 0,
      sectorIdx: 1,
      sectorTimes: [],
      lapTop: 0,
      lapMin: 0,
      trace: emptyTrace(),
      nextSample: 0,
      laps: [],
      finished: false,
      finishT: 0,
      finishS: 0,
      dnf: false,
      top: 0,
      peakLat: 0,
      peakBrake: 0,
      peakAccel: 0,
      progressS: s0,
      progressT: 0,
      overtakes: 0,
    };
  });

  events.push({ t_s: 0, type: 'start', car: 0 });
  let leaderFinishT: number | undefined;
  let fastest: { car: number; lap: number; time: number } | undefined;
  const frames: number[][] = cars.map(() => []);
  let frameCount = 0;
  let prevOrderS: (number | undefined)[] | undefined;

  const lane = (c: CarState): number => {
    if (input.kind !== 'race') return 0;
    const u = clamp((c.s - c.s0) / 200, 0, 1);
    const smooth = u * u * (3 - 2 * u);
    return c.laneStart + (c.laneTarget - c.laneStart) * smooth;
  };

  const control = (c: CarState): void => {
    if (c.dnf) {
      c.a = 0;
      c.v = 0;
      c.throttle = 0;
      c.brake = 0;
      return;
    }
    const car = c.spec.car;
    const pose = poseAt(geo, c.s);
    const wear = meanWear(c.wear);
    const coolDown = c.finished
      ? COOL_DOWN_PACE * clamp(1 - (c.s - c.finishS) / (COOL_DOWN_LAPS * L), 0, 1)
      : 1;
    const target = profileAt(c.profile, geo, c.s + c.v * DT) * coolDown;
    const aMax = car.accel(c.v, pose.kappa, wear);
    const dMax = car.decel(c.v, pose.kappa, wear);
    const a =
      c.v < target
        ? Math.min(aMax, (target - c.v) / DT)
        : Math.max(-dMax * 1.05, (target - c.v) / DT);
    const coast = -car.resist(c.v) / car.mass;
    c.a = a;
    c.throttle = a >= coast ? clamp((100 * (a - coast)) / Math.max(1e-6, aMax - coast), 0, 100) : 0;
    c.brake = a < coast ? clamp((100 * (coast - a)) / Math.max(1e-6, dMax + coast), 0, 100) : 0;
    c.gear = car.thrust(c.v).gear;
    c.steer = Math.atan(car.wheelbase * pose.kappa);
    c.latG = (c.v * c.v * pose.kappa) / g;
    c.lonG = a / g;
  };

  const recordFrame = (t: number): void => {
    for (const c of states) {
      const pose = poseAt(geo, c.s);
      const off = lane(c);
      const x = pose.x - Math.sin(pose.heading) * off;
      const y = pose.y + Math.cos(pose.heading) * off;
      let flags = 0;
      if (c.finished) flags |= FLAG.finished;
      if (c.dnf) flags |= FLAG.retired;
      // lap: full laps since the car first crossed the line, -1 on the grid before it.
      // s_cm stays in [0, length), so lap * length + s_cm never decreases.
      const lap = lapOf(c.s);
      const sCm = clamp(Math.round((c.s - lap * L) * 100), 0, lengthCmMax);
      let headingMrad = Math.round(pose.heading * 1000);
      if (headingMrad <= -3142) headingMrad += 6284;
      const frame = [
        Math.round(x * 100),
        Math.round(y * 100),
        headingMrad,
        Math.round(c.v * 100),
        Math.round(c.steer * 1000),
        Math.round(c.throttle),
        Math.round(c.brake),
        c.gear,
        lap,
        sCm,
        Math.round(meanWear(c.wear) * 1000),
        flags,
      ];
      frames[c.index]?.push(...frame.map((v) => (Object.is(v, -0) ? 0 : v)));
    }
    frameCount++;
    // Overtakes between cars still racing, checked at frame rate.
    const orderS = states.map((c) => (c.finished || c.dnf ? undefined : c.s));
    if (prevOrderS) {
      for (let i = 0; i < states.length; i++) {
        for (let j = i + 1; j < states.length; j++) {
          const pi = prevOrderS[i];
          const pj = prevOrderS[j];
          const ni = orderS[i];
          const nj = orderS[j];
          if (pi === undefined || pj === undefined || ni === undefined || nj === undefined)
            continue;
          if (pi < pj && ni > nj) {
            events.push({ t_s: round(t, 3), type: 'overtake', car: i, other_car: j });
            const ci = states[i];
            if (ci) ci.overtakes++;
          } else if (pi > pj && ni < nj) {
            events.push({ t_s: round(t, 3), type: 'overtake', car: j, other_car: i });
            const cj = states[j];
            if (cj) cj.overtakes++;
          }
        }
      }
    }
    prevOrderS = orderS;
  };

  const finishLap = (c: CarState, tc: number): void => {
    const lapNo = c.lapsDone + 1;
    const time = tc - c.lapStartT;
    const [s1 = 0, s2 = 0, s3 = 0] = c.sectorTimes;
    c.laps.push({
      lap: lapNo,
      time,
      sectors: [s1, s2, s3],
      top: c.lapTop,
      min: c.lapMin,
      wearEnd: [...c.wear],
      trace: c.trace,
      startT: c.lapStartT,
      endT: tc,
    });
    events.push({
      t_s: round(tc, 3),
      type: 'lap',
      car: c.index,
      lap: lapNo,
      time_s: round(time, 3),
    });
    if (!fastest || time < fastest.time) {
      fastest = { car: c.index, lap: lapNo, time };
      events.push({
        t_s: round(tc, 3),
        type: 'fastest_lap',
        car: c.index,
        lap: lapNo,
        time_s: round(time, 3),
      });
    }
    c.lapsDone = lapNo;
    c.lapStartT = tc;
    c.sectorTimes = [];
    c.sectorIdx = 1;
    c.lapTop = c.v;
    c.lapMin = c.v;
    c.trace = emptyTrace();
    c.nextSample = 0;
    if (c.lapsDone >= laps || leaderFinishT !== undefined) {
      c.finished = true;
      c.finishT = tc;
      c.finishS = c.s;
      leaderFinishT ??= tc;
      events.push({
        t_s: round(tc, 3),
        type: 'finish',
        car: c.index,
        lap: c.lapsDone,
        time_s: round(tc, 3),
      });
    } else {
      c.pace = c.basePace * (1 - (input.kind === 'race' ? 0.002 : 0.001) * c.rng());
      c.profile = speedProfile(c.spec.car, geo, meanWear(c.wear), c.pace);
    }
  };

  const advance = (c: CarState, t: number): void => {
    if (c.dnf) return;
    const car = c.spec.car;
    const vNew = Math.max(0, c.v + c.a * DT);
    const sNew = c.s + 0.5 * (c.v + vNew) * DT;

    // Tire wear: sliding energy split across the wheels.
    const pose = poseAt(geo, c.s);
    const fLat = car.mass * c.v * c.v * Math.abs(pose.kappa);
    const fLon = car.mass * Math.abs(c.a);
    const energyMj = ((fLat + fLon) * c.v * SLIP_FACTOR * DT) / 1e6;
    if (energyMj > 0) {
      const latShare = fLat / Math.max(1e-9, fLat + fLon);
      const front =
        latShare * car.frontWeight +
        (1 - latShare) * (c.a >= 0 ? car.frontDriveFrac : car.brakeFrontFrac);
      const outerLeft = pose.kappa > 0 ? 0.58 : 0.42;
      const shares: Wheels = [
        front * outerLeft,
        front * (1 - outerLeft),
        (1 - front) * outerLeft,
        (1 - front) * (1 - outerLeft),
      ];
      for (let w = 0; w < 4; w++) {
        c.wear[w as 0 | 1 | 2 | 3] = Math.min(
          1,
          c.wear[w as 0 | 1 | 2 | 3] + car.wearRate * energyMj * 4 * shares[w as 0 | 1 | 2 | 3],
        );
      }
    }

    if (!c.finished) {
      // Samples, sector lines, and the finish line crossed during this step, in order.
      // Sector and line crossings use sectorCount(), the same test as the lap channel.
      for (;;) {
        const sectorsDone = 3 * c.lapsDone + c.sectorIdx - 1;
        const sectorS = ((sectorsDone + 1) * L) / 3;
        const sectorReached = sectorCount(sNew) >= sectorsDone + 1;
        const sampleS = c.nextSample < n ? c.lapsDone * L + c.nextSample * geo.ds : Infinity;
        const sampleReached = sampleS <= sNew;
        if (!sampleReached && !sectorReached) break;
        const takeSample = sampleReached && (!sectorReached || sampleS <= sectorS);
        const at = takeSample ? sampleS : sectorS;
        const f = sNew > c.s ? clamp((at - c.s) / (sNew - c.s), 0, 1) : 0;
        const tc = t + f * DT;
        if (takeSample) {
          const tr = c.trace;
          tr.t.push(tc);
          tr.speed.push(c.v + (vNew - c.v) * f);
          tr.throttle.push(c.throttle);
          tr.brake.push(c.brake);
          tr.gear.push(c.gear);
          tr.lat.push(c.latG);
          tr.lon.push(c.lonG);
          c.nextSample++;
        } else {
          const sectorTime = tc - c.sectorStartT;
          c.sectorTimes.push(sectorTime);
          events.push({
            t_s: round(tc, 3),
            type: 'sector',
            car: c.index,
            lap: c.lapsDone + 1,
            sector: c.sectorIdx,
            time_s: round(sectorTime, 3),
          });
          c.sectorStartT = tc;
          if (c.sectorIdx === 3) finishLap(c, tc);
          else c.sectorIdx++;
          if (c.finished) break;
        }
      }
      c.top = Math.max(c.top, vNew);
      c.lapTop = Math.max(c.lapTop, vNew);
      c.lapMin = Math.min(c.lapMin, vNew);
      c.peakLat = Math.max(c.peakLat, Math.abs(c.latG));
      c.peakBrake = Math.max(c.peakBrake, -c.lonG);
      c.peakAccel = Math.max(c.peakAccel, c.lonG);
    }

    c.s = sNew;
    c.v = vNew;

    if (!c.finished) {
      const tNext = t + DT;
      if (c.s - c.progressS > 1) {
        c.progressS = c.s;
        c.progressT = tNext;
      }
      if (tNext > timeLimit || tNext - c.progressT > NO_PROGRESS_LIMIT_S) {
        c.dnf = true;
        c.v = 0;
        c.a = 0;
        events.push({
          t_s: round(tNext, 3),
          type: 'retire',
          car: c.index,
          lap: c.lapsDone + 1,
        });
      }
    }
  };

  let step = 0;
  for (;;) {
    const t = step * DT;
    for (const c of states) control(c);
    const done = states.every((c) => c.finished || c.dnf);
    if (step % FRAME_EVERY === 0) {
      recordFrame(t);
      if (done) break;
    }
    for (const c of states) advance(c, t);
    step++;
  }

  // ------------------------------------------------------------------------
  // Outputs

  events.sort((a, b) => a.t_s - b.t_s);
  const replayHash = sha256Hex(
    canonicalJson({ sim_version: input.simVersion, kind: input.kind, inputs: input.hashInputs }),
    JSON.stringify(frames),
  );
  const replay: Replay = {
    format: REPLAY_FORMAT,
    kind: input.kind,
    sim_version: input.simVersion,
    ruleset: input.ruleset.id,
    seed: input.seed,
    laps,
    track: input.geometry,
    dt_s: FRAME_DT,
    frame_count: frameCount,
    channels: [...REPLAY_CHANNELS],
    cars: cars.map((c) => {
      const car: Replay['cars'][number] = { car_id: c.car_id, name: c.name, design: c.design };
      if (c.model !== undefined) car.model = c.model;
      if (c.harness !== undefined) car.harness = c.harness;
      return car;
    }),
    frames,
    events,
    hash: replayHash,
  };

  const theoreticalLapS = cars.map((c) => profileLapTime(speedProfile(c.car, geo, 0, 1), geo.ds));

  if (input.kind === 'time_trial') {
    const c = states[0];
    if (!c) throw new Error('time trial needs one car');
    return {
      replay,
      theoreticalLapS,
      telemetry: buildTelemetry(input, c, geo, replayHash, theoreticalLapS[0] ?? 0),
    };
  }
  return { replay, theoreticalLapS, result: buildRaceResult(input, states, fastest, replayHash) };
}

// ---------------------------------------------------------------------------

function cornerStats(geo: Geometry, lap: LapRecord): TelemetryCorner[] {
  const tr = lap.trace;
  const n = tr.t.length;
  if (n < geo.n) return [];
  return geo.corners.map((corner) => {
    const i0 = Math.round(corner.start_m / geo.ds) % geo.n;
    const i1 = Math.round(corner.end_m / geo.ds) % geo.n;
    const idx: number[] = [];
    let time: number;
    if (i0 <= i1) {
      for (let i = i0; i <= i1; i++) idx.push(i);
      time = (tr.t[i1] ?? 0) - (tr.t[i0] ?? 0);
    } else {
      for (let i = i0; i < geo.n; i++) idx.push(i);
      for (let i = 0; i <= i1; i++) idx.push(i);
      time = lap.endT - (tr.t[i0] ?? 0) + ((tr.t[i1] ?? 0) - (tr.t[0] ?? 0));
    }
    const speeds = idx.map((i) => tr.speed[i] ?? 0);
    return {
      corner_id: corner.id,
      entry_speed_kph: kph(tr.speed[i0] ?? 0),
      min_speed_kph: kph(Math.min(...speeds)),
      exit_speed_kph: kph(tr.speed[i1] ?? 0),
      time_s: round(time, 3),
    };
  });
}

function bestLap(laps: LapRecord[]): LapRecord | undefined {
  let best: LapRecord | undefined;
  for (const lap of laps) if (!best || lap.time < best.time) best = lap;
  return best;
}

function buildTelemetry(
  input: RunInput,
  c: CarState,
  geo: Geometry,
  replayHash: string,
  theoretical: number,
): Telemetry {
  const best = bestLap(c.laps);
  const lastLap = c.laps[c.laps.length - 1];
  const trace: Telemetry['trace'] = best && {
    lap: best.lap,
    ds_m: input.geometry.ds_m,
    speed_kph: best.trace.speed.map((v) => kph(v)),
    throttle_pct: best.trace.throttle.map((v) => round(v, 0)),
    brake_pct: best.trace.brake.map((v) => round(v, 0)),
    gear: [...best.trace.gear],
    lateral_g: best.trace.lat.map((v) => round(v, 2)),
    longitudinal_g: best.trace.lon.map((v) => round(v, 2)),
  };
  return {
    sim_version: input.simVersion,
    ruleset: input.ruleset.id,
    track_id: input.track.id,
    seed: input.seed,
    laps_requested: input.laps,
    laps_completed: c.laps.length,
    status: c.finished ? 'finished' : 'dnf',
    total_time_s: round(lastLap?.endT ?? 0, 3),
    ...(best ? { best_lap_s: round(best.time, 3) } : {}),
    theoretical_lap_s: round(theoretical, 3),
    laps: c.laps.map((lap) => ({
      lap: lap.lap,
      time_s: round(lap.time, 3),
      sectors_s: [round(lap.sectors[0], 3), round(lap.sectors[1], 3), round(lap.sectors[2], 3)],
      top_speed_kph: kph(lap.top),
      min_speed_kph: kph(lap.min),
      tire_wear_end: perWheel(lap.wearEnd),
    })),
    top_speed_kph: kph(c.top),
    peak: {
      lateral_g: round(c.peakLat, 2),
      braking_g: round(Math.max(0, c.peakBrake), 2),
      accel_g: round(Math.max(0, c.peakAccel), 2),
    },
    tire_wear: perWheel(lastLap?.wearEnd ?? c.wear),
    corners: best ? cornerStats(geo, best) : [],
    incidents: [],
    ...(trace ? { trace } : {}),
    replay_hash: replayHash,
  };
}

function buildRaceResult(
  input: RunInput,
  states: CarState[],
  fastest: { car: number; lap: number; time: number } | undefined,
  replayHash: string,
): RaceResult {
  const timeOf = (c: CarState): number =>
    c.finished ? c.finishT : (c.laps[c.laps.length - 1]?.endT ?? 0);
  const order = [...states].sort((a, b) => {
    if (b.laps.length !== a.laps.length) return b.laps.length - a.laps.length;
    return timeOf(a) - timeOf(b) || a.index - b.index;
  });
  const winner = order[0];
  const classification: ClassificationRow[] = order.map((c, i) => {
    const row: ClassificationRow = {
      position: i + 1,
      car_id: c.spec.car_id,
      status: c.finished ? 'finished' : 'dnf',
      grid_position: c.index + 1,
      laps_completed: c.laps.length,
      total_time_s: round(timeOf(c), 3),
      top_speed_kph: kph(c.top),
      incident_count: 0,
      overtakes: c.overtakes,
    };
    if (winner && c !== winner && c.finished && c.laps.length === winner.laps.length) {
      row.gap_s = round(timeOf(c) - timeOf(winner), 3);
    }
    const best = bestLap(c.laps);
    if (best) row.best_lap_s = round(best.time, 3);
    // Keep the schema's property order readable: gap before best lap.
    return {
      position: row.position,
      car_id: row.car_id,
      status: row.status,
      grid_position: row.grid_position,
      laps_completed: row.laps_completed,
      total_time_s: row.total_time_s,
      ...(row.gap_s !== undefined ? { gap_s: row.gap_s } : {}),
      ...(row.best_lap_s !== undefined ? { best_lap_s: row.best_lap_s } : {}),
      top_speed_kph: row.top_speed_kph,
      incident_count: row.incident_count,
      overtakes: row.overtakes,
    };
  });
  const result: RaceResult = {
    sim_version: input.simVersion,
    ruleset: input.ruleset.id,
    track_id: input.track.id,
    seed: input.seed,
    laps: input.laps,
    contact: input.contact,
    grid: states.map((c) => c.spec.car_id),
    classification,
    incidents: [],
    replay_hash: replayHash,
    result_hash: '',
  };
  if (fastest) {
    const car = states[fastest.car];
    if (car) {
      result.fastest_lap = {
        car_id: car.spec.car_id,
        lap: fastest.lap,
        time_s: round(fastest.time, 3),
      };
    }
  }
  result.result_hash = sha256Hex(
    canonicalJson({
      sim_version: input.simVersion,
      inputs: input.hashInputs,
      classification,
    }),
  );
  // Re-insert in schema order with fastest_lap before incidents.
  const { incidents, replay_hash, result_hash, fastest_lap, ...head } = result;
  return {
    ...head,
    ...(fastest_lap ? { fastest_lap } : {}),
    incidents,
    replay_hash,
    result_hash,
  };
}
