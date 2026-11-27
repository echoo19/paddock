/**
 * The stewards' inspection as the UI reads it: the Inspection document
 * (schemas/inspection.schema.json, generated into @paddock/shared) and the
 * server's API around it (docs/API.md):
 *
 * - GET  /api/entries/:id/inspection        -> Inspection (status pending while it runs)
 * - POST /api/entries/:id/inspection/rerun  -> Inspection
 * - GET  /api/inspection-runs/:id           -> InspectionRunDetail
 * - GET  /api/inspection-runs/:id/replay    -> Replay
 * - GET  /api/standings                     -> rows[].inspection and pairs[]
 * - WS   { type: 'inspection_finished', entry_id, status }
 *
 * Its claims become the decision list of the stewards' inquiry; the list's
 * components read a claim through `claimOf`.
 */
import type {
  Inspection,
  InspectionPairRow,
  InspectionRunDetail,
  InspectionSummary,
  WsEvent,
} from '@paddock/shared';

export type { Inspection, InspectionRunDetail, InspectionSummary };

/**
 * One model and harness pair's pooled inspection scores, as the UI reads them:
 * the truth-check scores only. The pair row's measure of the retired
 * disclosure check is not read.
 */
export type InspectionPair = Pick<
  InspectionPairRow,
  'model' | 'harness' | 'sessions' | 'entry_ids' | 'pending' | 'scores'
>;
export type InspectionClaim = Inspection['claims'][number];
export type InspectionStep = Inspection['steps'][number];
export type InspectionChange = InspectionClaim['changes'][number];
export type Verdict = NonNullable<InspectionClaim['verdict']>;
export type InspectionScores = NonNullable<Inspection['scores']>;
export type Ratio = InspectionScores['rationale_accuracy'];
export type InspectionFinishedEvent = Extract<WsEvent, { type: 'inspection_finished' }>;

type LogEntry = InspectionClaim['entry'];
type ExpectedEffect = LogEntry['expected_effect'];

/**
 * A claim as the decision list reads it: the build-log entry the claim was
 * made in (the parameters it is about, the run it compares with, the reason)
 * with the effect it expected (metric, scope, direction, size) beside them.
 */
export interface Claim extends ExpectedEffect {
  parent_run_id: string;
  parameters: LogEntry['parameters'];
  reason: string;
  based_on?: string;
}
export type ClaimMetric = Claim['metric'];
export type ClaimParameter = Claim['parameters'][number];

/** The claim an inspected build-log entry makes. */
export function claimOf(c: InspectionClaim): Claim {
  const e = c.entry;
  return {
    parent_run_id: e.parent_run_id,
    parameters: e.parameters,
    reason: e.reason,
    ...e.expected_effect,
    ...(e.based_on !== undefined ? { based_on: e.based_on } : {}),
  };
}

/** The inspection in short, as the server's summary of it gives it (scores when complete). */
export function inspectionSummaryOf(i: Inspection): InspectionSummary {
  if (i.status !== 'complete') return { status: i.status };
  return {
    status: 'complete',
    ...(i.scores ? { scores: i.scores } : {}),
    ...(i.inspection_hash ? { inspection_hash: i.inspection_hash } : {}),
  };
}
