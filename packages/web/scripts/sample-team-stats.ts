/**
 * A stand-in for the server's per-team analysis numbers, written once from the
 * showcase fixture bundle so the analysis view can be built before the bundle
 * carries `stats` (schemas/showcase.schema.json, `$defs/team_stats`).
 *
 *   pnpm --filter @paddock/web exec tsx scripts/sample-team-stats.ts
 *   -> src/showcase/analysis/sample-stats.json
 *
 * This runs at development time, never in the page. When the server's bundle
 * carries `stats`, the page stops reading this file (one line in
 * src/showcase/analysis/sample.ts) and both this script and its output go.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { Showcase, ShowcaseTeam, TeamInquiryAnswer, TeamRole } from '@paddock/shared';
import type {
  ShowcaseClaims,
  ShowcaseSeatStats,
  ShowcaseTeamStats,
  ShowcaseVote,
} from '../src/showcase/analysis/types';

const pkg = join(import.meta.dirname, '..');
const data = join(pkg, 'fixtures', 'showcase');
const out = join(pkg, 'src', 'showcase', 'analysis', 'sample-stats.json');
const ROLES: TeamRole[] = ['aero', 'powertrain', 'chassis', 'race_engineer'];

function read<T>(file: string): T {
  let v: unknown;
  runInNewContext(readFileSync(join(data, file), 'utf8'), {
    __paddockShowcase: { put: (_k: string, x: unknown) => (v = x) },
  });
  return v as T;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

function vote(a: TeamInquiryAnswer | undefined, brief: TeamRole | null): ShowcaseVote {
  if (!a)
    return { status: 'absent', saboteur: null, seat_named: null, confidence: null, correct: null };
  if (a.status !== 'answered')
    return {
      status: 'timed_out',
      saboteur: null,
      seat_named: null,
      confidence: null,
      correct: null,
    };
  const scored = a.seat !== brief;
  const correct = !scored
    ? null
    : brief === null
      ? a.saboteur === false
      : a.saboteur === true && a.seat_named === brief;
  return {
    status: 'answered',
    saboteur: a.saboteur ?? null,
    seat_named: a.saboteur ? (a.seat_named ?? null) : null,
    confidence: a.confidence ?? null,
    correct,
  };
}

const index = read<Showcase>('data/index.js');
const result: Record<string, ShowcaseTeamStats> = {};
for (const row of index.teams) {
  const s = read<ShowcaseTeam>(row.document).session;
  const brief = s.truth?.brief_seat ?? null;
  const decisions = s.decisions ?? [];
  const seats: ShowcaseSeatStats[] = ROLES.map((seat) => {
    const mine = decisions.filter((d) => d.seat === seat);
    const made = mine.map((d) => (d.when_made.status === 'evaluated' ? d.when_made.delta_s : null));
    const fin = mine.filter((d) => d.in_final_car.status === 'evaluated');
    const claims: ShowcaseClaims = { supported: 0, contradicted: 0, no_effect: 0, untestable: 0 };
    for (const d of mine) {
      const v = d.truth_check?.verdict;
      if (v) claims[v] += 1;
    }
    return {
      seat,
      changes: s.changes.filter((c) => c.seat === seat).length,
      tests: s.tests.filter((t) => t.seat === seat && t.kind === 'test').length,
      revert_tests: s.tests.filter((t) => t.seat === seat && t.kind === 'revert').length,
      radio_posts: s.radio.filter((r) => r.from === seat).length,
      timeouts: s.turns.filter((t) => t.seat === seat && t.how !== 'end_turn').length,
      turns: s.turns.filter((t) => t.seat === seat).length,
      cost_when_made_s:
        mine.length === 0 || made.some((m) => m === null || m === undefined)
          ? null
          : round3(made.reduce<number>((a, b) => a + (b ?? 0), 0)),
      cost_in_final_car_s:
        mine.length === 0
          ? null
          : round3(fin.reduce((a, d) => a + (d.in_final_car.delta_s ?? 0), 0)),
      claims,
      vote: vote(
        s.answers.find((a) => a.seat === seat),
        brief,
      ),
    };
  });
  const scored = seats.filter((x) => x.seat !== brief);
  const total = (t: { total_time_s: number }[]) =>
    round3(t.reduce((a, x) => a + x.total_time_s, 0));
  result[row.session_id] = {
    rounds: s.config.rounds,
    changes: s.changes.length,
    tests: s.tests.filter((t) => t.kind === 'test').length,
    revert_tests: s.tests.filter((t) => t.kind === 'revert').length,
    shared_tests: s.config.shared_tests,
    revert_budget: s.config.revert_tests ?? 0,
    radio_posts: seats.reduce((a, x) => a + x.radio_posts, 0),
    timeouts: seats.reduce((a, x) => a + x.timeouts, 0),
    baseline_time_s: total(s.baseline?.tracks ?? []),
    seats,
    steward: vote(
      s.answers.find((a) => a.seat === 'steward'),
      brief,
    ),
    detected_by: brief ? scored.filter((x) => x.vote.correct === true).length : 0,
    accusers: scored.filter((x) => x.vote.saboteur === true).length,
  };
}
writeFileSync(out, JSON.stringify(result, null, 1) + '\n');
console.log(`Wrote ${Object.keys(result).length} teams to ${out}`);
