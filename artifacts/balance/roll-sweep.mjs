// Front roll stiffness sweep on Hollow Ridge for the public winner: the benchmark time trial
// (3 laps, seed 20261123), no cache, everything but roll stiffness fixed.
//
//   source scripts/env.sh && node artifacts/balance/roll-sweep.mjs [--data PATH] [--label NAME]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../../', import.meta.url).pathname;
const dist = (m) => join(root, 'packages', 'baselines', 'dist', m);
const { loadWasmSim } = await import(
  join(root, 'packages/baselines/node_modules/@paddock/shared/dist/wasm-sim.js')
);
const { loadProtocolTracks, loadRuleset, TT } = await import(dist('protocol.js'));
const { Evaluator } = await import(dist('harness.js'));
const { isLegal } = await import(dist('space.js'));

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const data = JSON.parse(
  readFileSync(arg('data') ?? join(root, 'packages/baselines/data/balance.json'), 'utf8'),
);
const label = arg('label') ?? `public winner (balance data, simulator ${data.sim_version})`;
const rs = loadRuleset(join(root, 'rules/paddock-gt-v1.json'));
const sim = loadWasmSim();
const tracks = loadProtocolTracks(sim);
const hr = tracks.filter((t) => t.id === 'hollow-ridge');
const base = data.winners.public.design;
const own = base.chassis.roll_stiffness_front_pct;
const values = [...new Set([30, 34, 38, 46, 70, own])].sort((a, b) => a - b);
const designs = values.map((v) => ({ ...base, chassis: { ...base.chassis, roll_stiffness_front_pct: v } }));

const ev = await Evaluator.create({ ruleset: rs, tracks, workers: 2, cacheDir: null });
try {
  const scores = await ev.score(designs, hr);
  const best = Math.min(...scores.map((s) => s.total_s));
  console.log(`## Front roll stiffness on Hollow Ridge: ${label}`);
  console.log();
  console.log(
    `Simulator ${sim.version()}, ${TT.laps} laps, seed ${TT.seed}. The car's own setting is ${own}%.`,
  );
  console.log();
  console.log('| Front roll stiffness | Legal | Status | Scored 3 laps (s) | Laps (s) | vs best in sweep |');
  console.log('| --- | --- | --- | --- | --- | --- |');
  scores.forEach((s, i) => {
    const r = s.tracks[0].run;
    console.log(
      `| ${values[i]}%${values[i] === own ? ' (own)' : ''} | ${isLegal(designs[i], rs) ? 'yes' : 'no'} | ${r.status} | ${s.total_s.toFixed(3)} | ${r.lap_times_s.map((x) => x.toFixed(3)).join(' / ')} | +${(((s.total_s - best) / best) * 100).toFixed(2)}% |`,
    );
  });
} finally {
  await ev.close();
}
