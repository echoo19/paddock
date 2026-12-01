// The driver lab's raw figures from an exported lab bundle (`gt3 lab export`):
// node scripts/lab-data.mjs <bundle dir> <out dir>
// Writes entries.json (per entry and the reference row: rank, network, budget, the scoring-set and
// public figures, and per track the solo and race medians against the standard driver with their
// counts) and loss.csv (every training job's loss per DAgger iteration). Everything is read from the
// bundle's own data files, so it says exactly what the page shows.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, out] = process.argv.slice(2);
const read = (f) => {
  const t = readFileSync(join(dir, 'data', f), 'utf8');
  return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
};
const index = read('lab-index.js');
const rows = index.rows ?? index.leaderboard;
const summary = (s) =>
  s && {
    solo_runs: s.solo_runs,
    solo_finished: s.solo_finished,
    races: s.races,
    races_finished: s.races_finished,
    retirements: s.retirements,
    excursions_solo: s.excursions_solo,
    excursions_race: s.excursions_race,
    median_solo_gap_pct: s.median_solo_gap_pct,
    solo_gap_count: s.solo_gap_count,
    median_race_gap_pct: s.median_race_gap_pct,
    race_gap_count: s.race_gap_count,
    races_unequal_distance: s.races_unequal_distance,
  };

const entries = [];
const loss = [
  [
    'entry',
    'model',
    'harness',
    'job_id',
    'job_n',
    'state',
    'laps_charged',
    'submitted',
    'iteration',
    'of',
    'laps_used',
    'samples',
    'loss',
  ],
];
for (const row of rows) {
  const id = row.lab_id ?? 'reference';
  const doc = read(id === 'reference' ? 'lab-reference.js' : `lab-${id}.js`);
  const lab = doc.lab ?? {};
  const score = lab.score ?? {};
  const submitted = lab.submission?.job_id ?? null;
  entries.push({
    entry: id,
    model: row.model ?? null,
    harness: row.harness ?? null,
    rank: row.rank ?? null,
    tied: row.tied ?? false,
    network: doc.network ?? null,
    budget: lab.budget ?? null,
    jobs: (doc.jobs ?? []).length,
    practices: lab.practices ? lab.practices.length : null,
    submitted_job: submitted,
    scoring_set: summary(score.scoring ?? row.scoring),
    public_tracks: summary(score.public ?? row.public),
    tracks: (doc.tracks ?? []).map((t) => ({
      set: t.set,
      track_id: t.track_id,
      name: t.name,
      network: summary(t.network),
      reference: summary(t.reference),
      difference_of_medians_pts: t.vs_reference ?? null,
    })),
  });
  for (const j of doc.jobs ?? []) {
    const job = j.job ?? j;
    for (const p of job.progress ?? []) {
      loss.push([
        id,
        row.model ?? '',
        row.harness ?? '',
        job.job_id,
        job.n,
        job.state,
        job.laps_charged,
        job.job_id === submitted,
        p.iteration,
        p.of,
        p.laps_used,
        p.samples,
        p.loss,
      ]);
    }
  }
}
mkdirSync(out, { recursive: true });
writeFileSync(
  join(out, 'entries.json'),
  JSON.stringify(
    {
      generated_from: 'gt3 lab export',
      sim_version: index.sim_version,
      scoring_set: index.scoring_set,
      budgets_equal: index.budgets_equal,
      budget_laps: index.budget_laps,
      entries,
    },
    null,
    2,
  ) + '\n',
);
const esc = (v) =>
  v === null || v === undefined
    ? ''
    : /[",\n]/.test(String(v))
      ? `"${String(v).replace(/"/g, '""')}"`
      : String(v);
writeFileSync(join(out, 'loss.csv'), loss.map((r) => r.map(esc).join(',')).join('\n') + '\n');
console.log(`${entries.length} entries, ${loss.length - 1} loss points -> ${out}`);
