/**
 * Smoke and sparks. Like everything else in playback, the particles on screen
 * are a pure function of the playback time: each puff or spark is seeded from
 * (car, frame, slot) and aged by how long ago its frame was, so scrubbing and
 * seeking show exactly the same effects.
 *
 * Sources, all recorded by the simulator:
 * - lockup flag: smoke from the front wheels
 * - wheelspin flag: short, tight smoke at the driven wheels
 * - sliding flag: lighter smoke from the rear wheels
 * - off-track flag: dust from every wheel
 * - contact events: a burst of sparks at the event position, sized by intensity
 */
import { CH, FLAG } from '@paddock/shared';
import { frameAt, frameChannel, wheelPositions, type ReplayIndex } from './replay-index';

/** The longest a puff lives (a lockup's plume), replay seconds. */
export const SMOKE_LIFE_S = 1.3;
/**
 * Wheelspin smoke is short and stays at the driven wheels: at a standing
 * start every car spins its wheels, and long plumes turned the grid into
 * grey blobs round the rear of each car.
 */
export const SPIN_LIFE_S = 0.55;
export const SPARK_LIFE_S = 0.75;

export const ParticleKind = { Smoke: 0, Dust: 1, Spark: 2 } as const;
export type ParticleKind = (typeof ParticleKind)[keyof typeof ParticleKind];

/** Struct-of-arrays particle list, reused between frames to avoid garbage. */
export class ParticleBuffer {
  count = 0;
  kind: Uint8Array;
  x: Float32Array;
  y: Float32Array;
  /** Smoke: radius. Spark: tail end x. */
  a: Float32Array;
  /** Spark: tail end y. */
  b: Float32Array;
  alpha: Float32Array;
  /** 0 = young, 1 = about to fade out. */
  age: Float32Array;

  constructor(readonly capacity = 4096) {
    this.kind = new Uint8Array(capacity);
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
    this.a = new Float32Array(capacity);
    this.b = new Float32Array(capacity);
    this.alpha = new Float32Array(capacity);
    this.age = new Float32Array(capacity);
  }

  push(kind: ParticleKind, x: number, y: number, a: number, b: number, alpha: number, age: number) {
    if (this.count >= this.capacity) return;
    const i = this.count++;
    this.kind[i] = kind;
    this.x[i] = x;
    this.y[i] = y;
    this.a[i] = a;
    this.b[i] = b;
    this.alpha[i] = alpha;
    this.age[i] = age;
  }
}

/** Deterministic hash of three integers to [0, 1). */
export function hash01(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x27d4eb2f) ^ Math.imul(c + 0x165667b1, 0x9e3779b1);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const FRONT = [0, 1] as const;
const REAR = [2, 3] as const;
const ALL = [0, 1, 2, 3] as const;

/** `skip`: a car that makes no smoke or sparks (the ghost overlay's ghost). */
export function particlesAt(
  index: ReplayIndex,
  t: number,
  out: ParticleBuffer,
  skip: number | null = null,
): void {
  out.count = 0;
  const { replay } = index;
  const dt = replay.dt_s;
  const fNow = frameAt(index, t);
  const lifeFrames = Math.ceil(SMOKE_LIFE_S / dt);
  const smokeMask = FLAG.lockup | FLAG.wheelspin | FLAG.sliding | FLAG.offTrack;

  for (let car = 0; car < index.cars.length; car++) {
    const info = index.cars[car];
    if (!info || car === skip) continue;
    const driven = info.driven === 'front' ? FRONT : info.driven === 'rear' ? REAR : ALL;
    for (let f = Math.max(1, fNow - lifeFrames); f <= fNow; f++) {
      const flags = frameChannel(index, car, f, CH.flags);
      if ((flags & smokeMask) === 0) continue;
      const age = t - f * dt;
      if (age < 0 || age > SMOKE_LIFE_S) continue;
      const x = frameChannel(index, car, f, CH.x_cm) / 100;
      const y = frameChannel(index, car, f, CH.y_cm) / 100;
      const h = frameChannel(index, car, f, CH.heading_mrad) / 1000;
      const v = frameChannel(index, car, f, CH.speed_cms) / 100;
      const wheels = wheelPositions(info, x, y, h);
      const emit = (
        ws: readonly number[],
        kind: ParticleKind,
        strength: number,
        salt: number,
        life: number,
        tight: boolean,
      ) => {
        if (age > life) return;
        const u = age / life;
        const fade = (1 - u) * (1 - u);
        for (const w of ws) {
          const p = wheels[w];
          if (!p) continue;
          const r1 = hash01(car * 8 + w, f, salt);
          const r2 = hash01(car * 8 + w, f, salt + 1);
          const r3 = hash01(car * 8 + w, f, salt + 2);
          // Tire smoke leaves the wheel backward and out to the sides, in a cone
          // behind the car, so a standing start does not ring every car with it.
          const ang =
            kind === ParticleKind.Dust
              ? r1 * Math.PI * 2
              : h + Math.PI + (r1 - 0.5) * (tight ? 0.8 : 1.5);
          const drift = (tight ? 0.25 + r2 * 0.6 : 0.6 + r2 * 1.6) * age;
          // Smoke carries a little of the car's motion, then hangs in the air.
          const carry = v * 0.12 * (1 - Math.exp(-age * 4));
          const px = p[0] + Math.cos(ang) * drift + Math.cos(h) * carry;
          const py = p[1] + Math.sin(ang) * drift + Math.sin(h) * carry;
          const radius = tight
            ? (0.22 + age * 0.9) * (0.8 + r3 * 0.4)
            : (0.35 + age * 2.1) * (0.7 + r3 * 0.6);
          out.push(kind, px, py, radius, 0, strength * fade, u);
        }
      };
      if (flags & FLAG.lockup) emit(FRONT, ParticleKind.Smoke, 0.5, 11, SMOKE_LIFE_S, false);
      if (flags & FLAG.wheelspin) emit(driven, ParticleKind.Smoke, 0.4, 23, SPIN_LIFE_S, true);
      if (flags & FLAG.sliding) emit(REAR, ParticleKind.Smoke, 0.09, 37, SMOKE_LIFE_S, false);
      if (flags & FLAG.offTrack) emit(ALL, ParticleKind.Dust, 0.4, 51, SMOKE_LIFE_S, false);
    }
  }

  for (let e = 0; e < replay.events.length; e++) {
    const ev = replay.events[e];
    if (!ev || ev.type !== 'contact') continue;
    const age = t - ev.t_s;
    if (age < 0) break;
    if (age > SPARK_LIFE_S || ev.x === undefined || ev.y === undefined) continue;
    const intensity = ev.intensity ?? 0.5;
    const n = 10 + Math.round(22 * intensity);
    const u = age / SPARK_LIFE_S;
    for (let k = 0; k < n; k++) {
      const ang = hash01(e, k, 1) * Math.PI * 2;
      const speed = (7 + hash01(e, k, 2) * 18) * (0.6 + intensity);
      const drag = 3.2;
      const dist = (speed * (1 - Math.exp(-drag * age))) / drag;
      const cx = Math.cos(ang);
      const cy = Math.sin(ang);
      const x = ev.x + cx * dist;
      const y = ev.y + cy * dist;
      const vNow = speed * Math.exp(-drag * age);
      const tail = 0.15 + vNow * 0.045;
      out.push(ParticleKind.Spark, x, y, x - cx * tail, y - cy * tail, (1 - u) ** 1.2, u);
    }
  }
}
