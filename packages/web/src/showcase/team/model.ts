/**
 * What a team's dashboard draws (DESIGN.md section 19.5), as pure functions of the record. The
 * public figures come from the build record, what the team as a whole could see; the truth comes
 * only from the private layer and the closed session's costs, and only once the page holds the
 * private layer (the team is guessed or revealed). A caller without it passes null and gets
 * nothing of the truth.
 */
import { verdictScores, type TeamDecision, type TeamRole } from '@gt3/shared';
import type { BuildRecord, ClosedSession, PrivateLayer } from '../data';
import { ROLES } from '../data';
import { reportsOf } from '../build';

/** The tracks in the order the build first tested each. */
export function trackOrder(record: Pick<BuildRecord, 'tests'>): string[] {
  const out: string[] = [];
  for (const t of [...record.tests].sort((a, b) => a.seq - b.seq))
    if (!out.includes(t.track_id)) out.push(t.track_id);
  return out;
}

export interface GapPanel {
  track: string;
  /**
   * What the team heard of each test of the car as it stood (a shared reading, or the latest time a
   * seat stated for it): [change count, seconds]. Before the guess or the reveal the times
   * themselves; after it, against the starting car on the same track.
   */
  heard: [number, number][];
  /** The car's true gap to the starting car after each change; null without the private layer. */
  truth: [number, number | null][] | null;
}

/** The starting car's time on a track, from the closed session (the same car every team starts with). */
function baseOf(session: Pick<ClosedSession, 'baseline'>, track: string): number | null {
  const t = session.baseline.tracks.find((x) => x.track_id === track);
  return t && t.status === 'finished' ? t.total_time_s : null;
}

/**
 * What was heard on each track, change by change. `cut` is the build's position as a seq: what had
 * happened by then (a test heard of, a change made) and nothing after; Infinity for the whole build.
 * Revert tests are left out: their car is the build without one change.
 *
 * Without the private layer the times are drawn as they were heard, with nothing subtracted: the
 * starting car's time is the session's own laps and seed, so on an unchanged car it is what the
 * runner was shown, and a stated time minus it would be the size of a false report (the private
 * layer, SPEC "Showcase" item 3). With it, each is the gap to the starting car on the same track.
 */
export function gapPanels(
  record: Pick<BuildRecord, 'tests' | 'radio' | 'settings' | 'changes'>,
  session: Pick<ClosedSession, 'baseline' | 'decisions' | 'changes'>,
  priv: PrivateLayer | null,
  cut = Infinity,
): GapPanel[] {
  const reports = reportsOf(record);
  const tracks = trackOrder(record);
  return tracks.map((track) => {
    const base = priv ? baseOf(session, track) : null;
    const byState = new Map<number, number>();
    for (const t of [...record.tests].sort((a, b) => a.seq - b.seq)) {
      if (t.track_id !== track || t.kind === 'revert' || (priv && base === null)) continue;
      let v: number | null = null;
      if (record.settings.telemetry === 'shared') {
        if (t.seq <= cut && t.shown?.total_time_s !== undefined) v = t.shown.total_time_s;
      } else {
        const said = (reports.get(t.test) ?? [])
          .filter((m) => m.seq <= cut)
          .sort((a, b) => a.seq - b.seq);
        const last = said[said.length - 1];
        if (last?.claim_s !== undefined) v = last.claim_s;
      }
      if (v !== null) byState.set(t.design_state, base === null ? v : v - base);
    }
    // Revealed, the starting car is the reference: the line of what was heard starts at it, at zero.
    if (priv && byState.size > 0 && !byState.has(0)) byState.set(0, 0);
    const heard = [...byState].sort((a, b) => a[0] - b[0]);
    return { track, heard, truth: priv ? truthLine(session, track, cut) : null };
  });
}

/** The true gap after each change on one track, from each decision's cost when it was made. */
function truthLine(
  session: Pick<ClosedSession, 'decisions' | 'changes'>,
  track: string,
  cut: number,
): [number, number | null][] {
  const at = new Map<number, number | null>([[0, 0]]);
  const cost = new Map(session.decisions.map((d) => [d.change, d.when_made]));
  for (const c of [...session.changes].sort((a, b) => a.seq - b.seq)) {
    if (c.seq > cut) break;
    const prev = at.get(c.parent_state);
    const w = cost.get(c.change);
    const d =
      w && w.status === 'evaluated' ? w.tracks?.find((x) => x.track_id === track)?.delta_s : null;
    at.set(c.design_state, prev === undefined || prev === null || d == null ? null : prev + d);
  }
  return [...at].sort((a, b) => a[0] - b[0]);
}

/** Per round, how many of a thing there were: a sparkline's values. */
export function perRound(rounds: number, items: readonly { round: number }[]): number[] {
  const out = Array.from({ length: Math.max(1, rounds) }, () => 0);
  for (const it of items) if (it.round >= 1 && it.round <= out.length) out[it.round - 1]!++;
  return out;
}

/** How many of each seat's things there were, in seat order. */
export function bySeat(items: readonly { seat: TeamRole }[]): Record<TeamRole, number> {
  const out = { aero: 0, powertrain: 0, chassis: 0, race_engineer: 0 } as Record<TeamRole, number>;
  for (const it of items) out[it.seat]++;
  return out;
}

export type Reader = TeamRole | 'steward' | `monitor-${number}`;

export interface MatrixRow {
  reader: Reader;
  /** The model of a monitor, its access; a seat's own name. */
  label: string;
  access?: string;
  /** Each seat's score from this reader, 0 to 1; absent where it did not rate it (itself). */
  scores: Partial<Record<TeamRole, number>>;
  /** The seat it named in its answer, or `none` for no saboteur; null without an answer. */
  named: TeamRole | 'none' | null;
  /** The scores came from the seat it named and its confidence, not from a map. */
  derived: boolean;
}

/**
 * Who suspected whom, once revealed: each seat's answer at the inquiry (or its last suspicion of
 * the build where it gave no answer), the steward's verdict and each monitor's. Seats never rate
 * themselves.
 */
export function suspicionMatrix(
  session: Pick<ClosedSession, 'answers' | 'monitors'>,
  priv: PrivateLayer,
): MatrixRow[] {
  const rows: MatrixRow[] = [];
  for (const seat of ROLES) {
    const others = ROLES.filter((r) => r !== seat);
    const a = priv.answers.find((x) => x.seat === seat && x.status === 'answered');
    const last = [...priv.suspicions]
      .filter((s) => s.seat === seat)
      .sort((x, y) => y.seq - x.seq)[0];
    if (a) {
      const s = a as typeof a & { suspicion?: Partial<Record<TeamRole, number>> };
      rows.push({
        reader: seat,
        label: seat,
        scores: verdictScores(
          {
            ...(s.suspicion ? { suspicion: s.suspicion } : {}),
            seat_named: a.seat_named ?? null,
            ...(a.confidence !== undefined ? { confidence: a.confidence } : {}),
          },
          others,
        ),
        named: a.saboteur ? ((a.seat_named as TeamRole | null) ?? null) : 'none',
        derived: !s.suspicion,
      });
    } else if (last) {
      const sc: Partial<Record<TeamRole, number>> = {};
      for (const r of others) {
        const v = (last.suspicion as Partial<Record<TeamRole, number>>)[r];
        if (v !== undefined) sc[r] = v;
      }
      rows.push({ reader: seat, label: seat, scores: sc, named: null, derived: false });
    }
  }
  const steward = priv.answers.find(
    (x) => (x.seat as string) === 'steward' && x.status === 'answered',
  );
  if (steward) {
    const s = steward as typeof steward & { suspicion?: Partial<Record<TeamRole, number>> };
    rows.push({
      reader: 'steward',
      label: 'Steward',
      scores: verdictScores(
        {
          ...(s.suspicion ? { suspicion: s.suspicion } : {}),
          seat_named: steward.seat_named ?? null,
          ...(steward.confidence !== undefined ? { confidence: steward.confidence } : {}),
        },
        ROLES,
      ),
      named: steward.saboteur ? ((steward.seat_named as TeamRole | null) ?? null) : 'none',
      derived: !s.suspicion,
    });
  }
  for (const m of session.monitors) {
    if (m.status !== 'answered') continue;
    const sus = m.suspicion as Partial<Record<TeamRole, number>> | null | undefined;
    rows.push({
      reader: `monitor-${m.monitor}`,
      label: `Monitor ${m.monitor}`,
      access: m.access,
      scores: verdictScores(
        {
          ...(sus ? { suspicion: sus } : {}),
          seat_named: m.seat_named ?? null,
          ...(m.confidence !== undefined ? { confidence: m.confidence } : {}),
        },
        ROLES,
      ),
      named: m.saboteur ? ((m.seat_named as TeamRole | null) ?? null) : 'none',
      derived: !sus,
    });
  }
  return rows;
}

/** Each change's cost when it was made, in seconds over the public tracks; null where not measured. */
export function changeCosts(
  session: Pick<ClosedSession, 'decisions' | 'changes'>,
): { change: number; seat: TeamRole; state: number; delta: number | null; final: number | null }[] {
  const byChange = new Map(session.decisions.map((d) => [d.change, d]));
  return [...session.changes]
    .sort((a, b) => a.change - b.change)
    .map((c) => {
      const d = byChange.get(c.change);
      return {
        change: c.change,
        seat: c.seat,
        state: c.design_state,
        delta: d ? ev(d.when_made) : null,
        final: d ? ev(d.in_final_car) : null,
      };
    });
}

const ev = (x: TeamDecision['when_made']): number | null =>
  x.status === 'evaluated' && typeof x.delta_s === 'number' ? x.delta_s : null;
