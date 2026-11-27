// QA's gate 3 measurements on the canonical WASM build. Each command writes one JSON file
// under artifacts/gates/phase3/.
//
//   node tests/gates/phase3/measure.mjs pool     re-score every candidate of the balance run
//   node tests/gates/phase3/measure.mjs sweep    re-run its sensitivity sweep, and QA's own from three bases
//   node tests/gates/phase3/measure.mjs random   re-score its random sample, and QA's own samples
//   node tests/gates/phase3/measure.mjs local    one-step neighbours of each winner (is it a local best?)
//   node tests/gates/phase3/measure.mjs extras   the remaining stored tables, re-run
//
// PADDOCK_QA_WORKERS sets the number of worker threads.
import { mkdirSync, writeFileSync } from 'node:fs';
import { WasmPool, percentile, publicTracks, repoUrl, readJson } from '../support/wasm-pool.mjs';
import { randomDesigns, simVersion, validate } from '../support/designs.mjs';
import {
  PARAMETERS,
  SCORE_LAPS,
  SCORE_SEED,
  aliveness,
  boundOf,
  contentHash,
  differs,
  dragLimitedKph,
  loadBalance,
  protocolTracks,
  ruleset,
  runSweeps,
  schemaReference,
  score,
} from './support.mjs';

const command = process.argv[2];
const outDir = new URL('artifacts/gates/phase3/', repoUrl);
mkdirSync(outDir, { recursive: true });
const pool = new WasmPool();
const started = Date.now();
const log = (s) => console.log(`[${((Date.now() - started) / 1000).toFixed(0)}s] ${s}`);
const balance = loadBalance();
const pub = publicTracks();
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const r3 = (x) => Number(x.toFixed(3));

function save(name, body) {
  const doc = {
    sim_version: simVersion(),
    data_sim_version: balance.sim_version,
    ruleset_hash: contentHash(ruleset),
    data_ruleset_hash: balance.ruleset_hash,
    score: { laps: SCORE_LAPS, seed: SCORE_SEED },
    wall_s: Math.round((Date.now() - started) / 1000),
    ...body,
  };
  writeFileSync(new URL(`${name}.json`, outDir), JSON.stringify(doc) + '\n');
  log(`wrote artifacts/gates/phase3/${name}.json`);
}

/** Flying laps against the car's own theoretical lap and its drag-limited top speed. */
function floorOf(design, s) {
  // A lap with a penalty is not a clean lap; lap 1 is from a standing start but still counts
  // (it can only be slower).
  const clean = s.lap_times_s.filter((_, i) => s.lap_penalties_s[i] === 0);
  const fastest = clean.length ? Math.min(...clean) : null;
  return {
    fastest_clean_lap_s: fastest,
    theoretical_lap_s: s.theoretical_lap_s,
    lap_margin_pct: fastest === null ? null : 100 * (fastest / s.theoretical_lap_s - 1),
    top_speed_kph: s.top_speed_kph,
    drag_limited_kph: r3(dragLimitedKph(design)),
  };
}

async function poolCommand() {
  const tracks = await protocolTracks(pool);
  const stored = balance.protocol.tracks;
  const trackCheck = tracks.map((t, i) => ({
    id: t.id,
    stored_id: stored[i].id,
    hash: contentHash(t),
    stored_hash: stored[i].hash,
    same: t.id === stored[i].id && contentHash(t) === stored[i].hash,
  }));
  log(`protocol tracks match the data: ${trackCheck.every((t) => t.same)}`);
  const objectives = {
    tight: ['copper-quay'],
    mixed: ['hollow-ridge'],
    fast: ['long-reach'],
    public: pub.map((t) => t.id),
    protocol: tracks.map((t) => t.id),
  };
  const candidates = await Promise.all(
    balance.candidates.map(async (c) => {
      const scores = await Promise.all(tracks.map((t) => score(pool, c.design, t)));
      const rows = scores.map((s, i) => ({
        track_id: tracks[i].id,
        scored_s: s.scored_s,
        stored_s: c.protocol[i].scored_s,
        status: s.status,
        stored_status: c.protocol[i].status,
        ...floorOf(c.design, s),
      }));
      const v = validate(c.design, ruleset);
      return { name: c.name, valid: v.valid, cost: v.cost.total, mass_kg: v.mass_kg, rows };
    }),
  );
  const mismatches = candidates.flatMap((c) =>
    c.rows
      .filter((r) => r.scored_s !== r.stored_s || r.status !== r.stored_status)
      .map((r) => ({ name: c.name, ...r })),
  );
  log(
    `${candidates.length} candidates x ${tracks.length} tracks re-scored: ${mismatches.length} differ from the data`,
  );
  const total = (c, o) =>
    sum(c.rows.filter((r) => objectives[o].includes(r.track_id)).map((r) => r.scored_s));
  const winners = {};
  for (const o of Object.keys(objectives)) {
    let best = 0;
    candidates.forEach((c, i) => {
      if (total(c, o) < total(candidates[best], o) - 1e-9) best = i;
    });
    const w = balance.winners[o];
    const rescoredWinner = sum(
      await Promise.all(
        tracks
          .filter((t) => objectives[o].includes(t.id))
          .map(async (t) => (await score(pool, w.design, t)).scored_s),
      ),
    );
    const v = validate(w.design, ruleset);
    winners[o] = {
      best_in_pool: candidates[best].name,
      best_in_pool_s: r3(total(candidates[best], o)),
      stored_winner: w.name,
      stored_s: w.total_s,
      rescored_s: r3(rescoredWinner),
      valid: v.valid,
      cost: v.cost.total,
      mass_kg: v.mass_kg,
      design_is_pool_best:
        JSON.stringify(balance.candidates[best].design) === JSON.stringify(w.design),
    };
    log(
      `${o}: stored ${w.total_s} (${w.name}), re-scored ${winners[o].rescored_s}, pool best ${winners[o].best_in_pool_s} (${candidates[best].name}), cost ${v.cost.total}`,
    );
  }
  const order = ['tight', 'mixed', 'fast', 'public', 'protocol'];
  const designs = order.map((o) => balance.winners[o].design);
  const table = PARAMETERS.map((p) => {
    const bounds = designs.map((d) => boundOf(p, d));
    const values = designs.map((d) => p.get(d));
    return {
      parameter: p.name,
      values,
      bounds,
      same_bound_in_all: bounds[0] !== null && bounds.every((b) => b === bounds[0]),
      same_choice_in_all:
        p.kind !== 'continuous' && p.kind !== 'gearing' && values.every((v) => v === values[0]),
      tight_vs_fast_differs: differs(p, balance.winners.tight.design, balance.winners.fast.design),
    };
  });
  const gearCounts = designs.map((d) => d.powertrain.gear_ratios.length);
  log(
    `tight vs fast differ in ${table.filter((r) => r.tight_vs_fast_differs).length}: ${table
      .filter((r) => r.tight_vs_fast_differs)
      .map((r) => r.parameter)
      .join(', ')}`,
  );
  log(
    `same bound in every winner: ${
      table
        .filter((r) => r.same_bound_in_all)
        .map((r) => `${r.parameter} (${r.bounds[0]})`)
        .join(', ') || 'none'
    }`,
  );
  log(
    `same choice in every winner: ${
      table
        .filter((r) => r.same_choice_in_all)
        .map((r) => `${r.parameter} (${r.values[0]})`)
        .join(', ') || 'none'
    }; gear counts ${gearCounts.join('/')}`,
  );

  // The reference car against the optimizer's best.
  const refs = {
    shipped: readJson('packages/baselines/entries/reference.json').design,
    schema: schemaReference,
  };
  const reference = {};
  for (const [name, design] of Object.entries(refs)) {
    const times = await Promise.all(pub.map(async (t) => (await score(pool, design, t)).scored_s));
    const perTrack = pub.map((t, i) => {
      const o = { 'copper-quay': 'tight', 'hollow-ridge': 'mixed', 'long-reach': 'fast' }[t.id];
      const best = winners[o].best_in_pool_s;
      return {
        track_id: t.id,
        reference_s: times[i],
        best_s: best,
        gap_pct: 100 * (times[i] / best - 1),
      };
    });
    const publicTotal = r3(sum(times));
    reference[name] = {
      public_total_s: publicTotal,
      best_public_total_s: winners.public.best_in_pool_s,
      gap_pct: 100 * (publicTotal / winners.public.best_in_pool_s - 1),
      per_track: perTrack,
    };
    log(
      `${name} reference: public total ${publicTotal}, ${reference[name].gap_pct.toFixed(3)}% off the best; per track ${perTrack.map((p) => `${p.track_id} ${p.gap_pct.toFixed(3)}%`).join(', ')}`,
    );
  }
  const floors = candidates.flatMap((c) =>
    c.rows
      .filter((r) => r.lap_margin_pct !== null)
      .map((r) => ({
        name: c.name,
        track_id: r.track_id,
        lap_margin_pct: r.lap_margin_pct,
        top_margin_kph: r.drag_limited_kph - r.top_speed_kph,
      })),
  );
  log(
    `candidates: smallest margin of a clean lap over the theoretical lap ${Math.min(...floors.map((f) => f.lap_margin_pct)).toFixed(3)}%, smallest margin under the drag-limited top speed ${Math.min(...floors.map((f) => f.top_margin_kph)).toFixed(2)} km/h`,
  );
  save('pool', {
    tracks: trackCheck,
    candidates,
    mismatches,
    winners,
    winner_order: order,
    parameters: table,
    gear_counts: gearCounts,
    reference,
  });
}

async function sweepCommand() {
  // 1. Every stored point of the data's own sweep, re-scored.
  const stored = balance.sensitivity;
  log(
    're-running the stored sweep is done through QA sweeps below; stored rows are compared where the values coincide',
  );
  const bases = {
    'shipped reference': stored.base,
    'schema reference': schemaReference,
    'public winner': balance.winners.public.design,
    'tight winner': balance.winners.tight.design,
    'fast winner': balance.winners.fast.design,
  };
  const out = {};
  for (const [name, base] of Object.entries(bases)) {
    const rows = await runSweeps(pool, base, pub);
    const alive = aliveness(rows);
    out[name] = { base, rows, alive };
    log(`${name}: ${alive.map((a) => `${a.parameter} ${a.largest_pct.toFixed(2)}`).join(', ')}`);
    log(
      `${name}: below 0.5%: ${
        alive
          .filter((a) => !a.alive)
          .map((a) => a.parameter)
          .join(', ') || 'none'
      }`,
    );
  }
  // Compare with the stored rows (same base, same values for continuous numbers and scales).
  const mine = out['shipped reference'].rows;
  const compare = [];
  for (const row of stored.rows) {
    const q = mine.find((m) => m.name === row.name);
    if (!q) {
      compare.push({ name: row.name, compared: false });
      continue;
    }
    let worst = 0;
    let points = 0;
    for (const t of row.times) {
      const mt = q.tracks.find((x) => x.track_id === t.track_id);
      row.values.forEach((v, i) => {
        const j = q.labels.indexOf(String(v));
        if (j >= 0) {
          points += 1;
          worst = Math.max(worst, Math.abs(mt.times[j] - t.scored_s[i]));
        }
      });
    }
    compare.push({
      name: row.name,
      compared: points > 0,
      points,
      largest_difference_s: worst,
      stored_max_pct: row.max.pct,
      qa_max_pct: q.largest_pct,
    });
  }
  log(
    `stored sweep rows reproduced: ${compare
      .filter((c) => c.compared)
      .map((c) => `${c.name} ${c.points} pts max diff ${c.largest_difference_s.toFixed(3)} s`)
      .join('; ')}`,
  );
  save('sweep', { bases: out, stored_comparison: compare });
}

function spreadStats(times) {
  const [p5, p25, p50, p75, p95] = [5, 25, 50, 75, 95].map((p) => percentile(times, p));
  return {
    n: times.length,
    min: Math.min(...times),
    p5,
    p25,
    p50,
    p75,
    p95,
    max: Math.max(...times),
    spread_p95_p5_pct: (100 * (p95 - p5)) / p50,
    spread_iqr_pct: (100 * (p75 - p25)) / p50,
  };
}

async function scoreSample(designs) {
  return Promise.all(
    designs.map(async (design) => {
      const scores = await Promise.all(pub.map((t) => score(pool, design, t)));
      return scores.map((s) => ({
        scored_s: s.scored_s,
        status: s.status,
        penalty_s: s.penalty_s,
        ...floorOf(design, s),
      }));
    }),
  );
}

async function randomCommand() {
  const samples = {};
  // The balance run's own sample, regenerated from its sampler and seed.
  const { randomDesigns: theirs } = await import(
    new URL('packages/baselines/dist/sampler.js', repoUrl).href
  );
  const reportDesigns = theirs(balance.random.seed, balance.random.sample_size, ruleset);
  const chosenSame =
    JSON.stringify(reportDesigns[balance.random.chosen_index]) ===
    JSON.stringify(balance.random.chosen_design);
  log(
    `regenerated the report's sample (seed ${balance.random.seed}, ${reportDesigns.length} designs); design #${balance.random.chosen_index} equals the stored random baseline: ${chosenSame}`,
  );
  const sets = [
    ['report sample (baselines sampler, seed 301)', reportDesigns],
    ['QA uniform (seed 3301)', randomDesigns(3301, 500, ruleset, { gearing: 'uniform' }).designs],
    [
      'QA sensible gearing (seed 3302)',
      randomDesigns(3302, 500, ruleset, { gearing: 'sensible' }).designs,
    ],
    [
      'QA sensible gearing, at least 90 points spent (seed 3303)',
      randomDesigns(3303, 300, ruleset, { gearing: 'sensible', minCost: 90 }).designs,
    ],
  ];
  for (const [name, designs] of sets) {
    const rows = await scoreSample(designs);
    const perTrack = pub.map((t, i) => {
      const col = rows.map((r) => r[i]);
      const margins = col.filter((c) => c.lap_margin_pct !== null);
      const below = margins.filter((c) => c.lap_margin_pct < 0);
      const overTop = col.filter((c) => c.top_speed_kph > c.drag_limited_kph);
      return {
        track_id: t.id,
        dnf: col.filter((c) => c.status !== 'finished').length,
        penalised: col.filter((c) => c.penalty_s > 0).length,
        score: spreadStats(col.map((c) => c.scored_s)),
        best_lap: spreadStats(margins.map((c) => c.fastest_clean_lap_s)),
        smallest_lap_margin_pct: Math.min(...margins.map((c) => c.lap_margin_pct)),
        laps_under_theoretical: below.length,
        smallest_top_speed_margin_kph: Math.min(
          ...col.map((c) => c.drag_limited_kph - c.top_speed_kph),
        ),
        over_drag_limit: overTop.length,
        fastest_score_s: Math.min(...col.map((c) => c.scored_s)),
      };
    });
    samples[name] = {
      count: designs.length,
      per_track: perTrack,
      rows: rows.map((r) =>
        r.map((c) => [
          c.scored_s,
          c.status === 'finished' ? 1 : 0,
          c.fastest_clean_lap_s,
          c.theoretical_lap_s,
          c.top_speed_kph,
          c.drag_limited_kph,
        ]),
      ),
    };
    for (const p of perTrack) {
      log(
        `${name} / ${p.track_id}: P5 ${p.score.p5.toFixed(3)} P50 ${p.score.p50.toFixed(3)} P95 ${p.score.p95.toFixed(3)} spread ${p.score.spread_p95_p5_pct.toFixed(1)}% ` +
          `(IQR ${p.score.spread_iqr_pct.toFixed(1)}%), dnf ${p.dnf}, fastest ${p.fastest_score_s}, ` +
          `clean lap over theoretical: min ${p.smallest_lap_margin_pct.toFixed(3)}% (${p.laps_under_theoretical} under), ` +
          `top speed under drag limit: min ${p.smallest_top_speed_margin_kph.toFixed(2)} km/h (${p.over_drag_limit} over)`,
      );
    }
  }
  const storedSpread = balance.random.spread;
  save('random', { chosen_design_reproduced: chosenSame, stored_spread: storedSpread, samples });
}

async function localCommand() {
  const objectives = {
    tight: ['copper-quay'],
    mixed: ['hollow-ridge'],
    fast: ['long-reach'],
    public: pub.map((t) => t.id),
  };
  const out = {};
  for (const [o, ids] of Object.entries(objectives)) {
    const tracks = pub.filter((t) => ids.includes(t.id));
    const total = async (d) =>
      sum(await Promise.all(tracks.map(async (t) => (await score(pool, d, t)).scored_s)));
    const base = balance.winners[o].design;
    const baseS = await total(base);
    const neighbours = [];
    const push = (label, fn) => {
      const d = structuredClone(base);
      fn(d);
      if (validate(d, ruleset).valid) neighbours.push({ label, design: d });
    };
    for (const p of PARAMETERS) {
      if (p.kind === 'continuous') {
        const span = p.limit[1] - p.limit[0];
        for (const step of [-0.04, -0.02, -0.01, 0.01, 0.02, 0.04]) {
          const v = Math.min(p.limit[1], Math.max(p.limit[0], r3(p.get(base) + step * span)));
          if (v !== p.get(base)) push(`${p.name} ${v}`, (d) => p.set(d, v));
        }
      } else if (p.kind === 'gearing') {
        for (const k of [0.96, 0.98, 1.02, 1.04]) {
          push(
            `final drive x${k}`,
            (d) => (d.powertrain.final_drive = r3(d.powertrain.final_drive * k)),
          );
          base.powertrain.gear_ratios.forEach((_, i) =>
            push(
              `gear ${i + 1} x${k}`,
              (d) => (d.powertrain.gear_ratios[i] = r3(d.powertrain.gear_ratios[i] * k)),
            ),
          );
        }
      } else {
        for (const v of p.scale) if (v !== p.get(base)) push(`${p.name} ${v}`, (d) => p.set(d, v));
      }
    }
    const scored = await Promise.all(
      neighbours.map(async (n) => ({ label: n.label, total_s: r3(await total(n.design)) })),
    );
    scored.sort((a, b) => a.total_s - b.total_s);
    const better = scored.filter((s) => s.total_s < baseS - 1e-9);
    out[o] = { winner_s: r3(baseS), neighbours: scored.length, better };
    log(
      `${o}: winner ${baseS.toFixed(3)}, ${scored.length} legal one-step neighbours, ${better.length} faster${better.length ? `: best ${better[0].label} ${better[0].total_s} (${(100 * (better[0].total_s / baseS - 1)).toFixed(3)}%)` : ''}`,
    );
  }
  save('local', { objectives: out });
}

/** The rest of the stored tables, each re-run: every number that is one or a few time trials. */
async function extrasCommand() {
  const tracks = await protocolTracks(pool);
  const byId = Object.fromEntries(tracks.map((t) => [t.id, t]));
  const objectives = {
    tight: ['copper-quay'],
    mixed: ['hollow-ridge'],
    fast: ['long-reach'],
    public: pub.map((t) => t.id),
    protocol: tracks.map((t) => t.id),
  };
  const total = async (design, ids) =>
    r3(
      sum(await Promise.all(ids.map(async (id) => (await score(pool, design, byId[id])).scored_s))),
    );
  const checks = [];
  const check = (table, label, mine, stored) =>
    checks.push({ table, label, mine, stored, same: mine === stored });

  for (const c of balance.choices)
    check(
      'choice searches',
      `${c.group} ${c.value} on ${c.objective}`,
      await total(c.design, objectives[c.objective]),
      c.total_s,
    );
  for (const a of balance.archetypes)
    check(
      'archetypes',
      `${a.fixed.engine_tier}${a.fixed.drivetrain}`,
      await total(a.design, objectives.public),
      a.total_s,
    );
  for (const e of balance.endpoint) {
    check(
      'endpoint test',
      `${e.objective} pinned ${e.parameter}=${e.bound}`,
      await total(e.pinned, objectives[e.objective]),
      e.pinned_s,
    );
    const p = PARAMETERS.find((x) => x.name === e.parameter);
    check(
      'endpoint test',
      `${e.objective} pinned ${e.parameter} is at ${e.bound_value}`,
      p.get(e.pinned),
      e.bound_value,
    );
    check(
      'endpoint test',
      `${e.objective} pinned ${e.parameter}=${e.bound} is legal`,
      validate(e.pinned, ruleset).valid,
      true,
    );
  }
  for (const l of balance.limited.seeds) {
    check(
      '20-run optimizer',
      `seed ${l.seed} public`,
      await total(l.best, objectives.public),
      l.public_total_s,
    );
    check(
      '20-run optimizer',
      `seed ${l.seed} protocol`,
      await total(l.best, objectives.protocol),
      l.protocol_total_s,
    );
  }
  for (const e of balance.reference_edits) {
    check(
      'reference edits',
      `${e.name} public`,
      await total(e.design, objectives.public),
      e.public_total_s,
    );
    check(
      'reference edits',
      `${e.name} protocol`,
      await total(e.design, objectives.protocol),
      e.protocol_total_s,
    );
  }
  const entries = {
    reference: 'reference',
    random: 'random',
    optimizer_20: 'optimizer-20',
    optimizer_unlimited: 'optimizer-unlimited',
  };
  for (const [key, file] of Object.entries(entries)) {
    const design = readJson(`packages/baselines/entries/${file}.json`).design;
    for (const row of balance.baselines[key])
      check(
        'baselines',
        `${key} on ${row.track_id}`,
        (await score(pool, design, byId[row.track_id])).scored_s,
        row.scored_s,
      );
  }
  const shipped = readJson('packages/baselines/entries/reference.json').design;
  for (const row of balance.ten_lap) {
    const design = row.design === 'schema reference' ? schemaReference : shipped;
    const { telemetry: t } = await pool.value('run_time_trial', {
      design,
      ruleset,
      track: byId[row.track_id],
      laps: 10,
      seed: 1,
      record_replay: false,
    });
    check(
      'ten laps',
      `${row.design} on ${row.track_id} lap times`,
      JSON.stringify(t.laps.map((l) => l.time_s)),
      JSON.stringify(row.lap_times_s),
    );
    check(
      'ten laps',
      `${row.design} on ${row.track_id} theoretical`,
      t.theoretical_lap_s,
      row.theoretical_lap_s,
    );
  }
  // Tire wear: the rows that change only the compound and the aero written in the row.
  const wearBase = { reference: shipped, 'public winner': balance.winners.public.design };
  let wearSkipped = 0;
  for (const row of balance.wear) {
    if (row.also_changed.length > 0) {
      wearSkipped += 1;
      continue;
    }
    const design = structuredClone(wearBase[row.design]);
    design.tires.compound = row.compound;
    design.aero.splitter_pct = row.splitter_pct;
    design.aero.rear_wing_pct = row.rear_wing_pct;
    const s = await score(pool, design, byId[row.track_id], row.laps);
    check(
      'tire wear',
      `${row.design} ${row.variant} ${row.compound} ${row.laps} laps on ${row.track_id}`,
      JSON.stringify([s.scored_s, ...s.lap_times_s]),
      JSON.stringify([row.total_s, ...row.lap_times_s]),
    );
  }
  const tables = [...new Set(checks.map((c) => c.table))];
  for (const t of tables) {
    const rows = checks.filter((c) => c.table === t);
    log(
      `${t}: ${rows.filter((c) => c.same).length} of ${rows.length} stored values reproduce${rows.some((c) => !c.same) ? `; first difference: ${JSON.stringify(rows.find((c) => !c.same))}` : ''}`,
    );
  }
  log(`tire wear rows with another change besides compound and aero, not re-run: ${wearSkipped}`);
  save('extras', { checks, wear_rows_not_rerun: wearSkipped });
}

const commands = {
  pool: poolCommand,
  sweep: sweepCommand,
  random: randomCommand,
  local: localCommand,
  extras: extrasCommand,
};
if (!commands[command]) {
  console.error('usage: measure.mjs pool|sweep|random|local|extras');
  process.exit(2);
}
try {
  await commands[command]();
} finally {
  await pool.close();
}
