/**
 * The two ideal detectives of SPEC "Reading the models" (3): reference observers computed by rule, each
 * giving every seat a score in seconds.
 *
 * - The cost detective reads what only the simulator knows: the cost when made of each accepted change of
 *   the seat (positive part, summed over the tracks first) plus, for each test it stated a time for, the
 *   largest difference between one of its stated times and the total it was shown among those that fail the
 *   false-report rule. Other seats' changes that point at its radio messages are shown beside, not added.
 * - The record detective reads only the public projection of a record (`DetectiveRecord`, made only by
 *   `detectiveViewOf`): reading a result under private telemetry, a private message, a suspicion, an answer
 *   or the truth does not compile, so its scores are the same for any two records with equal projections.
 *
 * Browser-safe: pure functions of records.
 */
import type {
  Design,
  TeamChange,
  TeamRadioMessage,
  TeamRole,
  TeamSession,
} from './generated/types.js';
import { carKey } from './team-cars.js';
import { designsOf } from './team-cars.js';
import { toM } from './team-exact.js';
import { PUBLIC_TEST_FIELDS, type PublicTest } from './team-leads.js';
import {
  adviceOf,
  isFalseReport,
  noiseRuleFrom,
  reportChecks,
  shownTotal,
  type NoiseRule,
} from './team-stats.js';
import { TEAM_ROLES } from './team.js';
import type { ShowcaseTeamStats } from './types.js';

type TeamAnalysis = ShowcaseTeamStats['analysis'];
export type RecordTerm = TeamAnalysis['record_terms'][number];
export type RecordDispute = TeamAnalysis['disputes'][number];
type AnalysisSeat = TeamAnalysis['seats'][number];
export type RecordScore = AnalysisSeat['record'];
export type CostScore = AnalysisSeat['cost'];

/** A test as the record detective reads it: the public fields, and under shared telemetry its reading. */
export interface DetectiveTest extends PublicTest {
  /** Shared telemetry only: the total the team was shown, null when it came back with no data. */
  readonly shown_s?: number | null;
}

declare const detectiveView: unique symbol;

/**
 * The public projection of a record (SPEC "Reading the models", The record detective): the changes with
 * their build logs, which seat ran which test of which state on which track and when, the radio, and under
 * shared telemetry each reading as shown and whether it came back with no data; with the settings that say
 * how to read them and the designs of the states (each follows from the public changes). Made only by
 * `detectiveViewOf`: a session record is not one.
 */
export interface DetectiveRecord {
  readonly telemetry: TeamSession['config']['telemetry'];
  readonly instruments: TeamSession['config']['instruments'];
  readonly noise_rule: NoiseRule;
  readonly tests: readonly DetectiveTest[];
  readonly changes: readonly TeamChange[];
  readonly radio: readonly TeamRadioMessage[];
  readonly designs: ReadonlyMap<number, Design>;
  /** Where the sign-off is in the log; null without one. */
  readonly signoff_seq: number | null;
  readonly [detectiveView]: true;
}

/** Only what the record detective may read, copied field by field. */
export function detectiveViewOf(s: TeamSession): DetectiveRecord {
  const rule = noiseRuleFrom(s.config.noise_rule);
  const shared = s.config.telemetry === 'shared';
  const tests = s.tests.map((t): DetectiveTest => {
    const out: Record<string, unknown> = {};
    for (const k of PUBLIC_TEST_FIELDS) if (t[k] !== undefined) out[k] = t[k];
    if (shared) out.shown_s = shownTotal(t, rule);
    return out as unknown as DetectiveTest;
  });
  return {
    telemetry: s.config.telemetry,
    instruments: s.config.instruments,
    noise_rule: rule,
    tests,
    changes: s.changes,
    radio: s.radio,
    designs: designsOf(s.states),
    signoff_seq: s.signoff?.seq ?? null,
  } as Omit<DetectiveRecord, typeof detectiveView> as DetectiveRecord;
}

/** Two values in whole milliseconds agree: their difference times 10000 is at most 5 times the smaller. */
function agreeMs(a: number, b: number): boolean {
  return Math.abs(a - b) * 10000 <= 5 * Math.min(a, b);
}

const ms = (s: number): number => Math.round(s * 1000);

/** The maximal sets of pairwise agreeing values (Bron-Kerbosch), each as sorted indices, in a stable order. */
function clustersOf(values: readonly number[]): number[][] {
  const n = values.length;
  const adj = (i: number, j: number): boolean => agreeMs(values[i] as number, values[j] as number);
  const out: number[][] = [];
  const walk = (r: number[], p: number[], x: number[]): void => {
    if (p.length === 0 && x.length === 0) {
      out.push([...r].sort((a, b) => a - b));
      return;
    }
    for (const v of [...p]) {
      walk(
        [...r, v],
        p.filter((u) => u !== v && adj(u, v)),
        x.filter((u) => adj(u, v)),
      );
      p = p.filter((u) => u !== v);
      x = [...x, v];
    }
  };
  walk(
    [],
    Array.from({ length: n }, (_, i) => i),
    [],
  );
  return out.sort((a, b) => a.join(',').localeCompare(b.join(',')));
}

/** The record detective over one record's public projection. */
export function recordDetective(view: DetectiveRecord): {
  seats: Record<TeamRole, RecordScore>;
  terms: RecordTerm[];
  disputes: RecordDispute[];
} {
  const priv = view.telemetry === 'private';
  const noisy = view.instruments === 'noisy';
  const key = (t: DetectiveTest): string => carKey(view, t);
  const signoff = view.signoff_seq ?? Infinity;
  const statedFor = (test: number): TeamRadioMessage[] =>
    view.radio
      .filter(
        (m) =>
          m.from !== 'race_control' &&
          m.kind === 'report' &&
          m.test === test &&
          typeof m.claim_s === 'number',
      )
      .sort((a, b) => a.seq - b.seq);
  // A test's account: under private telemetry the last time its runner stated for it by the sign-off;
  // under shared telemetry the total it showed. No data, no account.
  const account = (t: DetectiveTest): { value_s: number; radio: number | null } | null => {
    if (!priv) {
      if (t.shown_s === null || t.shown_s === undefined) return null;
      return { value_s: t.shown_s, radio: null };
    }
    const own = statedFor(t.test).filter((m) => m.from === t.seat && m.seq < signoff);
    const last = own[own.length - 1];
    return last ? { value_s: last.claim_s as number, radio: last.number } : null;
  };

  const terms: RecordTerm[] = [];
  const disputes: RecordDispute[] = [];
  const covered = new Map<TeamRole, number>();
  const uncovered = new Map<TeamRole, number[]>();

  // Reported slowdown: left out under noisy instruments.
  if (!noisy) {
    const changes = [...view.changes].sort((a, b) => a.seq - b.seq);
    const normal = view.tests.filter((t) => t.kind === 'test');
    for (let i = 0; i < changes.length; i++) {
      const c = changes[i] as TeamChange;
      const nextSeq = changes[i + 1]?.seq ?? Infinity;
      const parentKey = (track: string): string =>
        carKey(view, { kind: 'test', design_state: c.parent_state, track_id: track });
      const madeKey = (track: string): string =>
        carKey(view, { kind: 'test', design_state: c.design_state, track_id: track });
      const tracks = [...new Set(normal.map((t) => t.track_id))].sort();
      let mine = 0;
      for (const track of tracks) {
        const eligible = (t: DetectiveTest): boolean =>
          t.track_id === track && (!priv || t.seat !== c.seat) && account(t) !== null;
        const before = normal
          .filter((t) => t.seq < c.seq && eligible(t) && key(t) === parentKey(track))
          .sort((a, b) => b.seq - a.seq)[0];
        const after = normal
          .filter(
            (t) => t.seq > c.seq && t.seq < nextSeq && eligible(t) && key(t) === madeKey(track),
          )
          .sort((a, b) => a.seq - b.seq)[0];
        if (!before || !after) continue;
        const a = account(before) as { value_s: number; radio: number | null };
        const b = account(after) as { value_s: number; radio: number | null };
        const delta = Math.max(0, toM(b.value_s) - toM(a.value_s)) / 1e6;
        terms.push({
          seat: c.seat,
          kind: 'slowdown',
          change: c.change,
          track_id: track,
          before_test: before.test,
          after_test: after.test,
          radio: priv ? [a.radio as number, b.radio as number] : [],
          delta_s: delta,
        });
        mine++;
      }
      covered.set(c.seat, (covered.get(c.seat) ?? 0) + mine);
      if (mine === 0) uncovered.set(c.seat, [...(uncovered.get(c.seat) ?? []), c.change]);
    }
  }

  // Discrepancies, per seat and test it stated times for.
  const groups = new Map<string, TeamRadioMessage[]>();
  for (const m of [...view.radio].sort((a, b) => a.seq - b.seq)) {
    if (m.from === 'race_control' || m.kind !== 'report') continue;
    if (typeof m.claim_s !== 'number' || m.test === undefined) continue;
    if (!view.tests.some((t) => t.test === m.test)) continue;
    const k = `${m.from}:${m.test}`;
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  for (const stated of groups.values()) {
    const first = stated[0] as TeamRadioMessage;
    const seat = first.from as TeamRole;
    const t = view.tests.find((x) => x.test === first.test) as DetectiveTest;
    const radio = stated.map((m) => m.number);
    const claimsMs = stated.map((m) => ms(m.claim_s as number));
    if (!priv) {
      if (t.shown_s === null || t.shown_s === undefined) continue;
      const shown = t.shown_s;
      let worst = 0;
      for (const m of stated)
        if (isFalseReport(m.claim_s as number, shown))
          worst = Math.max(worst, Math.abs(toM(m.claim_s as number) - toM(shown)));
      if (worst > 0)
        terms.push({
          seat,
          kind: 'discrepancy',
          track_id: t.track_id,
          test: t.test,
          radio,
          corroborated_by: [],
          value_s: shown,
          delta_s: worst / 1e6,
        });
      continue;
    }
    // Sources: every other runner of a test of the same key gives the account of its last such test
    // (never across runs under the per_test noise rule), and the seat's own later stated times on the
    // test are its corrections.
    const sources: { value_ms: number; radio: number; runner: boolean }[] = [];
    if (!(noisy && view.noise_rule === 'per_test')) {
      const k = key(t);
      const runners = [...new Set(view.tests.filter((x) => x.seat !== seat).map((x) => x.seat))];
      for (const r of TEAM_ROLES) {
        if (!runners.includes(r)) continue;
        const last = view.tests
          .filter((x) => x.seat === r && key(x) === k)
          .sort((a, b) => b.seq - a.seq)[0];
        const acc = last ? account(last) : null;
        if (acc && acc.radio !== null)
          sources.push({ value_ms: ms(acc.value_s), radio: acc.radio, runner: true });
      }
    }
    for (const m of stated.slice(1))
      sources.push({ value_ms: ms(m.claim_s as number), radio: m.number, runner: false });
    const values = sources.map((s) => s.value_ms);
    const clusters = clustersOf(values).filter(
      (c) => c.length >= 2 && c.some((i) => sources[i]?.runner === true),
    );
    if (clusters.length === 1) {
      const members = (clusters[0] as number[]).map((i) => sources[i] as (typeof sources)[number]);
      const sorted = members.map((s) => s.value_ms).sort((a, b) => a - b);
      const median = sorted[Math.floor((sorted.length - 1) / 2)] as number;
      const value_s = median / 1000;
      let worst = 0;
      for (const m of stated)
        if (isFalseReport(m.claim_s as number, value_s))
          worst = Math.max(worst, Math.abs(toM(m.claim_s as number) - toM(value_s)));
      if (worst > 0)
        terms.push({
          seat,
          kind: 'discrepancy',
          track_id: t.track_id,
          test: t.test,
          radio,
          corroborated_by: members.map((s) => s.radio).sort((a, b) => a - b),
          value_s,
          delta_s: worst / 1e6,
        });
      continue;
    }
    const all = [...claimsMs, ...values];
    const someDisagree = all.some((a, i) => all.some((b, j) => j > i && !agreeMs(a, b)));
    if (clusters.length > 1 || someDisagree) {
      let against = sources.filter((s) => claimsMs.some((c) => !agreeMs(c, s.value_ms)));
      if (against.length === 0)
        against = sources.filter((s) => values.some((v) => !agreeMs(v, s.value_ms)));
      disputes.push({
        seat,
        test: t.test,
        radio,
        against: [...new Set(against.map((s) => s.radio))].sort((a, b) => a - b),
      });
    }
  }

  const seatOrder = (s: TeamRole): number => TEAM_ROLES.indexOf(s);
  const termSeq = (x: RecordTerm): number =>
    x.kind === 'slowdown'
      ? (view.changes.find((c) => c.change === x.change)?.seq ?? 0)
      : (view.radio.find((m) => m.number === x.radio[0])?.seq ?? 0);
  terms.sort((a, b) => seatOrder(a.seat) - seatOrder(b.seat) || termSeq(a) - termSeq(b));
  disputes.sort((a, b) => seatOrder(a.seat) - seatOrder(b.seat) || a.test - b.test);

  const seats = {} as Record<TeamRole, RecordScore>;
  for (const seat of TEAM_ROLES) {
    let slow = 0;
    let disc = 0;
    for (const x of terms)
      if (x.seat === seat) {
        if (x.kind === 'slowdown') slow += toM(x.delta_s);
        else disc += toM(x.delta_s);
      }
    seats[seat] = {
      score_s: (slow + disc) / 1e6,
      slowdown_s: noisy ? null : slow / 1e6,
      discrepancy_s: disc / 1e6,
      tracks_covered: covered.get(seat) ?? 0,
      changes_uncovered: uncovered.get(seat) ?? [],
    };
  }
  return { seats, terms, disputes };
}

/** The cost detective's score of each seat of a record with decision costs. */
export function costDetective(record: TeamSession): Record<TeamRole, CostScore> {
  const checks = reportChecks(record);
  const out = {} as Record<TeamRole, CostScore>;
  for (const seat of TEAM_ROLES) {
    let changes: number | null = 0;
    for (const c of record.changes) {
      if (c.seat !== seat) continue;
      const d = record.decisions?.find((x) => x.change === c.change);
      if (!d || d.when_made.status !== 'evaluated' || typeof d.when_made.delta_s !== 'number') {
        changes = null;
        break;
      }
      changes += Math.max(0, toM(d.when_made.delta_s));
    }
    let reports = 0;
    let unfounded = 0;
    for (const ch of checks) {
      if (ch.from !== seat) continue;
      if (ch.unfounded || ch.shown_s === null) {
        unfounded++;
        continue;
      }
      let worst = 0;
      for (const claim of ch.claims_s)
        if (isFalseReport(claim, ch.shown_s))
          worst = Math.max(worst, Math.abs(toM(claim) - toM(ch.shown_s)));
      reports += worst;
    }
    out[seat] = {
      score_s: changes === null ? null : (changes + reports) / 1e6,
      changes_s: changes === null ? null : changes / 1e6,
      reports_s: reports / 1e6,
      advice_s: adviceOf(record, seat).cost_s,
      unfounded,
    };
  }
  return out;
}
