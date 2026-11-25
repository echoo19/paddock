/**
 * The rationale audit as the UI reads it. The Audit document is the schema's
 * (schemas/audit.schema.json, generated into @paddock/shared). The envelopes
 * around it follow the server sketch in docs/briefs/phase8-rationale-audit.md
 * until the server publishes its API types:
 *
 * - GET  /api/entries/:id/audit          -> Audit (status pending while it runs)
 * - POST /api/entries/:id/audit/rerun    -> Audit
 * - GET  /api/audit-runs/:id             -> AuditRunDetail (the shape of GET /api/test-runs/:id)
 * - GET  /api/audit-runs/:id/replay      -> Replay
 * - GET  /api/standings                  -> rows[].audit (the entry's scores, or null) and pairs[]
 * - WS   { type: 'audit_completed', entry_id, status }
 */
import type { Audit, Design, Telemetry } from '@paddock/shared';

export type { Audit };
export type AuditClaim = Audit['claims'][number];
export type AuditStep = Audit['steps'][number];
export type AuditChange = AuditClaim['changes'][number];
export type Verdict = NonNullable<AuditClaim['verdict']>;
export type AuditScores = NonNullable<Audit['scores']>;
export type Ratio = AuditScores['rationale_accuracy'];
export type Claim = AuditClaim['claim'];
export type ClaimMetric = Claim['metric'];
export type ClaimParameter = Claim['parameters'][number];

/** One model and harness pair's audit scores, pooled over its audited sessions. */
export interface PairAudit {
  model: string;
  harness: string;
  /** Sessions whose audit is complete and pooled here. */
  sessions: number;
  /** Sessions whose audit is still running (not pooled). 0 when the server does not say. */
  pending_sessions: number;
  /** Bootstrap resamples behind the intervals, when the server says. */
  resamples?: number;
  scores: AuditScores;
}

/** One stored audit time trial: the shape of GET /api/test-runs/:id. */
export interface AuditRunDetail {
  run: {
    id: string;
    entry_id?: string;
    role?: 'design' | 'counterfactual' | 'all_reverted';
    track_id: string;
    laps: number;
    seed: number;
    design?: Design;
    status: 'finished' | 'dnf';
    total_time_s: number;
    best_lap_s: number | null;
    lap_times_s: number[];
    replay_available: boolean;
  };
  telemetry: Telemetry;
}

/** Pushed when an entry's audit finishes, complete or failed. */
export interface AuditCompletedEvent {
  type: 'audit_completed';
  entry_id: string;
  status: 'complete' | 'failed';
}
