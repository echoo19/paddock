// 8-car race speed on the WASM build, in its own process so nothing shares its thread.
// Speed is simulated seconds over wall seconds; only the export call and its JSON.parse are timed.
// Usage: node tests/gates/phase4/speed-bench.mjs [--reps 5] [--laps 10] [--seed 1] [--json]
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadavg, cpus } from 'node:os';

const require = createRequire(import.meta.url);
const repo = new URL('../../../', import.meta.url);
const sim = require(fileURLToPath(new URL('crates/sim-wasm/pkg/sim_wasm.js', repo)));
const readJson = (p) => JSON.parse(readFileSync(new URL(p, repo), 'utf8'));

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : fallback;
};
const reps = opt('reps', 5);
const laps = opt('laps', 10);
const seed = opt('seed', 1);
const asJson = args.includes('--json');

const ruleset = readJson('rules/gt3-v1.json');
const reference = readJson('schemas/examples/design.reference.json');
const baselineNames = ['reference', 'random', 'optimizer-20', 'optimizer-unlimited'];
const baselines = baselineNames.map((n) => readJson(`packages/baselines/entries/${n}.json`).design);
const tracks = readdirSync(new URL('tracks/', repo))
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => readJson(`tracks/${f}`));

const grids = {
  baselines: Array.from({ length: 8 }, (_, i) => ({
    car_id: `car${i + 1}`,
    name: `${baselineNames[i % 4]} ${1 + Math.floor(i / 4)}`,
    design: baselines[i % 4],
  })),
  reference: Array.from({ length: 8 }, (_, i) => ({
    car_id: `car${i + 1}`,
    name: `Reference ${i + 1}`,
    design: reference,
  })),
};

function race(track, cars, recordReplay) {
  const request = JSON.stringify({ cars, ruleset, track, laps, seed, record_replay: recordReplay });
  const cpu0 = process.cpuUsage();
  const t0 = process.hrtime.bigint();
  const envelope = JSON.parse(sim.run_race(request));
  const wall = Number(process.hrtime.bigint() - t0) / 1e9;
  const cpu = process.cpuUsage(cpu0);
  if (!envelope.ok) throw new Error(`${track.id}: ${JSON.stringify(envelope.error)}`);
  const result = envelope.value.result;
  // Penalty seconds are added, not simulated.
  const simulated = Math.max(
    ...result.classification.map((c) => c.total_time_s - (c.penalty_s ?? 0)),
  );
  return {
    simulated,
    wall,
    cpu: (cpu.user + cpu.system) / 1e6,
    dnf: result.classification.filter((c) => c.status !== 'finished').length,
    hash: result.result_hash,
  };
}

const rows = [];
const loadBefore = loadavg();
for (const [gridName, cars] of Object.entries(grids)) {
  for (const track of tracks) {
    race(track, cars, false); // warm up: JIT tiers of the WASM module
    for (const recordReplay of [false, true]) {
      const runs = Array.from({ length: reps }, () => race(track, cars, recordReplay));
      const walls = runs.map((r) => r.wall);
      const s = runs[0].simulated;
      rows.push({
        grid: gridName,
        track: track.id,
        replay: recordReplay,
        simulated_s: s,
        best_wall_s: Math.min(...walls),
        worst_wall_s: Math.max(...walls),
        best_x: s / Math.min(...walls),
        worst_x: s / Math.max(...walls),
        best_cpu_x: s / Math.min(...runs.map((r) => r.cpu)),
        dnf: runs[0].dnf,
        same_hash: runs.every((r) => r.hash === runs[0].hash),
      });
    }
  }
}
const report = {
  sim_version: sim.sim_version(),
  node: process.version,
  cpu: cpus()[0]?.model,
  cores: cpus().length,
  load_before: loadBefore,
  load_after: loadavg(),
  laps,
  seed,
  reps,
  rows,
};
if (asJson) {
  console.log(JSON.stringify(report));
} else {
  console.log(
    `sim ${report.sim_version}, node ${report.node}, ${report.cpu} (${report.cores} cores), ` +
      `load ${loadBefore.map((x) => x.toFixed(1)).join(' ')} -> ${report.load_after.map((x) => x.toFixed(1)).join(' ')}, ` +
      `${laps} laps, seed ${seed}, ${reps} reps`,
  );
  for (const r of rows) {
    console.log(
      `${r.grid.padEnd(9)} ${r.track.padEnd(12)} replay ${r.replay ? 'on ' : 'off'}  ` +
        `${r.simulated_s.toFixed(1)} s simulated  wall ${r.best_wall_s.toFixed(2)}-${r.worst_wall_s.toFixed(2)} s  ` +
        `${r.worst_x.toFixed(0)}x to ${r.best_x.toFixed(0)}x real time (cpu best ${r.best_cpu_x.toFixed(0)}x)  ` +
        `dnf ${r.dnf}  same hash ${r.same_hash}`,
    );
  }
}
