// The known exception to gate 3 item 6, measured: on the Phase 2 tight oval (8 m wide, 7 m
// centerline end radius, 146 m straights; the construction of
// tests/gates/phase2/gate-2-start-line.test.ts, tighter than any public or generated track) the
// simulator's theoretical lap is not a lower bound. Counts how many valid designs lap quicker
// than their own theoretical lap there and by how much, and writes
// artifacts/gates/phase3/tight-oval.json.
//
//   node tests/gates/phase3/tight-oval.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { WasmPool, repoUrl } from '../support/wasm-pool.mjs';
import { randomDesigns, simVersion } from '../support/designs.mjs';
import { ruleset, schemaReference, score, loadBalance } from './support.mjs';
function oval(width, radius, straight) {
  const pts = [];
  const half = straight / 2;
  for (const x of [0, half / 2, half - 6]) pts.push([x, radius]);
  const arc = (cx, from) => {
    for (let k = 0; k <= 12; k++) {
      const a = from - (Math.PI * k) / 12;
      pts.push([cx + radius * Math.cos(a), radius * Math.sin(a)]);
    }
  };
  arc(half, Math.PI / 2);
  for (const x of [half - 6, 0, -half + 6]) pts.push([x, -radius]);
  arc(-half, -Math.PI / 2);
  for (const x of [-half + 6, -half / 2]) pts.push([x, radius]);
  return {
    id: 'qa-tight-oval',
    name: 'QA Tight Oval',
    kind: 'mixed',
    width_m: width,
    control_points: pts,
  };
}
const pool = new WasmPool(2);
const track = oval(8, 7, 146);
const b = loadBalance();
const designs = [
  ['schema reference', schemaReference],
  ...['tight', 'mixed', 'fast', 'public'].map((o) => [`${o} winner`, b.winners[o].design]),
  ...randomDesigns(3305, 200, ruleset, { gearing: 'sensible' }).designs.map((d, i) => [
    `random ${i}`,
    d,
  ]),
];
const rows = [];
for (const [name, d] of designs) {
  try {
    const s = await score(pool, d, track);
    const clean = s.lap_times_s.filter((_, i) => s.lap_penalties_s[i] === 0);
    rows.push({
      name,
      status: s.status,
      penalty_s: s.penalty_s,
      theoretical_lap_s: s.theoretical_lap_s,
      laps: s.lap_times_s,
      fastest_clean: clean.length ? Math.min(...clean) : null,
    });
  } catch (e) {
    rows.push({ name, error: e.message });
  }
}
const ok = rows.filter((r) => r.fastest_clean !== null && !r.error);
const under = ok.filter((r) => r.fastest_clean < r.theoretical_lap_s);
const margins = ok.map((r) => 100 * (r.fastest_clean / r.theoretical_lap_s - 1));
const summary = {
  sim_version: simVersion(),
  track: 'QA tight oval: 8 m wide, 7 m end radius, 146 m straights',
  designs: rows.length,
  errors: rows.filter((r) => r.error).length,
  dnf: rows.filter((r) => r.status === 'dnf').length,
  penalised: rows.filter((r) => r.penalty_s > 0).length,
  with_clean_lap: ok.length,
  clean_lap_under_theoretical: under.length,
  smallest_margin_pct: Math.min(...margins),
  largest_margin_pct: Math.max(...margins),
  examples: under
    .sort(
      (a, b2) => a.fastest_clean / a.theoretical_lap_s - b2.fastest_clean / b2.theoretical_lap_s,
    )
    .slice(0, 5),
};
console.log(JSON.stringify(summary, null, 1));
mkdirSync(new URL('artifacts/gates/phase3/', repoUrl), { recursive: true });
writeFileSync(
  new URL('artifacts/gates/phase3/tight-oval.json', repoUrl),
  JSON.stringify({ ...summary, rows }) + '\n',
);
await pool.close();
