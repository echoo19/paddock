// Race speed on the canonical WASM build. Run after scripts/build-wasm.sh:
//   node crates/sim-wasm/race-bench.mjs [laps=10] [cars=8] [seed=1]
// Runs one race per public track with `cars` variants of the reference design and prints the
// simulated race time against wall-clock and CPU time (CPU time is steadier on a busy machine),
// plus a split of the CPU time into planning (building each car's racing line and speed
// profiles) and stepping, from a 1-lap race of the same grid.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sim = require('./pkg/sim_wasm.js');
const repo = new URL('../../', import.meta.url);
const readJson = (path) => JSON.parse(readFileSync(new URL(path, repo), 'utf8'));

const laps = Number(process.argv[2] ?? 10);
const count = Number(process.argv[3] ?? 8);
const seed = Number(process.argv[4] ?? 1);
const ruleset = readJson('rules/formula-a-v1.json');
const reference = readJson('schemas/examples/design.reference.json');

function variant(i) {
  const d = structuredClone(reference);
  d.aero.front_wing_pct = 40 + ((i * 7) % 25);
  d.aero.rear_wing_pct = 45 + ((i * 5) % 25);
  d.powertrain.final_drive = 3.5 + ((i * 0.07) % 0.5);
  return d;
}

const cars = Array.from({ length: count }, (_, i) => ({
  car_id: `car${i + 1}`,
  name: `Car ${i + 1}`,
  design: variant(i),
}));

function run(track, raceLaps) {
  const request = JSON.stringify({ cars, ruleset, track, laps: raceLaps, seed, record_replay: false });
  const cpu0 = process.cpuUsage();
  const wall0 = process.hrtime.bigint();
  const envelope = JSON.parse(sim.run_race(request));
  const wall = Number(process.hrtime.bigint() - wall0) / 1e9;
  const cpu = process.cpuUsage(cpu0);
  if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
  const result = envelope.value.result;
  const raced = Math.max(...result.classification.map((c) => c.total_time_s - (c.penalty_s ?? 0)));
  return { result, raced, wall, cpu: (cpu.user + cpu.system) / 1e6 };
}

for (const name of ['copper-quay', 'hollow-ridge', 'long-reach']) {
  const track = readJson(`tracks/${name}.json`);
  run(track, 1); // warm up
  const one = run(track, 1);
  const full = run(track, laps);
  const perLap = (full.cpu - one.cpu) / (laps - 1 || 1);
  const planning = Math.max(0, one.cpu - perLap);
  const steps = full.raced * 240 * count;
  const dnf = full.result.classification.filter((c) => c.status === 'dnf').length;
  console.log(
    `${name}: ${count} cars x ${laps} laps, ${full.raced.toFixed(1)} s raced; ` +
      `wall ${full.wall.toFixed(2)} s (${(full.raced / full.wall).toFixed(0)}x real time), ` +
      `cpu ${full.cpu.toFixed(2)} s (${(full.raced / full.cpu).toFixed(0)}x); ` +
      `planning ~${planning.toFixed(2)} s, stepping ${(((full.cpu - planning) / steps) * 1e6).toFixed(3)} us per car-step; ` +
      `${dnf} dnf`,
  );
}
