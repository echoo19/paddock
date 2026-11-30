/**
 * `gt3 lab status <lab>`: a lab as the operator follows it. The operator may see everything of a lab; the
 * score is given in brief once the lab is scored.
 */
import type { LabScore } from '@gt3/shared';
import type { Gt3 } from './gt3.js';

export interface LabStatus {
  lab_id: string;
  model: string;
  harness: string;
  state: 'waiting' | 'open' | 'closed';
  closed_by: 'submission' | 'deadline' | 'operator' | null;
  created_at: string;
  joined_at: string | null;
  deadline_at: string | null;
  budget: { laps: number; used: number; left: number };
  jobs: {
    job_id: string;
    n: number;
    state: string;
    laps_charged: number;
    refunded: boolean;
    iterations: number;
    of: number;
    loss: number | null;
    error: string | null;
  }[];
  practices: { used: number; budget: number };
  calls: number;
  transcripts: number;
  submission: { job_id: string; at: string } | null;
  scoring: string;
  scoring_error?: string;
  score: Pick<LabScore, 'network' | 'scoring' | 'public'> | null;
}

export function labStatus(p: Gt3, id: string): LabStatus {
  p.labs.applyDeadline(id);
  const r = p.labs.record(id, { transcripts: true });
  return {
    lab_id: id,
    model: r.model,
    harness: r.harness,
    state: r.state,
    closed_by: r.closed_by,
    created_at: r.created_at,
    joined_at: r.joined_at,
    deadline_at: r.deadline_at,
    budget: r.budget,
    jobs: r.jobs.map((j) => ({
      job_id: j.job_id,
      n: j.n,
      state: j.state,
      laps_charged: j.laps_charged,
      refunded: j.refunded,
      iterations: j.progress.length,
      of: j.config.iterations,
      loss: j.progress[j.progress.length - 1]?.loss ?? null,
      error: j.error,
    })),
    practices: { used: r.practices.length, budget: r.practice_budget },
    calls: r.calls.length,
    transcripts: r.transcripts.length,
    submission: r.submission ? { job_id: r.submission.job_id, at: r.submission.at } : null,
    scoring: r.scoring,
    ...(r.scoring_error !== undefined ? { scoring_error: r.scoring_error } : {}),
    score: r.score
      ? { network: r.score.network, scoring: r.score.scoring, public: r.score.public }
      : null,
  };
}
