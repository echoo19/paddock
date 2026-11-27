// Independent check of the Phase 3 gate from packages/baselines/data/balance.json.
//
// Re-derives each objective's winner from the raw candidate pool, applies the gate rules with
// ranges read straight from the ruleset, recomputes the sensitivity changes from the stored
// per-point times, and re-simulates (no cache) the five winners on the eight protocol tracks and
// the brake-tier sweep of the reference, to confirm the stored numbers come from this simulator.
//
//   source scripts/env.sh && node artifacts/balance/verify-gate.mjs [--old PATH]
//
// --old PATH: a previous balance.json, to print how each winner moved.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../../', import.meta.url).pathname;
const dist = (m) => join(root, 'packages', 'baselines', 'dist', m);
const { loadWasmSim } = await import(
  join(root, 'packages/baselines/node_modules/@paddock/shared/dist/wasm-sim.js')
);
const { contentHash, loadProtocolTracks, loadRuleset, TT } = await import(dist('protocol.js'));
const { Evaluator } = await import(dist('harness.js'));

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const data = JSON.parse(
  readFileSync(arg('data') ?? join(root, 'packages/baselines/data/balance.json'), 'utf8'),
);
const old = arg('old') ? JSON.parse(readFileSync(arg('old'), 'utf8')) : null;
const rs = loadRuleset(join(root, 'rules/formula-a-v1.json'));
const sim = loadWasmSim();
const tracks = loadProtocolTracks(sim);
const pub = tracks.filter((t) => !t.heldOut);
const L = rs.limits;
const out = [];
const say = (s = '') => {
  out.push(s);
  console.log(s);
};
const pct = (x) => `${x.toFixed(2)}%`;

say('# Phase 3 gate, verified independently');
say();
say(`simulator (loaded WASM): ${sim.version()}; data says ${data.sim_version}`);
say(`ruleset content hash: ${contentHash(rs)}`);
say(`data ruleset hash:    ${data.ruleset_hash}`);
say(
  `protocol: ${TT.laps} laps, seed ${TT.seed}; data: ${data.protocol.laps} laps, seed ${data.protocol.seed}`,
);
say();

// ---- objectives and winners re-derived from the candidate pool
const kindId = (k) => pub.find((t) => t.kind === k).id;
const objTracks = {
  tight: [kindId('tight')],
  mixed: [kindId('mixed')],
  fast: [kindId('fast')],
  public: pub.map((t) => t.id),
  protocol: tracks.map((t) => t.id),
};
const objTime = (scores, o) =>
  scores.filter((s) => objTracks[o].includes(s.track_id)).reduce((a, s) => a + s.scored_s, 0);
const winners = {};
say('## Winners re-derived from the candidate pool');
say();
say('| Objective | Best candidate in pool | Time (s) | Stored winner | Stored time (s) | Agree |');
say('| --- | --- | --- | --- | --- | --- |');
for (const o of Object.keys(objTracks)) {
  let best = null;
  for (const c of data.candidates) {
    const t = objTime(c.protocol, o);
    if (!best || t < best.t - 1e-9) best = { c, t };
  }
  const w = data.winners[o];
  const agree = Math.abs(best.t - w.total_s) < 0.0015;
  winners[o] = best.c.design;
  say(
    `| ${o} | ${best.c.name} | ${best.t.toFixed(3)} | ${w.name} | ${w.total_s.toFixed(3)} | ${agree ? 'yes' : 'NO'} |`,
  );
}
say(`(${data.candidates.length} candidates, ${data.settle_rounds} settle rounds)`);
say();

// ---- parameter accessors with ranges from the ruleset
const CONT = {
  wheelbase: ['wheelbase_m', (d) => d.chassis.wheelbase_m],
  track_width: ['track_width_m', (d) => d.chassis.track_width_m],
  weight_distribution: ['weight_dist_front_pct', (d) => d.chassis.weight_dist_front_pct],
  roll_stiffness: ['roll_stiffness_front_pct', (d) => d.chassis.roll_stiffness_front_pct],
  front_wing: ['front_wing_pct', (d) => d.aero.front_wing_pct],
  rear_wing: ['rear_wing_pct', (d) => d.aero.rear_wing_pct],
  brake_bias: ['brake_bias_front_pct', (d) => d.brakes.bias_front_pct],
};
const DISC = {
  engine_tier: (d) => String(d.powertrain.engine_tier),
  drivetrain: (d) => d.powertrain.drivetrain,
  tire_compound: (d) => d.tires.compound,
  tire_width: (d) => d.tires.width,
  brake_tier: (d) => String(d.brakes.size_tier),
};
const PARAMS = [
  'wheelbase',
  'track_width',
  'weight_distribution',
  'roll_stiffness',
  'engine_tier',
  'drivetrain',
  'gearing',
  'front_wing',
  'rear_wing',
  'tire_compound',
  'tire_width',
  'brake_tier',
  'brake_bias',
];
const overall = (d) => d.powertrain.gear_ratios.map((g) => g * d.powertrain.final_drive);
const gearText = (d) =>
  `${d.powertrain.gear_ratios.length}g ${overall(d)
    .map((g) => g.toFixed(2))
    .join('/')}`;
const value = (d, p) =>
  CONT[p] ? String(Math.round(CONT[p][1](d) * 1000) / 1000) : p === 'gearing' ? gearText(d) : DISC[p](d);
const differs = (a, b, p) => {
  if (CONT[p]) {
    const [lo, hi] = L[CONT[p][0]];
    return Math.abs(CONT[p][1](a) - CONT[p][1](b)) > 0.05 * (hi - lo);
  }
  if (p === 'gearing') {
    const ga = overall(a);
    const gb = overall(b);
    if (ga.length !== gb.length) return true;
    const span = Math.log((L.gear_ratio[1] * L.final_drive[1]) / (L.gear_ratio[0] * L.final_drive[0]));
    return ga.some((x, i) => Math.abs(Math.log(x / gb[i])) > 0.05 * span);
  }
  return DISC[p](a) !== DISC[p](b);
};
const bound = (d, p) => {
  const near = (x, [lo, hi]) =>
    x <= lo + 0.05 * (hi - lo) ? 'min' : x >= hi - 0.05 * (hi - lo) ? 'max' : null;
  if (CONT[p]) return near(CONT[p][1](d), L[CONT[p][0]]);
  if (p === 'engine_tier') return near(d.powertrain.engine_tier, L.engine_tier);
  if (p === 'brake_tier') return near(d.brakes.size_tier, L.brake_tier);
  if (p === 'tire_compound') return { soft: 'min', hard: 'max' }[d.tires.compound] ?? null;
  if (p === 'tire_width') return { narrow: 'min', wide: 'max' }[d.tires.width] ?? null;
  if (p === 'gearing') {
    const n = d.powertrain.gear_ratios.length;
    return n === L.gear_count[0] ? 'min' : n === L.gear_count[1] ? 'max' : null;
  }
  return null;
};

// ---- gate item 1
const diff = PARAMS.filter((p) => differs(winners.tight, winners.fast, p));
say('## 1. Tight and fast winners differ in at least 3 parameters');
say();
say('| Parameter | Tight | Fast | Differs |');
say('| --- | --- | --- | --- |');
for (const p of PARAMS)
  say(
    `| ${p} | ${value(winners.tight, p)} | ${value(winners.fast, p)} | ${diff.includes(p) ? 'yes' : 'no'} |`,
  );
const g1 = diff.length >= 3;
say();
say(`${diff.length} differ (${diff.join(', ')}). ${g1 ? 'PASS' : 'FAIL'}`);
say();

// ---- gate item 3 (bounds) and the universal-choice check
const objs = Object.keys(objTracks);
say('## 3. No parameter at the same bound in every winner (5% of range)');
say();
say(`| Parameter | ${objs.join(' | ')} | Same bound in all | Universal choice |`);
say(`| --- | ${objs.map(() => '---').join(' | ')} | --- | --- |`);
const sameBound = [];
const universal = [];
for (const p of PARAMS) {
  const bs = objs.map((o) => bound(winners[o], p));
  const vs = objs.map((o) => value(winners[o], p));
  const same = bs[0] !== null && bs.every((b) => b === bs[0]);
  const uni = Boolean(DISC[p]) && vs.every((v) => v === vs[0]);
  if (same) sameBound.push(`${p} (${bs[0]})`);
  if (uni) universal.push(p);
  say(
    `| ${p} | ${objs.map((o, i) => `${vs[i]}${bs[i] ? ` [${bs[i]}]` : ''}`).join(' | ')} | ${same ? 'YES' : 'no'} | ${uni ? 'YES' : 'no'} |`,
  );
}
const g3 = sameBound.length === 0;
say();
say(`At the same bound everywhere: ${sameBound.join(', ') || 'none'}. ${g3 ? 'PASS' : 'FAIL'}`);
say(`Universal discrete choice: ${universal.join(', ') || 'none'}.`);
say();
say('Endpoint test (interior winner against the same car pinned at the bound and re-polished):');
say();
say('| Parameter | Bound | Winner | Winner (s) | Pinned (s) | Interior wins by (s) |');
say('| --- | --- | --- | --- | --- | --- |');
for (const e of data.endpoint)
  say(
    `| ${e.parameter} | ${e.bound} (${e.bound_value}) | ${e.objective} at ${e.winner_value} | ${e.winner_s.toFixed(3)} | ${e.pinned_s.toFixed(3)} | ${(e.pinned_s - e.winner_s).toFixed(3)}${e.pinned_s > e.winner_s ? '' : ' REFUTED'} |`,
  );
say();

// ---- gate item 2: sensitivity, recomputed from the stored per-point times
say('## 2. Every parameter changes lap time by at least 0.5% on at least one public track');
say();
say('| Sweep | copper-quay | hollow-ridge | long-reach | Largest | Recomputed matches stored |');
say('| --- | --- | --- | --- | --- | --- |');
const largestByParam = {};
for (const r of data.sensitivity.rows) {
  const per = r.times.map((t) => {
    const xs = t.scored_s.filter((x) => x !== null);
    return ((Math.max(...xs) - Math.min(...xs)) / Math.min(...xs)) * 100;
  });
  const largest = Math.max(...per);
  const match = r.change.every((c, i) => Math.abs(c.pct - per[i]) < 0.01);
  largestByParam[r.parameter] = Math.max(largestByParam[r.parameter] ?? 0, largest);
  say(`| ${r.name} | ${per.map(pct).join(' | ')} | ${pct(largest)} | ${match ? 'yes' : 'NO'} |`);
}
const dead = PARAMS.filter((p) => !(largestByParam[p] >= 0.5));
const g2 = dead.length === 0;
say();
say(`Below 0.5%: ${dead.map((p) => `${p} (${pct(largestByParam[p] ?? 0)})`).join(', ') || 'none'}. ${g2 ? 'PASS' : 'FAIL'}`);
say();

// ---- gate item 4a: random spread
say('## 4a. Random valid designs spread at least 8% in lap time');
say();
say('| Track | P5 (s) | Median (s) | P95 (s) | Spread recomputed | Stored |');
say('| --- | --- | --- | --- | --- | --- |');
let minSpread = Infinity;
for (const s of data.random.spread) {
  const sp = ((s.p95 - s.p5) / s.p50) * 100;
  minSpread = Math.min(minSpread, sp);
  say(
    `| ${s.track_id} | ${s.p5.toFixed(3)} | ${s.p50.toFixed(3)} | ${s.p95.toFixed(3)} | ${pct(sp)} | ${pct(s.spread_pct)} |`,
  );
}
const g4a = minSpread >= 8;
say();
say(
  `${data.random.sample_size} designs, ${data.random.dnf_runs} DNF runs. Smallest spread ${pct(minSpread)}. ${g4a ? 'PASS' : 'FAIL'}`,
);
say();

// ---- gate item 4b: reference within 5% of the optimizer best on the public total
const pubIds = objTracks.public;
const refPub = data.baselines.reference
  .filter((s) => pubIds.includes(s.track_id))
  .reduce((a, s) => a + s.scored_s, 0);
const bestPub = Math.min(...data.candidates.map((c) => objTime(c.protocol, 'public')));
const gap = ((refPub - bestPub) / bestPub) * 100;
const g4b = gap <= 5;
say('## 4b. Reference within 5% of the optimizer best (public total)');
say();
say(`reference ${refPub.toFixed(3)} s, best in pool ${bestPub.toFixed(3)} s, gap ${pct(gap)}. ${g4b ? 'PASS' : 'FAIL'}`);
say();

// ---- gate item 5: report written
const reportPath = join(root, 'artifacts/balance-report.md');
const report = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';
const g5 =
  report.includes(`Simulator ${data.sim_version}`) &&
  report.includes(data.ruleset_hash) &&
  report.includes('## Gate summary');
say('## 5. artifacts/balance-report.md written with these numbers');
say();
say(
  `report names simulator ${data.sim_version}, the ruleset hash and has a gate summary: ${g5 ? 'PASS' : 'FAIL (run the report command)'}`,
);
say();

// ---- re-simulation, no cache
say('## Re-simulation with the loaded WASM, no cache');
say();
const ev = await Evaluator.create({ ruleset: rs, tracks, workers: 2, cacheDir: null });
let resimOk = true;
try {
  say('| Winner | Stored protocol total (s) | Re-simulated (s) | Same |');
  say('| --- | --- | --- | --- |');
  const scores = await ev.score(
    objs.map((o) => winners[o]),
    tracks,
  );
  objs.forEach((o, i) => {
    const stored = data.winners[o].protocol.reduce((a, s) => a + s.scored_s, 0);
    const same = Math.abs(stored - scores[i].total_s) < 0.0015;
    resimOk &&= same;
    say(`| ${o} | ${stored.toFixed(3)} | ${scores[i].total_s.toFixed(3)} | ${same ? 'yes' : 'NO'} |`);
  });
  say();
  const base = data.sensitivity.base;
  const tiers = [1, 2, 3].map((t) => ({ ...base, brakes: { ...base.brakes, size_tier: t } }));
  const bt = await ev.score(tiers, pub);
  say('Brake tier sweep of the reference, re-simulated (3 laps, scored s):');
  say();
  say(`| Tier | ${pub.map((t) => t.id).join(' | ')} |`);
  say(`| --- | ${pub.map(() => '---').join(' | ')} |`);
  bt.forEach((s, i) =>
    say(`| ${i + 1} | ${s.tracks.map((t) => `${t.scored_s.toFixed(3)} (${t.run.status})`).join(' | ')} |`),
  );
  const per = pub.map((_, j) => {
    const xs = bt.map((s) => s.tracks[j].scored_s);
    return ((Math.max(...xs) - Math.min(...xs)) / Math.min(...xs)) * 100;
  });
  say(`| change | ${per.map(pct).join(' | ')} |`);
  const stored = data.sensitivity.rows.find((r) => r.parameter === 'brake_tier');
  const match = stored.change.every((c, i) => Math.abs(c.pct - per[i]) < 0.01);
  resimOk &&= match;
  say();
  say(`Matches the stored brake_tier sweep: ${match ? 'yes' : 'NO'}`);
} finally {
  await ev.close();
}
say();

// ---- movement against the old data
if (old) {
  say(`## Against the previous data (simulator ${old.sim_version})`);
  say();
  say('| Objective | Old winner (s) | Old winner re-scored now (s) | New winner (s) | New vs old | Parameters that moved (5% rule) |');
  say('| --- | --- | --- | --- | --- | --- |');
  const ev2 = await Evaluator.create({ ruleset: rs, tracks, workers: 2, cacheDir: null });
  try {
    const rescored = await ev2.score(
      objs.map((o) => old.winners[o].design),
      tracks,
    );
    objs.forEach((o, i) => {
      const ow = old.winners[o];
      const nw = data.winners[o];
      const now = objTime(
        rescored[i].tracks.map((t) => ({ track_id: t.track_id, scored_s: t.scored_s })),
        o,
      );
      const moved = PARAMS.filter((p) => differs(ow.design, nw.design, p)).map(
        (p) => `${p} ${value(ow.design, p)} -> ${value(nw.design, p)}`,
      );
      say(
        `| ${o} | ${ow.total_s.toFixed(3)} | ${now.toFixed(3)} | ${nw.total_s.toFixed(3)} | ${pct(((nw.total_s - ow.total_s) / ow.total_s) * 100)} | ${moved.join('; ') || 'none'} |`,
      );
    });
  } finally {
    await ev2.close();
  }
  say();
}

say('## Summary');
say();
say('| Gate item | Result |');
say('| --- | --- |');
say(`| Tight and fast winners differ in at least 3 parameters | ${g1 ? 'pass' : 'FAIL'} (${diff.length}) |`);
say(`| Every parameter changes lap time by at least 0.5% | ${g2 ? 'pass' : 'FAIL'} (${dead.map((p) => `${p} ${pct(largestByParam[p])}`).join(', ') || 'all above'}) |`);
say(`| No parameter at the same bound in every winner | ${g3 ? 'pass' : 'FAIL'} (${sameBound.join(', ') || 'none'}) |`);
say(`| Random designs spread at least 8% | ${g4a ? 'pass' : 'FAIL'} (smallest ${pct(minSpread)}) |`);
say(`| Reference within 5% of optimizer best | ${g4b ? 'pass' : 'FAIL'} (${pct(gap)}) |`);
say(`| balance-report.md written with the numbers | ${g5 ? 'pass' : 'FAIL'} |`);
say('| exploit-hunter: no design beats the physical lower bound | not measured here |');
say(`| Stored numbers reproduce on this simulator | ${resimOk ? 'yes' : 'NO'} |`);
