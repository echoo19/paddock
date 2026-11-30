/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- simulator responses are read as untyped JSON on purpose */
/**
 * Shared pieces of the Phase 10 instinct gates (BUILD "Phase 10", items 1 to 3), written from
 * SPEC "The driver" and schemas/SIM_API.md "The instinct driver", run on the canonical WASM build
 * through QA's worker pool (tests/gates/support/wasm-pool.mjs).
 *
 * - The drive's track: the first public track by id (SPEC, docs/API.md "The race and the clock").
 * - The drive's field: the baseline entries with the roles reference, optimizer-20 and
 *   optimizer-unlimited, in entry id order, driven by the standard driver, then the car under test
 *   last on the grid (docs/API.md). Five laps, contact on.
 * - The network's weights: the committed file the simulator compiles in
 *   (docs/briefs/phase10-driver.md: "a committed file in your directory, compiled in"), at
 *   crates/sim-core/src/driver/instinct/weights.txt. Its first line names the format, its second the
 *   layer sizes from inputs to outputs, then one parameter per line; lines starting with # are
 *   comments.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomDesigns } from '../support/designs.mjs';
import { publicTracks, readJson } from '../support/wasm-pool.mjs';
import { repoRoot, type Json } from '../support/product.js';

export type Command = 'push' | 'balanced' | 'save_tires' | 'defend';
export interface RadioCall {
  t_s: number;
  command: Command;
}

export const STEP_HZ = 240;
export const RACE_LAPS = 5;
export const ruleset: Json = readJson('rules/gt3-v1.json');
export const reference: Json = readJson('schemas/examples/design.reference.json');
export const tracks: Json[] = publicTracks();
/** The drive's track: the first public track by id. */
export const driveTrack: Json = [...tracks].sort((a, b) => a.id.localeCompare(b.id))[0];

/** The three baseline cars of the drive's field, in entry id order. */
export function baselineField(): Json[] {
  return ['reference', 'optimizer-20', 'optimizer-unlimited']
    .map((name) => readJson<Json>(`packages/baselines/entries/${name}.json`))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map((e) => ({ car_id: e.id, name: e.name, design: e.design }));
}

/** The car under test, with the instinct (and its radio) or, with `radio` null, the standard driver. */
export function teamCar(design: Json, radio: RadioCall[] | null): Json {
  return {
    car_id: 'team',
    name: 'Team car',
    design,
    ...(radio ? { driver: { kind: 'instinct', radio } } : {}),
  };
}

/** The drive's race for a design: the field, then the car last on the grid. */
export function driveRace(
  design: Json,
  radio: RadioCall[] | null,
  options: { track?: Json; seed?: number; record_replay?: boolean } = {},
): Json {
  return {
    cars: [...baselineField(), teamCar(design, radio)],
    ruleset,
    track: options.track ?? driveTrack,
    laps: RACE_LAPS,
    seed: options.seed ?? 7,
    contact: true,
    record_replay: options.record_replay ?? false,
  };
}

/** A solo run, with the instinct (radio given) or the standard driver (null). */
export function soloRun(
  design: Json,
  track: Json,
  laps: number,
  radio: RadioCall[] | null,
  record_replay = false,
): Json {
  return {
    design,
    ruleset,
    track,
    laps,
    seed: 1,
    record_replay,
    ...(radio ? { driver: { kind: 'instinct', radio } } : {}),
  };
}

/** The reference design and ten legal designs drawn by QA's own generator from a fixed seed. */
export function designSpread(): { name: string; design: Json }[] {
  const { designs } = randomDesigns(20261129, 10, ruleset, { gearing: 'sensible' });
  if (designs.length < 10) throw new Error(`only ${designs.length} legal designs drawn`);
  return [
    { name: 'reference', design: reference },
    ...designs.map((design, i) => ({ name: `legal-${i + 1}`, design: design as Json })),
  ];
}

/** The start time of the first 1/240 s step at or after t (SIM_API: a call takes effect there). */
export function stepAtOrAfter(t: number): number {
  let k = Math.ceil(t * STEP_HZ);
  while (k > 0 && (k - 1) / STEP_HZ >= t) k--;
  while (k / STEP_HZ < t) k++;
  return k / STEP_HZ;
}

export const WEIGHTS = 'crates/sim-core/src/driver/instinct/weights.txt';

export interface Weights {
  format: string;
  layers: number[];
  values: number;
}

/** Reads the committed weights file: its format line, its layer sizes and how many values it holds. */
export function readWeights(): Weights {
  const path = join(repoRoot, WEIGHTS);
  if (!existsSync(path)) throw new Error(`no committed instinct weights at ${WEIGHTS}`);
  const lines = readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));
  const [format, sizes, ...rest] = lines;
  const layers = (sizes ?? '').split(/\s+/).map(Number);
  for (const v of rest) {
    if (!Number.isFinite(Number(v))) throw new Error(`a weight that is not a number: ${v}`);
  }
  return { format: format ?? '', layers, values: rest.length };
}

/** Parameters of a feed-forward network with these layer sizes: weights and biases of each layer. */
export function parametersOf(layers: number[]): number {
  let n = 0;
  for (let i = 1; i < layers.length; i++) n += (layers[i - 1]! + 1) * layers[i]!;
  return n;
}

/** The team car's classification row and its incidents. */
export function teamResult(result: Json): { row: Json; incidents: Json[] } {
  const row = result.classification.find((c: Json) => c.car_id === 'team');
  if (!row) throw new Error('the team car is not classified');
  return { row, incidents: result.incidents.filter((i: Json) => i.car_id === 'team') };
}

/** Mean wear of the four tires, 0 to 1. */
export const meanWear = (w: Json): number => (w.fl + w.fr + w.rl + w.rr) / 4;
