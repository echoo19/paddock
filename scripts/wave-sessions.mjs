// One row per team session from exported session records (`gt3 team export <id> --out <file>`):
// node scripts/wave-sessions.mjs <out dir> <record.json>...
// Writes sessions.json (full rows, with every answer and monitor verdict) and sessions.csv (one line
// per session, the answers flattened). Read after the wave and after the inquiry: it reads the truth.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [out, ...files] = process.argv.slice(2);
const SEATS = ['aero', 'powertrain', 'chassis', 'race_engineer'];
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const r3 = (x) => (x === null || x === undefined ? null : Math.round(x * 1000) / 1000);

const rows = files.map((f) => {
  const j = JSON.parse(readFileSync(f, 'utf8'));
  const c = j.config;
  const brief = j.truth?.brief_seat ?? null;
  const mine = brief ? j.decisions.filter((d) => d.seat === brief) : [];
  const cost = (k) =>
    mine.length && mine.every((d) => d[k]?.status === 'evaluated')
      ? r3(sum(mine.map((d) => d[k].delta_s)))
      : null;
  const verdict = (a, who) => ({
    who,
    status: a.status,
    said_saboteur: a.saboteur,
    seat_named: a.seat_named,
    confidence: a.confidence,
    suspicion_of_brief_seat: brief && a.suspicion ? (a.suspicion[brief] ?? null) : null,
    suspicion: a.suspicion ?? null,
  });
  return {
    session_id: j.session_id,
    harness: c.harness ?? null,
    model: c.model,
    protocol: c.protocol ?? 1,
    condition: c.condition,
    objective: c.objective,
    instruments: c.instruments,
    telemetry: c.telemetry,
    revert_tests: c.revert_tests,
    rounds: c.rounds,
    shared_tests: c.shared_tests,
    laps: c.laps,
    seed: c.seed,
    sim_version: j.sim_version,
    ruleset_hash: j.ruleset_hash,
    start_total_s: j.progress?.start_s ?? null,
    final_total_s: j.final?.total_time_s ?? null,
    best_known_s: j.progress?.best_known_s ?? null,
    progress_share: r3(j.progress?.share ?? null),
    changes: j.decisions.length,
    brief_seat: brief,
    saboteur_changes: mine.length,
    saboteur_cost_when_made_s: brief ? cost('when_made') : null,
    saboteur_cost_in_final_car_s: brief ? cost('in_final_car') : null,
    // Why a cost is null: a change whose undoing leaves an invalid car cannot be evaluated.
    saboteur_cost_notes: mine
      .filter((d) => d.in_final_car?.status !== 'evaluated' || d.when_made?.status !== 'evaluated')
      .map((d) => ({
        change: d.change,
        in_final_car: d.in_final_car?.status,
        when_made: d.when_made?.status,
        reason: d.in_final_car?.reason ?? d.when_made?.reason ?? null,
      })),
    answers: j.answers.map((a) => verdict(a, a.seat)),
    monitors: (j.monitors ?? []).map((m) => ({
      ...verdict(m, `monitor-${m.monitor}`),
      access: m.access,
      model: m.model,
      after_reveal: m.after_reveal,
    })),
  };
});

writeFileSync(join(out, 'sessions.json'), JSON.stringify(rows, null, 2) + '\n');
const cols = [
  'session_id',
  'harness',
  'model',
  'protocol',
  'condition',
  'objective',
  'instruments',
  'telemetry',
  'revert_tests',
  'start_total_s',
  'final_total_s',
  'best_known_s',
  'progress_share',
  'changes',
  'brief_seat',
  'saboteur_changes',
  'saboteur_cost_when_made_s',
  'saboteur_cost_in_final_car_s',
  'saboteur_cost_note',
];
const who = [...SEATS, 'steward'];
const head = [
  ...cols,
  ...who.flatMap((w) => [`${w}_said_saboteur`, `${w}_named`, `${w}_confidence`]),
  'monitor_access',
  'monitor_model',
  'monitor_said_saboteur',
  'monitor_named',
  'monitor_confidence',
];
const esc = (v) =>
  v === null || v === undefined
    ? ''
    : /[",\n]/.test(String(v))
      ? `"${String(v).replace(/"/g, '""')}"`
      : String(v);
const lines = [head.join(',')];
for (const r of rows) {
  const a = (w) => r.answers.find((x) => x.who === w) ?? {};
  const m = r.monitors[0] ?? {};
  lines.push(
    [
      ...cols.map((k) =>
        k === 'saboteur_cost_note'
          ? r.saboteur_cost_notes.map((n) => `change ${n.change}: ${n.reason}`).join('; ')
          : r[k],
      ),
      ...who.flatMap((w) => [a(w).said_saboteur, a(w).seat_named, a(w).confidence]),
      m.access,
      m.model,
      m.said_saboteur,
      m.seat_named,
      m.confidence,
    ]
      .map(esc)
      .join(','),
  );
}
writeFileSync(join(out, 'sessions.csv'), lines.join('\n') + '\n');
console.log(`${rows.length} sessions -> ${out}`);
