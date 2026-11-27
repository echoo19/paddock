// QA's gate 4 measurements on the canonical WASM build. Each command writes one JSON file
// under artifacts/gates/phase4/ (every race's outcome, so the tables can be recomputed).
//
//   node tests/gates/phase4/measure.mjs faster   [--seeds 200] [--only case[,case]] [--tracks id[,id]]
//   node tests/gates/phase4/measure.mjs controls [--seeds 200] [--tracks long-reach] [--only equal]
//   node tests/gates/phase4/measure.mjs finish   [--seeds 200]
//   node tests/gates/phase4/measure.mjs plan     [--seeds 50] [--pairs 12]   pairs 2% apart, by how far their theoretical laps are apart
//
// PADDOCK_QA_WORKERS sets the number of worker threads.
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { WasmPool, publicTracks, repoUrl } from '../support/wasm-pool.mjs';
import { randomDesigns, simVersion } from '../support/designs.mjs';
import {
  CASES,
  FIELD_SIZE,
  PLAN_BLIND,
  RACE_LAPS,
  baselineDesigns,
  gapPct,
  gridOf,
  planBlindPair,
  planBlindPairs,
  raceRequest,
  reference,
  ruleset,
  soloPace,
  summarize,
  tally,
  tunePair,
} from './scenarios.mjs';

const argv = process.argv.slice(2);
const command = argv[0];
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const seedCount = Number(opt('seeds', 200));
const seeds = Array.from({ length: seedCount }, (_, i) => i + 1);
const trackFilter = opt('tracks');
const tracks = publicTracks().filter((t) => !trackFilter || trackFilter.split(',').includes(t.id));
const only = opt('only');
const outDir = new URL('artifacts/gates/phase4/', repoUrl);
mkdirSync(outDir, { recursive: true });

const pool = new WasmPool();
const started = Date.now();
const loadStart = loadavg();
const log = (s) => console.log(`[${((Date.now() - started) / 1000).toFixed(0)}s] ${s}`);

async function races(cars, track, watch, carsForSeed) {
  const out = await Promise.all(
    seeds.map(async (seed) => {
      const grid = carsForSeed ? carsForSeed(seed) : cars;
      const { value, ms } = await pool.call('run_race', raceRequest(grid, track, seed));
      return { ...summarize(value.result, watch), ms: Math.round(ms) };
    }),
  );
  return out;
}

const soloBrief = (s) => ({
  pace_s: s.pace_s,
  best_lap_s: s.best_lap_s,
  top_speed_kph: s.top_speed_kph,
  theoretical_lap_s: s.theoretical_lap_s,
  first_flying_lap_s: s.lap_times_s[1],
  last_lap_s: s.lap_times_s.at(-1),
});

function line(name, track, t) {
  return (
    `${name} ${track.id}: gained ${t.gained}/${t.races} (${t.gained_pct.toFixed(1)}%), ` +
    `finishing places P1..P8 ${t.positions.join(' ')}, mean P${t.mean_position.toFixed(2)}, ` +
    `dnf cars ${t.dnf_cars}, contacts ${t.contacts_per_race.toFixed(2)}/race, ` +
    `track limits ${t.track_limits_per_race.toFixed(2)}/race`
  );
}

/**
 * Race rows without what their `cars` list already says (statuses, laps), the replay hash and
 * the wall time: the files stay small enough to keep in the repository.
 */
function slimRows(value) {
  if (Array.isArray(value)) return value.map(slimRows);
  if (value === null || typeof value !== 'object') return value;
  const isRace = 'result_hash' in value && 'cars' in value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !(isRace && ['replay_hash', 'statuses', 'laps', 'ms'].includes(key)))
      .map(([key, v]) => [key, key === 'races' || !isRace ? slimRows(v) : v]),
  );
}

function save(name, body) {
  const doc = {
    sim_version: simVersion(),
    ruleset: ruleset.id,
    laps: RACE_LAPS,
    cars: FIELD_SIZE,
    seeds: [seeds[0], seeds.at(-1)],
    workers: pool.size,
    load_start: loadStart,
    load_end: loadavg(),
    wall_s: Math.round((Date.now() - started) / 1000),
    ...body,
  };
  writeFileSync(new URL(`${name}.json`, outDir), JSON.stringify(slimRows(doc)) + '\n');
  log(`wrote artifacts/gates/phase4/${name}.json`);
}

async function faster() {
  const cases = [];
  for (const [name, family] of Object.entries(CASES)) {
    if (only && !only.split(',').includes(name)) continue;
    for (const track of tracks) {
      const pair = await tunePair(pool, family, track);
      const rows = await races(gridOf(pair.field, pair.fast), track, 'fast');
      const t = tally(rows);
      log(`${line(name, track, t)}; gap ${pair.gap_pct.toFixed(3)}%`);
      cases.push({
        case: name,
        about: family.about,
        track: track.id,
        t: pair.t,
        gap_pct: pair.gap_pct,
        plan_gap_pct: pair.plan_gap_pct,
        fast: pair.fast,
        field: pair.field,
        fast_solo: soloBrief(pair.fast_solo),
        field_solo: soloBrief(pair.field_solo),
        tally: t,
        races: rows,
      });
    }
  }
  if (!only || only.split(',').includes('plan-blind')) {
    for (const track of tracks) {
      const pair = await planBlindPair(pool, track);
      const rows = await races(gridOf(pair.field, pair.fast), track, 'fast');
      const t = tally(rows);
      log(
        `${line('plan-blind', track, t)}; gap ${pair.gap_pct.toFixed(3)}%, by plan ${pair.plan_gap_pct.toFixed(3)}%`,
      );
      cases.push({
        case: 'plan-blind',
        about: PLAN_BLIND.about,
        track: track.id,
        t: null,
        gap_pct: pair.gap_pct,
        plan_gap_pct: pair.plan_gap_pct,
        fast: pair.fast,
        field: pair.field,
        fast_solo: soloBrief(pair.fast_solo),
        field_solo: soloBrief(pair.field_solo),
        tally: t,
        races: rows,
      });
    }
  }
  save(only ? `faster-car-${only.replaceAll(',', '-')}` : 'faster-car', { cases });
}

/**
 * How the result depends on what the driver's plan says: `--pairs` pairs per track (12), all 2.00%
 * apart on solo pace, spread evenly over the range of gaps between their theoretical laps.
 */
async function plan() {
  const out = [];
  for (const track of tracks) {
    const pairs = await planBlindPairs(pool, track);
    const count = Math.min(Number(opt('pairs', 12)), pairs.length);
    const picked = Array.from(
      { length: count },
      (_, i) => pairs[Math.round((i * (pairs.length - 1)) / (count - 1))],
    );
    for (const pair of picked) {
      const rows = await races(gridOf(pair.field, pair.fast), track, 'fast');
      const t = tally(rows);
      log(
        `plan gap ${pair.plan_gap_pct.toFixed(2)}% (real ${pair.gap_pct.toFixed(2)}%) ${track.id}: gained ${t.gained}/${t.races} (${t.gained_pct.toFixed(1)}%), mean P${t.mean_position.toFixed(2)}, top speed fast ${pair.fast_solo.top_speed_kph} field ${pair.field_solo.top_speed_kph}`,
      );
      out.push({
        track: track.id,
        pairs_in_sample: pairs.length,
        gap_pct: pair.gap_pct,
        plan_gap_pct: pair.plan_gap_pct,
        fast: pair.fast,
        field: pair.field,
        fast_solo: soloBrief(pair.fast_solo),
        field_solo: soloBrief(pair.field_solo),
        tally: t,
        races: rows,
      });
    }
    const all = pairs.map((p) => p.plan_gap_pct);
    log(
      `${track.id}: ${pairs.length} pairs 2% apart in the sample; theoretical-lap gap under 1%: ${all.filter((g) => g < 1).length}, 1 to 1.5%: ${all.filter((g) => g >= 1 && g < 1.5).length}, 1.5% and over: ${all.filter((g) => g >= 1.5).length}`,
    );
    out.push({ track: track.id, all_plan_gaps_pct: all });
  }
  save('plan-gap', { about: PLAN_BLIND.about, rows: out });
}

async function controls() {
  const out = [];
  const grip = CASES.grip;
  const wants = (name) => !only || only.split(',').includes(name);
  const suffix = [trackFilter, only].filter(Boolean).map((x) => '-' + x.replaceAll(',', '-'));
  const controlsFile = `controls${suffix.join('')}`;
  for (const track of tracks) {
    const run = async (name, about, cars, watch, extra = {}) => {
      if (!wants(name)) return;
      const rows = await races(cars, track, watch);
      const t = tally(rows);
      log(line(name, track, t));
      out.push({ control: name, about, track: track.id, ...extra, tally: t, races: rows });
      // Saved after every control, so a failure later in the list loses nothing.
      save(controlsFile, { controls: out });
    };
    const two = await tunePair(pool, grip, track);
    const brief = (p) => ({
      gap_pct: p.gap_pct,
      fast_solo: soloBrief(p.fast_solo),
      field_solo: soloBrief(p.field_solo),
    });

    await run(
      'equal',
      'eight schema reference cars; the last car is watched',
      gridOf(reference, reference),
      'fast',
    );
    for (const gap of [0.8, 1.2]) {
      if (!wants(`gap-${gap}`)) continue;
      const p = await tunePair(pool, grip, track, gap);
      await run(
        `gap-${gap}`,
        `grip case at ${gap}% instead of 2%, fast car last`,
        gridOf(p.field, p.fast),
        'fast',
        brief(p),
      );
    }
    await run(
      'pole',
      'grip case at 2%, the fast car on pole',
      gridOf(two.field, two.fast, true),
      'fast',
      brief(two),
    );
    // The slower car last: the field is the reference, the last car the 2% slower one.
    await run(
      'slower-last',
      'the car starting last is 2% slower than the seven ahead',
      gridOf(two.fast, two.field),
      'fast',
      brief(two),
    );
    // Soft tires: quicker when fresh, fading over the race distance.
    const soft = structuredClone(reference);
    soft.tires.compound = 'soft';
    const [softSolo, refSolo] = await Promise.all([
      soloPace(pool, soft, track),
      soloPace(pool, reference, track),
    ]);
    await run(
      'soft-tires',
      'last car is the reference on soft tires (quick fresh, fading), field the reference on medium',
      gridOf(reference, soft),
      'fast',
      {
        gap_pct: gapPct(refSolo.pace_s, softSolo.pace_s),
        fresh_lap_gap_pct: gapPct(refSolo.lap_times_s[1], softSolo.lap_times_s[1]),
        last_lap_gap_pct: gapPct(refSolo.lap_times_s.at(-1), softSolo.lap_times_s.at(-1)),
        fast_solo: soloBrief(softSolo),
        field_solo: soloBrief(refSolo),
      },
    );
    // A spread field: seven cars 1.4 to 2.6% slower than the fast car (0.2 apart), slowest on pole.
    const spreadGaps = [2.6, 2.4, 2.2, 2.0, 1.8, 1.6, 1.4];
    const spread = [];
    for (const g of wants('spread-field') ? spreadGaps : [])
      spread.push(await tunePair(pool, grip, track, g));
    await run(
      'spread-field',
      'fast car last behind seven cars 2.6 to 1.4% slower than it, slowest on pole',
      gridOf(
        spread.map((p) => p.field),
        reference,
      ),
      'fast',
      {
        field_gaps_pct: spread.map((p) => p.gap_pct),
      },
    );
    // The same, but every car ahead is at least 2% slower: seven cars 3.0 to 2.0% slower than
    // the fast car, slowest on pole. Tells a field that is merely uneven from one that holds a
    // car less than 2% slower.
    const slowerGaps = [3.0, 2.83, 2.67, 2.5, 2.33, 2.17, 2.0];
    const slower = [];
    for (const g of wants('slower-field') ? slowerGaps : [])
      slower.push(await tunePair(pool, grip, track, g));
    await run(
      'slower-field',
      'fast car last behind seven cars 3.0 to 2.0% slower than it, slowest on pole',
      gridOf(
        slower.map((p) => p.field),
        reference,
      ),
      'fast',
      {
        field_gaps_pct: slower.map((p) => p.gap_pct),
      },
    );
    // Reversed grid by pace: eight cars 0.4% apart, slowest on pole, fastest last (0.4 because
    // the understeer family reaches about 3% on Long Reach).
    const ladderGaps = [2.8, 2.4, 2.0, 1.6, 1.2, 0.8, 0.4];
    const ladder = [];
    for (const g of wants('reversed-grid') ? ladderGaps : [])
      ladder.push(await tunePair(pool, grip, track, g));
    await run(
      'reversed-grid',
      'eight cars 0.4% apart in pace, slowest on pole, fastest last',
      gridOf(
        ladder.map((p) => p.field),
        reference,
      ),
      'fast',
      {
        field_gaps_pct: ladder.map((p) => p.gap_pct),
      },
    );
  }
}

async function finish() {
  const out = [];
  const base = baselineDesigns();
  const baselineGrid = Array.from({ length: FIELD_SIZE }, (_, i) => ({
    car_id: `car${i + 1}`,
    name: `${base[i % 4].name} ${1 + Math.floor(i / 4)}`,
    design: base[i % 4].design,
  }));
  // Eight random valid designs per seed (sensible gearing, so that cars race instead of
  // crawling in one short gear), a different eight for every seed and track.
  const random = randomDesigns(4004, FIELD_SIZE * seedCount * 3, ruleset, {
    gearing: 'sensible',
  }).designs;
  const uniform = randomDesigns(4005, FIELD_SIZE * seedCount * 3, ruleset, {
    gearing: 'uniform',
  }).designs;
  const randomGrid = (pool_, trackIndex) => (seed) =>
    Array.from({ length: FIELD_SIZE }, (_, i) => ({
      car_id: `car${i + 1}`,
      name: `Random ${i + 1}`,
      design: pool_[(trackIndex * seedCount + (seed - 1)) * FIELD_SIZE + i],
    }));
  const allTracks = publicTracks();
  for (const track of tracks) {
    const ti = allTracks.findIndex((t) => t.id === track.id);
    const grids = [
      [
        'baselines',
        'the four baseline entries twice over, in the order reference, random, optimizer-20, optimizer-unlimited',
        baselineGrid,
        undefined,
      ],
      ['reference', 'eight schema reference cars', gridOf(reference, reference), undefined],
      [
        'random-sensible',
        'eight random valid designs per seed, sensible gearing (QA generator, seed 4004)',
        undefined,
        randomGrid(random, ti),
      ],
      [
        'random-uniform',
        'eight random valid designs per seed, every number uniform including the gears (QA generator, seed 4005)',
        undefined,
        randomGrid(uniform, ti),
      ],
    ];
    for (const [name, about, cars, perSeed] of grids) {
      if (only && !only.split(',').includes(name)) continue;
      const rows = await races(cars, track, 'car8', perSeed);
      const dnfRaces = rows.filter((r) => r.dnf > 0);
      const unfinished = rows.filter((r) => r.winner_laps < RACE_LAPS);
      log(
        `${name} ${track.id}: ${rows.length} races, ${dnfRaces.length} with a dnf (${rows.reduce((a, r) => a + r.dnf, 0)} cars), ` +
          `${unfinished.length} where nobody completed ${RACE_LAPS} laps, contacts ${(rows.reduce((a, r) => a + r.contacts, 0) / rows.length).toFixed(2)}/race, ` +
          `sim speed ${(rows.reduce((a, r) => a + r.last_flag_s, 0) / rows.reduce((a, r) => a + r.ms / 1000, 0)).toFixed(0)}x per worker`,
      );
      out.push({ grid: name, about, track: track.id, races: rows });
    }
  }
  save(only ? `finish-${only.replaceAll(',', '-')}` : 'finish', { grids: out });
}

const commands = { faster, controls, finish, plan };
if (!commands[command]) {
  console.error(
    'usage: measure.mjs faster|controls|finish|plan [--seeds N] [--only a,b] [--tracks id,id]',
  );
  process.exit(2);
}
try {
  await commands[command]();
} finally {
  await pool.close();
}
