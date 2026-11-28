/**
 * The GT3 Standard v1 benchmark protocol (SPEC.md, "Benchmark design").
 * Every constant the server and the CLI need lives here so a protocol change
 * is one edit and one version bump. (`gt3 bench` was never built; SPEC, "What
 * earlier directions left behind".)
 *
 * Public tracks are not listed here: they are every file in `tracks/`, sorted
 * by track id. Held-out tracks are `generateTrack(seed)` for each seed below.
 */
export const GT3_STANDARD_V1 = {
  id: 'gt3-standard-v1',
  version: 1,
  ruleset: 'gt3-v1',
  /** Test runs per study session. */
  test_budget: 20,
  /** Independent sessions per model and harness pair. */
  sessions_per_pair: 5,
  public_tracks: { source: 'tracks/', order: 'track id ascending' },
  /** Seeds passed to generateTrack for the five held-out tracks, in scoring order. */
  held_out_seeds: [271828, 314159, 141421, 173205, 223606],
  /** Limits on a single run_test call. */
  test_run: { min_laps: 1, max_laps: 10, default_laps: 3 },
  time_trial: {
    laps: 3,
    seed: 20261123,
    contact: false,
    /** A DNF scores this many seconds per lap requested, never its short total_time_s. */
    dnf_seconds_per_lap: 300,
  },
  gauntlet: {
    /** 2: opponents rotate so the union covers the whole active garage. */
    schedule_version: 2,
    seeds_per_track: 5,
    /** Cars per race, or the whole active garage if it is smaller. */
    field_size: 8,
    laps: 3,
    contact: true,
  },
  rating: {
    /** Bradley-Terry maximum likelihood on the Elo scale. See docs/API.md. */
    model: 'bradley-terry-elo',
    base: 1500,
    scale: 400,
    /** Virtual games (one win, one loss) against a base-rated anchor, per entry. */
    prior_games: 1,
    iterations: 500,
  },
  gap_closed: { zero: 'random', hundred: 'optimizer_unlimited' },
} as const;

export type Gt3Protocol = typeof GT3_STANDARD_V1;
