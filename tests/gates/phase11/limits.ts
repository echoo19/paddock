/**
 * SPEC "The driver lab", What the agent controls: every limit of the table, at both ends, as
 * configurations one step outside it (and, for the server, the values at the limits themselves,
 * which must be accepted). The settings are named as JSON pointers into the configuration
 * (`schemas/lab-train-config.schema.json`; docs/API.md: "naming the setting as a JSON pointer").
 *
 * `at` lists the pointers that name the setting: one where the setting is a single field; for a
 * rule over several fields (no car at all, no track at all, no manner above zero, min above max)
 * the object that holds them or the field that breaks it.
 */
import { smallConfig, type Json } from './support-lab.js';

export interface Outside {
  name: string;
  config: Json;
  at: string[];
}

const set = (path: string[], value: Json): Json => {
  const c = structuredClone(smallConfig());
  let o = c;
  for (const k of path.slice(0, -1)) o = o[k];
  o[path[path.length - 1]!] = value;
  return c;
};
const drop = (path: string[]): Json => {
  const c = structuredClone(smallConfig());
  let o = c;
  for (const k of path.slice(0, -1)) o = o[k];
  delete o[path[path.length - 1]!];
  return c;
};
const ptr = (path: string[]) => '/' + path.join('/');

/** A numeric limit: one below the least and one above the most (and, for integers, a fraction). */
function range(path: string[], lo: number, hi: number, step: number, integer: boolean): Outside[] {
  const p = ptr(path);
  const out: Outside[] = [
    { name: `${p} below ${lo}`, config: set(path, lo - step), at: [p] },
    { name: `${p} above ${hi}`, config: set(path, hi + step), at: [p] },
  ];
  if (integer) out.push({ name: `${p} not an integer`, config: set(path, lo + 0.5), at: [p] });
  return out;
}

export const OUTSIDE: Outside[] = [
  // Seed: any 32-bit integer.
  ...range(['seed'], 0, 4294967295, 1, true),
  // Hidden layers: one or two, each 4 to 64 units.
  { name: 'no hidden layer', config: set(['hidden'], []), at: ['/hidden'] },
  { name: 'three hidden layers', config: set(['hidden'], [8, 8, 8]), at: ['/hidden'] },
  { name: 'a first layer of 3 units', config: set(['hidden'], [3]), at: ['/hidden/0'] },
  { name: 'a first layer of 65 units', config: set(['hidden'], [65]), at: ['/hidden/0'] },
  { name: 'a second layer of 3 units', config: set(['hidden'], [8, 3]), at: ['/hidden/1'] },
  { name: 'a second layer of 65 units', config: set(['hidden'], [8, 65]), at: ['/hidden/1'] },
  // Inputs: which of the listed groups, each once; speed and the command are always in, not chosen.
  {
    name: 'an input group that does not exist',
    config: set(['inputs'], ['line', 'radio']),
    at: ['/inputs/1', '/inputs'],
  },
  {
    name: 'an input group twice',
    config: set(['inputs'], ['line', 'line']),
    at: ['/inputs', '/inputs/1'],
  },
  // DAgger: 1 to 20 iterations, 4 to 64 runs each, 1 to 3 laps per run.
  ...range(['iterations'], 1, 20, 1, true),
  ...range(['runs'], 4, 64, 1, true),
  ...range(['laps'], 1, 3, 1, true),
  // Training cars: 0 to 32 random designs; at least one car in all.
  ...range(['training_cars', 'random_designs'], 0, 32, 1, true),
  {
    name: 'no training car at all',
    config: set(['training_cars'], { reference: false, baselines: false, random_designs: 0 }),
    at: ['/training_cars', '/training_cars/reference', '/training_cars/random_designs'],
  },
  {
    name: 'redraw with no random designs',
    config: set(['training_cars'], {
      reference: true,
      baselines: false,
      random_designs: 0,
      redraw: true,
    }),
    at: ['/training_cars/redraw', '/training_cars/random_designs', '/training_cars'],
  },
  // Training tracks: public ones that exist, 0 to 6 generated, at least one in all.
  ...range(['tracks', 'generated'], 0, 6, 1, true),
  {
    name: 'a public track that does not exist',
    config: set(['tracks'], { public: ['copper-quay', 'qa-no-such-track'], generated: 0 }),
    at: ['/tracks/public/1', '/tracks/public'],
  },
  {
    name: 'a public track twice',
    config: set(['tracks'], { public: ['copper-quay', 'copper-quay'], generated: 0 }),
    at: ['/tracks/public', '/tracks/public/1'],
  },
  {
    name: 'no training track at all',
    config: set(['tracks'], { public: [], generated: 0 }),
    at: ['/tracks', '/tracks/public', '/tracks/generated'],
  },
  // Runs: the race share 0 to 1, with 1 to 4 other cars.
  ...range(['race_share'], 0, 1, 0.01, false),
  {
    name: 'race_cars min 0',
    config: set(['race_cars'], { min: 0, max: 4 }),
    at: ['/race_cars/min'],
  },
  {
    name: 'race_cars max 5',
    config: set(['race_cars'], { min: 1, max: 5 }),
    at: ['/race_cars/max'],
  },
  {
    name: 'race_cars min above max',
    config: set(['race_cars'], { min: 3, max: 2 }),
    at: ['/race_cars', '/race_cars/min', '/race_cars/max'],
  },
  // Manners: a weight for each (0 to 1), at least one above zero.
  ...(['push', 'balanced', 'save_tires', 'defend'] as const).flatMap((m) =>
    range(['manners', m], 0, 1, 0.01, false),
  ),
  {
    name: 'no manner above zero',
    config: set(['manners'], { push: 0, balanced: 0, save_tires: 0, defend: 0 }),
    at: [
      '/manners',
      '/manners/push',
      '/manners/balanced',
      '/manners/save_tires',
      '/manners/defend',
    ],
  },
  // Fit: epochs 1 to 8, final epochs 1 to 12, learning rates 1e-5 to 1e-2, batch 32 to 1024.
  ...range(['fit', 'epochs'], 1, 8, 1, true),
  ...range(['fit', 'final_epochs'], 1, 12, 1, true),
  {
    name: '/fit/lr_start below 1e-5',
    config: set(['fit', 'lr_start'], 0.000009),
    at: ['/fit/lr_start'],
  },
  {
    name: '/fit/lr_start above 1e-2',
    config: set(['fit', 'lr_start'], 0.0101),
    at: ['/fit/lr_start'],
  },
  { name: '/fit/lr_end below 1e-5', config: set(['fit', 'lr_end'], 0.000009), at: ['/fit/lr_end'] },
  { name: '/fit/lr_end above 1e-2', config: set(['fit', 'lr_end'], 0.0101), at: ['/fit/lr_end'] },
  ...range(['fit', 'batch'], 32, 1024, 1, true),
  // The shape of the configuration itself.
  { name: 'a setting missing (seed)', config: drop(['seed']), at: ['/seed', ''] },
  {
    name: 'a setting missing (fit.batch)',
    config: drop(['fit', 'batch']),
    at: ['/fit/batch', '/fit'],
  },
  { name: 'a setting that does not exist', config: set(['qa_extra'], 1), at: ['/qa_extra', ''] },
];

/**
 * Configurations at the limits, every one of them legal. Each sets several settings to an end of
 * their range; together they reach both ends of every numeric limit of the table. Their cost in
 * training laps is in the name.
 */
export const AT_LIMITS: { name: string; config: Json }[] = [
  {
    name: 'the least of everything (4 laps)',
    config: {
      seed: 0,
      hidden: [4],
      inputs: [],
      iterations: 1,
      runs: 4,
      laps: 1,
      training_cars: { reference: true, baselines: false, random_designs: 0 },
      tracks: { public: ['copper-quay'], generated: 0 },
      race_share: 0,
      race_cars: { min: 1, max: 1 },
      noise: false,
      kicks: false,
      manners: { push: 0, balanced: 1, save_tires: 0, defend: 0 },
      fit: { epochs: 1, final_epochs: 1, lr_start: 0.00001, lr_end: 0.00001, batch: 32 },
    },
  },
  {
    name: 'the widest network, every input, every car and track kind (8 laps)',
    config: {
      seed: 4294967295,
      hidden: [64, 64],
      inputs: ['car_dynamics', 'line', 'profile', 'landmarks', 'cars', 'tires'],
      iterations: 2,
      runs: 4,
      laps: 1,
      training_cars: { reference: true, baselines: true, random_designs: 32 },
      tracks: { public: ['copper-quay', 'hollow-ridge', 'long-reach'], generated: 6 },
      race_share: 1,
      race_cars: { min: 4, max: 4 },
      noise: true,
      kicks: true,
      manners: { push: 1, balanced: 1, save_tires: 1, defend: 1 },
      fit: { epochs: 8, final_epochs: 12, lr_start: 0.01, lr_end: 0.01, batch: 1024 },
    },
  },
  {
    name: 'the most iterations, a two-layer network of the least width (80 laps)',
    config: {
      seed: 123456789,
      hidden: [4, 4],
      inputs: ['landmarks', 'cars'],
      iterations: 20,
      runs: 4,
      laps: 1,
      training_cars: { reference: false, baselines: true, random_designs: 1, redraw: true },
      tracks: { public: [], generated: 1 },
      race_share: 0.5,
      race_cars: { min: 1, max: 4 },
      noise: true,
      kicks: false,
      manners: { push: 0.25, balanced: 0.3, save_tires: 0.25, defend: 0.2 },
      fit: { epochs: 1, final_epochs: 1, lr_start: 0.003, lr_end: 0.0001, batch: 256 },
    },
  },
  {
    name: 'the most runs (64 laps)',
    config: {
      seed: 2026,
      hidden: [16],
      inputs: ['line', 'profile', 'cars'],
      iterations: 1,
      runs: 64,
      laps: 1,
      training_cars: { reference: true, baselines: true, random_designs: 4 },
      tracks: { public: ['hollow-ridge'], generated: 0 },
      race_share: 0.3,
      manners: { push: 0.5, balanced: 0.5, save_tires: 0, defend: 0 },
      fit: { epochs: 2, final_epochs: 3, lr_start: 0.002, lr_end: 0.0002, batch: 128 },
    },
  },
  {
    name: 'the most laps per run (24 laps)',
    config: {
      seed: 77,
      hidden: [32],
      inputs: ['car_dynamics', 'line', 'profile', 'tires'],
      iterations: 2,
      runs: 4,
      laps: 3,
      training_cars: { reference: false, baselines: false, random_designs: 2 },
      tracks: { public: ['long-reach'], generated: 0 },
      race_share: 0.25,
      race_cars: { min: 2, max: 3 },
      manners: { push: 0, balanced: 0.5, save_tires: 0.5, defend: 0 },
      fit: { epochs: 3, final_epochs: 4, lr_start: 0.004, lr_end: 0.0004, batch: 512 },
    },
  },
];
