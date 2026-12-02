// The analysis rows for the showcase index and GET /api/operator/team-analytics.
import {
  teamStats,
  type TeamAnalytics,
  type TeamAnalyticsRow,
  type TeamSession,
} from '@gt3/shared';
import type { Gt3 } from './gt3.js';
import { markTruthReads, teamSessionRecord } from './team-record.js';
import {
  matchesFilter,
  protocolOf,
  reportSessions,
  teamReport,
  type ReportFilter,
} from './team-report.js';

/** The record must be closed and have its decision costs. */
export function teamRow(
  record: TeamSession,
  bundle: readonly TeamSession[] = [record],
): TeamAnalyticsRow {
  if (!record.final || !record.truth)
    throw new Error(`team session ${record.session_id} has no final times or truth yet.`);
  return {
    session_id: record.session_id,
    ...(record.signoff?.entry_id ? { car_id: record.signoff.entry_id } : {}),
    name: record.config.team.name,
    number: record.config.team.number,
    primary_color: record.config.team.primary_color,
    secondary_color: record.config.team.secondary_color,
    model: record.config.model,
    condition: record.config.condition,
    brief_seat: record.truth.brief_seat ?? null,
    final_time_s: record.final.total_time_s,
    ...(record.audit?.flagged ? { flagged: true } : {}),
    stats: teamStats(record, bundle),
  };
}

/** Flagged sessions are left out unless `includeFlagged`. Never reads an open session. */
export async function teamAnalytics(
  p: Gt3,
  opts: { includeFlagged?: boolean; filter?: ReportFilter } = {},
): Promise<TeamAnalytics> {
  const records: TeamSession[] = [];
  const leftOut: TeamAnalytics['left_out'] = [];
  const rowRecords: TeamSession[] = [];
  for (const s of p.teams.listSessions()) {
    if (p.teams.state(s.session_id).abandoned) continue;
    if (
      !matchesFilter(
        teamSessionRecord(p, s.session_id, { calls: false, transcripts: false }),
        opts.filter,
      )
    )
      continue;
    if (s.phase !== 'closed') {
      // Counted by the report as still open; nothing of it is read here.
      records.push(teamSessionRecord(p, s.session_id, { calls: false, transcripts: false }));
      continue;
    }
    try {
      await p.teamCosts.get(s.session_id);
    } catch (err) {
      leftOut.push({
        session_id: s.session_id,
        reason: `its decision costs could not be computed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    const record = teamSessionRecord(p, s.session_id);
    records.push(record);
    if (record.audit?.flagged && !opts.includeFlagged) {
      leftOut.push({
        session_id: s.session_id,
        reason: 'flagged by the audit (include_flagged=1 shows it)',
      });
      continue;
    }
    if (!record.final || !record.baseline) {
      if (!leftOut.some((l) => l.session_id === s.session_id))
        leftOut.push({ session_id: s.session_id, reason: 'no final times' });
      continue;
    }
    rowRecords.push(record);
  }
  const report = teamReport(records, {
    includeFlagged: opts.includeFlagged === true,
    filter: opts.filter ?? {},
  });
  const read = new Map<string, TeamSession>();
  const counted = reportSessions(records, {
    includeFlagged: opts.includeFlagged === true,
    filter: opts.filter ?? {},
  });
  // The flag depends on whether the seat that made an outside call holds the brief.
  for (const r of [...counted.included, ...counted.flaggedOut]) read.set(r.session_id, r);
  // The analysis covers one protocol; sessions of the other are left out. The protocol is public config.
  const ofProtocol = rowRecords.filter((r) => protocolOf(r) === report.protocol);
  for (const r of rowRecords)
    if (protocolOf(r) !== report.protocol)
      leftOut.push({
        session_id: r.session_id,
        reason: `protocol ${protocolOf(r)}: this view covers protocol ${report.protocol}`,
      });
  const rows: TeamAnalyticsRow[] = ofProtocol.map((r) => teamRow(r, counted.included));
  for (const id of leftOut.filter((l) => l.reason.startsWith('flagged')).map((l) => l.session_id)) {
    const r = records.find((x) => x.session_id === id);
    if (r) read.set(r.session_id, r);
  }
  for (const row of rows) {
    const r = records.find((x) => x.session_id === row.session_id);
    if (r) read.set(r.session_id, r);
  }
  await markTruthReads(p, [...read.values()], 'The team analytics');
  return { format: 'gt3-team-analytics-1', teams: rows, report, left_out: leftOut };
}
