// The numbers that must not move under the rename to Project: GT3, from the WASM build: the
// reference car's 3-lap time trial on each public track and one four-car race's classification,
// with digests of the whole telemetry, replay and result. The digests are taken with every
// name in the old or the new spelling mapped to one spelling and with the hash fields (which are
// computed over text that holds a name) left out, so equal digests mean equal content apart from
// names. The raw hashes are printed separately; they are expected to change.
//
// Run from a checkout's root after scripts/build-wasm.sh there:
//   node scripts/maintenance/gt3-proof.mjs > .tmp/gt3/proof-<before|after>.json
// Deleted with rename-to-gt3.py after its last use.
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The simulator and the files are read from the current directory, so the same script measures
// another checkout (the pre-rename base) when run from there.
const require = createRequire(join(process.cwd(), 'proof.cjs'));
const sim = require('./crates/sim-wasm/pkg/sim_wasm.js');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const rulesPath = existsSync('rules/gt3-v1.json')
  ? 'rules/gt3-v1.json'
  : 'rules/paddock-gt-v1.json';
const ruleset = read(rulesPath);

const HASH_KEYS = new Set(['replay_hash', 'result_hash', 'hash', 'telemetry_hash']);
const normName = (s) =>
  s
    .replace(/paddock-gt-v(\d)/g, 'gt3-v$1')
    .replace(/paddock/g, 'gt3')
    .replace(/Paddock/g, 'GT3');
function canon(x) {
  if (Array.isArray(x)) return x.map(canon);
  if (x && typeof x === 'object') {
    const o = {};
    for (const k of Object.keys(x)) o[k] = HASH_KEYS.has(k) ? null : canon(x[k]);
    return o;
  }
  return typeof x === 'string' ? normName(x) : x;
}
const digest = (x) =>
  createHash('sha256')
    .update(JSON.stringify(canon(x)))
    .digest('hex');
const ok = (s) => {
  const e = JSON.parse(s);
  if (!e.ok) throw new Error(s.slice(0, 400));
  return e.value;
};

const reference = read('schemas/examples/design.reference.json');
const out = { sim_version: sim.sim_version(), ruleset: ruleset.id, trials: {}, race: null };
const hashes = { trials: {} };
for (const t of ['copper-quay', 'hollow-ridge', 'long-reach']) {
  const track = read(`tracks/${t}.json`);
  const v = ok(
    sim.run_time_trial(JSON.stringify({ design: reference, ruleset, track, laps: 3, seed: 1 })),
  );
  const tel = v.telemetry;
  out.trials[t] = {
    status: tel.status,
    laps: tel.laps.map((l) => l.time_s),
    total_time_s: tel.total_time_s,
    best_lap_s: tel.best_lap_s,
    telemetry_digest: digest(tel),
    replay_digest: digest(v.replay),
  };
  hashes.trials[t] = { telemetry_replay_hash: tel.replay_hash, replay_hash: v.replay.hash };
}
const cars = ['reference', 'random', 'optimizer-20', 'optimizer-unlimited'].map((id) => ({
  car_id: id,
  name: id,
  design: read(`packages/baselines/entries/${id}.json`).design,
}));
const track = read('tracks/hollow-ridge.json');
const race = ok(sim.run_race(JSON.stringify({ cars, ruleset, track, laps: 3, seed: 20261125 })));
out.race = {
  track: 'hollow-ridge',
  laps: 3,
  seed: 20261125,
  classification: race.result.classification,
  fastest_lap: race.result.fastest_lap,
  result_digest: digest(race.result),
  replay_digest: digest(race.replay),
};
hashes.race = {
  result_hash: race.result.result_hash ?? null,
  replay_hash: race.replay?.hash ?? null,
};
// The kit car on the team default setup (public tracks, 3 laps, the test seed of a session with
// --seed 1, as artifacts/balance/kit-car.md), and the best known time the team sessions use. Both
// need packages/baselines built in this checkout. The best known time is looked up by the
// ruleset's content hash, so it is null until the recorded hash is rewritten for the new ruleset.
const dist = join(process.cwd(), 'packages', 'baselines', 'dist');
if (existsSync(join(dist, 'kit.js'))) {
  const kit = await import(pathToFileURL(join(dist, 'kit.js')).href);
  const proto = await import(pathToFileURL(join(dist, 'protocol.js')).href);
  const bk = await import(pathToFileURL(join(dist, 'best-known.js')).href);
  const tracks = ['copper-quay', 'hollow-ridge', 'long-reach'];
  const design = kit.kitCarDesign();
  const per = {};
  let total = 0;
  for (const t of tracks) {
    const v = ok(
      sim.run_time_trial(
        JSON.stringify({
          design,
          ruleset,
          track: read(`tracks/${t}.json`),
          laps: 3,
          seed: 821349789,
        }),
      ),
    );
    per[t] = {
      status: v.telemetry.status,
      total_time_s: v.telemetry.total_time_s,
      telemetry_digest: digest(v.telemetry),
    };
    total += v.telemetry.total_time_s;
  }
  out.kit_car = { per_track: per, total_s: Math.round(total * 1000) / 1000 };
  out.best_known_s = bk.bestKnownTime({
    trackIds: tracks,
    laps: 3,
    rulesetHash: proto.contentHash(ruleset),
    simVersion: sim.sim_version(),
  });
}
console.log(JSON.stringify(out, null, 1));
console.error(JSON.stringify(hashes));
