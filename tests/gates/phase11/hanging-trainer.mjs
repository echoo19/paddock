// Stand-in for gt3-train that never finishes: writes one progress line, then waits to be stopped.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const out = args[args.indexOf('--out') + 1];
mkdirSync(out, { recursive: true });
const line = JSON.stringify({
  kind: 'iteration',
  iteration: 1,
  of: 2,
  laps_used: 4,
  samples: 1000,
  loss: 0.5,
  rollouts: { runs: 0, finished: 0, excursions: 0, time_vs_teacher_pct: null },
});
writeFileSync(join(out, 'progress.jsonl'), line + '\n');
process.stdout.write(line + '\n');
// Never outlive the server that started it, nor a quarter of an hour.
const parent = process.ppid;
const started = Date.now();
setInterval(() => {
  let alive = true;
  try {
    process.kill(parent, 0);
  } catch {
    alive = false;
  }
  if (!alive || Date.now() - started > 15 * 60_000) process.exit(3);
}, 1000);
