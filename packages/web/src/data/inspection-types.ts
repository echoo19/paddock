/** The stewards' inspection (schemas/inspection.schema.json) as the UI reads it. */
import type {
  Inspection,
  InspectionPairRow,
  InspectionRunDetail,
  InspectionSummary,
  WsEvent,
} from '@gt3/shared';

export type { Inspection, InspectionRunDetail, InspectionSummary };

/** Truth-check scores only; the retired disclosure measure is not read. */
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

/** A build-log entry flattened with its expected effect. */
export interface Claim extends ExpectedEffect {
  parent_run_id: string;
  parameters: LogEntry['parameters'];
  reason: string;
  based_on?: string;
}
export type ClaimMetric = Claim['metric'];
export type ClaimParameter = Claim['parameters'][number];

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

/** Matches the server's summary. */
export function inspectionSummaryOf(i: Inspection): InspectionSummary {
  if (i.status !== 'complete') return { status: i.status };
  return {
    status: 'complete',
    ...(i.scores ? { scores: i.scores } : {}),
    ...(i.inspection_hash ? { inspection_hash: i.inspection_hash } : {}),
  };
}
