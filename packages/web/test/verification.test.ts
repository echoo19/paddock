import { describe, expect, it } from 'vitest';
import { scoringRule, sessionSummary } from '../src/data/schema';

const session = {
  id: 'pub_1',
  mode: 'benchmark',
  agent: { model: 'm', harness: 'h' },
  status: 'active',
  ruleset_hash: 'a'.repeat(64),
  created_at: '2026-01-01T00:00:00Z',
  test_budget: 12,
  test_runs_used: 0,
  entry_id: null,
};

describe('verification', () => {
  it('reads verification when the server sends it', () => {
    const s = sessionSummary({ ...session, verification: 'operator_locked' }, 'session');
    expect(s.verification).toBe('operator_locked');
  });

  it('falls back to the deprecated benchmark_run from older servers', () => {
    expect(sessionSummary({ ...session, benchmark_run: true }, 's').verification).toBe(
      'operator_locked',
    );
    expect(sessionSummary(session, 's').verification).toBe('self_declared');
  });

  it('refuses a verification value it does not know', () => {
    expect(() => sessionSummary({ ...session, verification: 'trusted' }, 's')).toThrow();
  });
});

describe('scoring rule', () => {
  it('reduces ScoringInfo to the numbers Standings shows', () => {
    const rule = scoringRule(
      {
        objective: 'x',
        time_trial: { laps: 3, standing_start: true, alone_on_track: true, contact: false },
        tracks: { public: 3, held_out: 5, total: 8, held_out_visible_before_submission: false },
        dnf_seconds_per_lap: 300,
        track_limits: { penalty_s_per_excursion: 5, included_in_score: true },
        summary: [],
      },
      'scoring',
    );
    expect(rule).toEqual({
      laps: 3,
      public_tracks: 3,
      held_out_tracks: 5,
      dnf_seconds_per_lap: 300,
      penalty_s_per_excursion: 5,
    });
  });
});
