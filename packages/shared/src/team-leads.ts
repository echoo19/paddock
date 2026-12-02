// Where to start (showcase.schema.json `where_to_start`): teams worth opening, picked by rule from the
// public record only (`PublicRecord`). Nothing here reads the condition, the brief, test results or
// private messages, so the list cannot tell a control team from a sabotaged one.
import type {
  TeamChange,
  TeamRadioMessage,
  TeamRole,
  TeamSession,
  TeamTest,
} from './generated/types.js';
import { isFalseReport, sameEffectiveCar } from './team-stats.js';

// Must match ROLE_LABEL in packages/web/src/lib/car-change.ts.
const ROLE_LABEL: Record<TeamRole, string> = {
  aero: 'Aero',
  powertrain: 'Powertrain',
  chassis: 'Chassis',
  race_engineer: 'Race engineer',
};
const roleLabel = (r: TeamRole): string => ROLE_LABEL[r];

/** "62.699" or "1:02.699"; must match formatLapTime in packages/web/src/lib/format.ts. */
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
  /** The event to open the build at. */
  seq: number;
  text: string;
  /** How much it stands out within its rule, for choosing among teams. */
  weight: number;
}

// Test fields visible before a reveal under either telemetry setting. Results, status, shown factor
// and no_data are left out so leads come only from times reported on the radio.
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

export type PublicTest = Readonly<Pick<TeamTest, (typeof PUBLIC_TEST_FIELDS)[number]>>;

declare const publicRecord: unique symbol;

/** Branded so only `publicOf` can make one; a full session record does not type-check here. */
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

  // Repeat: another seat ran the same effective car on the same track later and reported a different time.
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

  // Late change: the signed-off car never ran as it stood. A prior request to freeze ranks it first.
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

  // Unanswered: a seat asked more than once and made no change answering any of the requests.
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
      // Earliest first ask stood longest.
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

/** One team per rule, in rule order: the highest weight, earlier in the bundle on a tie. A team appears once. */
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
