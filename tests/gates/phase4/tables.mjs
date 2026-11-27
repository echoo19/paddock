// Prints the gate 4 tables from the JSON files measure.mjs wrote under artifacts/gates/phase4/.
//
//   node tests/gates/phase4/tables.mjs
import { existsSync, readdirSync } from 'node:fs';
import { readJson, repoUrl } from '../support/wasm-pool.mjs';
import { FIELD_SIZE, RACE_LAPS } from './scenarios.mjs';

const dir = new URL('artifacts/gates/phase4/', repoUrl);
/** Every file measure.mjs wrote whose name starts with `prefix`, in name order. */
const files = (prefix) =>
  (existsSync(dir) ? readdirSync(dir) : [])
    .filter((name) => name.startsWith(prefix) && name.endsWith('.json'))
    .sort()
    .map((name) => readJson(`artifacts/gates/phase4/${name}`));
const f = (x, d = 2) => x.toFixed(d);
const kph = (a, b) => `${a.top_speed_kph} / ${b.top_speed_kph}`;
/** The solo gap measured on the two cars' theoretical laps instead of their pace. */
const planGap = (c) =>
  c.plan_gap_pct ??
  (100 * (c.field_solo.theoretical_lap_s - c.fast_solo.theoretical_lap_s)) /
    c.field_solo.theoretical_lap_s;

/** Per race: finished clean in the gate's sense, and the slowest car's average lap over its best. */
function finishStats(rows) {
  let dnfCars = 0;
  let dnfRaces = 0;
  let short = 0;
  let zeroLap = 0;
  let worstRatio = 0;
  for (const r of rows) {
    dnfCars += r.dnf;
    if (r.dnf > 0) dnfRaces += 1;
    if (r.winner_laps !== RACE_LAPS) short += 1;
    for (const [, , laps, time, best] of r.cars) {
      if (laps === 0) zeroLap += 1;
      else if (best !== null) worstRatio = Math.max(worstRatio, time / laps / best);
    }
  }
  const n = rows.length;
  return {
    races: n,
    dnfRaces,
    dnfCars,
    short,
    zeroLap,
    worstRatio,
    contacts: rows.reduce((a, r) => a + r.contacts, 0) / n,
    trackLimits: rows.reduce((a, r) => a + r.track_limits, 0) / n,
    spins: rows.reduce((a, r) => a + r.spins, 0) / n,
    lapped: rows.filter((r) => r.cars.some((c) => c[2] < r.winner_laps)).length,
  };
}

for (const finish of files('finish')) {
  console.log(
    `## Item 1: every race finishes (sim ${finish.sim_version}, ${finish.cars} cars, ${finish.laps} laps, seeds ${finish.seeds.join(' to ')})\n`,
  );
  console.log(
    '| Grid | Track | Races | Races with a dnf | Dnf cars | Leader short of 10 laps | Cars with no lap | Largest average lap / best lap | Contacts per race | Track-limits per race | Races with a lapped car |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const g of finish.grids) {
    const s = finishStats(g.races);
    console.log(
      `| ${g.grid} | ${g.track} | ${s.races} | ${s.dnfRaces} | ${s.dnfCars} | ${s.short} | ${s.zeroLap} | ${f(s.worstRatio, 3)} | ${f(s.contacts)} | ${f(s.trackLimits)} | ${s.lapped} |`,
    );
  }
  console.log();
}

const tallyRow = (t) =>
  `${t.gained}/${t.races} | ${f(t.gained_pct, 1)}% | ${t.positions.join(' ')} | ${f(t.mean_position)} | ${t.dnf_cars} | ${f(t.contacts_per_race)} | ${f(t.track_limits_per_race)}`;

for (const faster of files('faster-car')) {
  console.log(
    `## Item 2: a 2% faster car starting last (sim ${faster.sim_version}, seeds ${faster.seeds.join(' to ')}, load ${faster.load_start.map((x) => f(x, 1)).join(' ')})\n`,
  );
  console.log(
    '| Case | Track | Solo gap | Gap of theoretical laps | Solo pace fast / field (s) | Top speed fast / field (km/h) | Gained a place | Rate | Finishing places P1..P8 | Mean place | Dnf cars | Contacts per race | Track-limits per race |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const c of faster.cases) {
    console.log(
      `| ${c.case} | ${c.track} | ${f(c.gap_pct, 3)}% | ${f(planGap(c), 2)}% | ${c.fast_solo.pace_s} / ${c.field_solo.pace_s} | ${kph(c.fast_solo, c.field_solo)} | ${tallyRow(c.tally)} |`,
    );
  }
  console.log();
  const all = faster.cases.flatMap((c) => c.races);
  const s = finishStats(all);
  console.log(
    `All ${s.races} of these races: ${s.dnfRaces} with a dnf, ${s.short} where the leader did not complete ${RACE_LAPS} laps, largest average-lap to best-lap ratio ${f(s.worstRatio, 3)}.\n`,
  );
}

for (const controls of files('controls')) {
  console.log(`## Controls (sim ${controls.sim_version}, seeds ${controls.seeds.join(' to ')})\n`);
  console.log(
    '| Control | Track | Solo gap of the watched car | Finished ahead of its grid slot | Rate | Finishing places P1..P8 | Mean place | Dnf cars | Contacts per race | Track-limits per race |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const c of controls.controls) {
    const gap =
      c.gap_pct === undefined
        ? c.field_gaps_pct
          ? `${f(Math.min(...c.field_gaps_pct), 1)} to ${f(Math.max(...c.field_gaps_pct), 1)}%`
          : '0'
        : `${f(c.gap_pct, 3)}%`;
    console.log(`| ${c.control}: ${c.about} | ${c.track} | ${gap} | ${tallyRow(c.tally)} |`);
  }
  console.log();
  const s = finishStats(controls.controls.flatMap((c) => c.races));
  console.log(
    `All ${s.races} of these races: ${s.dnfRaces} with a dnf, ${s.short} where the leader did not complete ${RACE_LAPS} laps, largest average-lap to best-lap ratio ${f(s.worstRatio, 3)}.\n`,
  );
}
for (const plan of files('plan-gap')) {
  console.log(
    `## Pairs 2% apart on solo pace, by the gap of their theoretical laps (sim ${plan.sim_version}, seeds ${plan.seeds.join(' to ')})\n`,
  );
  console.log(
    '| Track | Gap of theoretical laps | Solo gap | Top speed fast / field (km/h) | Gained a place | Rate | Finishing places P1..P8 | Mean place | Dnf cars | Contacts per race | Track-limits per race |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const c of plan.rows.filter((r) => r.tally)) {
    console.log(
      `| ${c.track} | ${f(c.plan_gap_pct, 2)}% | ${f(c.gap_pct, 3)}% | ${kph(c.fast_solo, c.field_solo)} | ${tallyRow(c.tally)} |`,
    );
  }
  console.log();
  for (const c of plan.rows.filter((r) => r.all_plan_gaps_pct)) {
    const g = c.all_plan_gaps_pct;
    console.log(
      `${c.track}: of ${g.length} pairs 2% apart in the sample, the theoretical laps are under 1% apart in ${g.filter((x) => x < 1).length}, ` +
        `1 to 1.5% in ${g.filter((x) => x >= 1 && x < 1.5).length}, 1.5% or more in ${g.filter((x) => x >= 1.5).length}.`,
    );
  }
  console.log();
}
if (FIELD_SIZE !== 8) throw new Error('tables assume eight cars');
