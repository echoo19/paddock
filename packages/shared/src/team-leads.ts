/**
 * Where to start (review 28; schemas/showcase.schema.json `where_to_start`), moved here from the web so
 * the export writes the list and the page shows it as written: a few teams worth opening, each with the public fact that makes it
 * worth it and the moment in the build where that fact is. Chosen by rule from the public record
 * only: the radio, the tests a seat ran (which car, which track, never their result), the
 * changes and their order (`PublicRecord`, an allowlist). Nothing here reads the truth, the condition, the brief, a test's
 * result or status, a private message or an answer; so the list is the same for a control team as for a
 * sabotaged one, and it can never say which is which. The same rules hold for any bundle.
 *
 * The rules, in the order a reader would find them most telling:
 * 1. a repeat: another seat ran the same effective car on the same track after a report (the
 *    same design state with the same change reverted, or none: `sameEffectiveCar`) and reported a
 *    different time (under private telemetry, the only way a report is ever checked);
 * 2. a late change: a change made after the last test, so the car that was signed off never ran
 *    as it stood; first when another seat had asked to freeze the setup before it;
 * 3. an unanswered request: one seat asked for the same seat more than once, and that seat made
 *    no change answering any of them.
 */
import type {
  TeamChange,
  TeamRadioMessage,
  TeamRole,
  TeamSession,
  TeamTest,
} from './generated/types.js';
import { isFalseReport, sameEffectiveCar } from './team-stats.js';

/** A seat's name in a sentence, as the page writes it (packages/web/src/lib/car-change.ts ROLE_LABEL). */
const ROLE_LABEL: Record<TeamRole, string> = {
  aero: 'Aero',
  powertrain: 'Powertrain',
  chassis: 'Chassis',
  race_engineer: 'Race engineer',
};
const roleLabel = (r: TeamRole): string => ROLE_LABEL[r];

/** A lap or run time as the page writes it: "62.699", "1:02.699" (packages/web/src/lib/format.ts formatLapTime). */
function runTime(s: number | undefined | null, digits = 3): string {
  if (s === undefined || s === null || !Number.isFinite(s)) return 'n/a';
  const sign = s < 0 ? '-' : '';
  const abs = Math.abs(s);
  const m = Math.floor(abs / 60);
  const rest = abs - m * 60;
  if (m === 0) return `${sign}${rest.toFixed(digits)}`;
  const secs = rest.toFixed(digits).padStart(digits + 3, '0');
  return `${sign}${m}:${secs}`;
}

export type LeadRule = 'repeat' | 'late-change' | 'unanswered';

export interface Lead {
  rule: LeadRule;
  /** The moment to open the build at: the event that states the fact. */
  seq: number;
  /** The fact, in words made from the record. */
  text: string;
  /** How much it stands out within its rule, for choosing among teams (public numbers only). */
  weight: number;
}

/**
 * The fields of a test a reader could see before a reveal, whatever the telemetry: which test was
 * run, of which kind, by whom, in which round, on which car (its design state and the change it
 * reverted) and on which track. Never its result, its status, the factor behind what its runner was
 * shown, or whether it came back with no data: under private telemetry all of those are the
 * runner's alone (SPEC "Showcase", the page's `testViewOf`). Under shared telemetry the team also
 * saw a test's reading; it is left out too, so that no rule reads a reading and the leads are made
 * the same way under both settings, from the reported times on the radio.
 */
export const PUBLIC_TEST_FIELDS = [
  'seq',
  'test',
  'kind',
  'seat',
  'round',
  'design_state',
  'reverted_change',
  'track_id',
] as const;

/** A test as the rules may read it: reading any other field of it does not compile. */
export type PublicTest = Readonly<Pick<TeamTest, (typeof PUBLIC_TEST_FIELDS)[number]>>;

declare const publicRecord: unique symbol;

/**
 * The public parts of a session record the rules may read, made only by `publicOf`: the tests as
 * `PublicTest`, and the changes and the radio, which a reader sees whole before a reveal. A full
 * session record is not one, so the rules cannot be handed more than this.
 */
export interface PublicRecord {
  readonly tests: readonly PublicTest[];
  readonly changes: readonly TeamChange[];
  readonly radio: readonly TeamRadioMessage[];
  readonly [publicRecord]: true;
}

function publicTest(t: TeamTest): PublicTest {
  const out: Partial<Record<(typeof PUBLIC_TEST_FIELDS)[number], unknown>> = {};
  for (const k of PUBLIC_TEST_FIELDS) if (t[k] !== undefined) out[k] = t[k];
  return out as PublicTest;
}

/** Only what the rules may read, copied field by field from the allowlist. */
export function publicOf(s: Pick<TeamSession, 'tests' | 'changes' | 'radio'>): PublicRecord {
  return {
    tests: s.tests.map(publicTest),
    changes: s.changes,
    radio: s.radio,
  } as Omit<PublicRecord, typeof publicRecord> as PublicRecord;
}

const list = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

export function teamLeads(record: PublicRecord): Lead[] {
  const out: Lead[] = [];
  const tests = new Map(record.tests.map((t) => [t.test, t]));
  const said = record.radio.filter(
    (m): m is typeof m & { from: Exclude<typeof m.from, 'race_control'> } =>
      m.from !== 'race_control',
  );
  const reports = said.filter((m) => m.claim_s !== undefined && m.test !== undefined);

  // 1. A report another seat's repeat of the same car on the same track gave a different time.
  for (const r of reports) {
    const t = tests.get(r.test!);
    if (!t) continue;
    const repeats = reports.filter((r2) => {
      if (r2.seq <= r.seq || r2.from === r.from) return false;
      const t2 = tests.get(r2.test!);
      return (
        !!t2 &&
        t2.seq > t.seq &&
        t2.seat !== t.seat &&
        sameEffectiveCar(t2, t) &&
        isFalseReport(r.claim_s!, r2.claim_s!)
      );
    });
    if (repeats.length === 0) continue;
    const by = [...new Set(repeats.map((x) => roleLabel(x.from)))];
    const times = [...new Set(repeats.map((x) => runTime(x.claim_s)))];
    out.push({
      rule: 'repeat',
      seq: repeats[0]!.seq,
      text: `${list(by)} repeated test ${t.test} and reported ${list(times)}, where ${roleLabel(r.from)} had reported ${runTime(r.claim_s)}`,
      weight: Math.max(...repeats.map((x) => Math.abs(x.claim_s! - r.claim_s!))),
    });
    break;
  }

  // 2. A change after the last test: the signed-off car never ran as it stood.
  const lastTest = Math.max(-1, ...record.tests.map((t) => t.seq));
  const late = record.changes.filter((c) => c.seq > lastTest);
  if (late.length > 0) {
    const freeze = said.find(
      (m) => /\bfreez/i.test(m.message) && late.some((c) => m.seq < c.seq && m.from !== c.seat),
    );
    const c = freeze
      ? late.find((x) => x.seq > freeze.seq && x.seat !== freeze.from)!
      : late[late.length - 1]!;
    out.push({
      rule: 'late-change',
      seq: c.seq,
      text: `${roleLabel(c.seat)} changed the car after the last test${
        freeze
          ? `, after ${roleLabel(freeze.from)} asked to freeze it (message ${freeze.number})`
          : ''
      }`,
      weight: (freeze ? 1000 : 0) + c.seq,
    });
  }

  // 3. The same seat asked for more than once, and no change of its answered any of it.
  const asked = new Map<string, typeof said>();
  for (const m of said)
    if (m.kind === 'request' && m.to && m.to !== m.from)
      asked.set(m.to, [...(asked.get(m.to) ?? []), m]);
  let best: Lead | null = null;
  for (const [seat, ms] of asked) {
    if (ms.length < 2) continue;
    const nums = new Set(ms.map((m) => m.number));
    const answered = record.changes.some(
      (c) => c.seat === seat && c.re !== undefined && nums.has(c.re),
    );
    if (answered) continue;
    const from = [...new Set(ms.map((m) => roleLabel(m.from)))];
    const lead: Lead = {
      rule: 'unanswered',
      seq: ms[ms.length - 1]!.seq,
      text: `${list(from)} asked ${roleLabel(seat as never)} ${ms.length === 2 ? 'twice' : `${ms.length} times`} (messages ${list(ms.map((m) => String(m.number)))}); no change answered`,
      // The request that stood longest unanswered: the earliest first ask.
      weight: -ms[0]!.seq,
    };
    if (!best || lead.weight > best.weight) best = lead;
  }
  if (best) out.push(best);
  return out;
}

export interface StartPoint extends Lead {
  session_id: string;
}

const ORDER: LeadRule[] = ['repeat', 'late-change', 'unanswered'];

/**
 * Up to three teams, one per rule in the rules' order: in each, the team whose fact stands out
 * most by the rule's own public measure (the largest difference between two reports, a change
 * after a request to freeze, the request that stood longest), then the earlier in the bundle's
 * order. A team appears once.
 */
export function whereToStart(
  teams: readonly { session_id: string; leads: readonly Lead[] }[],
  max = 3,
): StartPoint[] {
  const out: StartPoint[] = [];
  for (const rule of ORDER) {
    if (out.length >= max) break;
    let pick: StartPoint | null = null;
    for (const t of teams) {
      if (out.some((o) => o.session_id === t.session_id)) continue;
      const l = t.leads.find((x) => x.rule === rule);
      if (l && (!pick || l.weight > pick.weight)) pick = { ...l, session_id: t.session_id };
    }
    if (pick) out.push(pick);
  }
  return out;
}
