/**
 * The gate items that are recorded as failing and stay in the suite as tests that are expected
 * to fail (vitest `it.fails`), so that `./check.sh` is still a check for regressions. Each one
 * keeps the gate's own assertion, unchanged: the day it starts passing, vitest turns it red and
 * someone has to look at BLOCKERS.md. Nothing else in tests/gates or tests/golden may be marked
 * this way; known-failing.test.ts holds that line, and the reporter beside this file prints the
 * list and its count at the end of every run.
 *
 * A green run does not mean these gates pass. The gate table in PROGRESS.md says which do.
 */

export const KNOWN_FAILING = {
  /** The BLOCKERS.md section that records all five, with the rulings on them. */
  blockers: 'Gate 3 and gate 4: verified independently on 2026-11-26, both fail',
  /** What QA measured on simulator 0.6.0 with the frozen ruleset. */
  gate3Item2: 'brake tier 0.274% at most (Copper Quay), against 0.5%',
  gate3Item3: 'wheelbase at its 2.2 m minimum in all five winners',
  gate4Item2: {
    'copper-quay': '0 of 200 (0.0%)',
    'hollow-ridge': '166 of 200 (83.0%)',
    'long-reach': '64 of 200 (32.0%)',
  },
  /**
   * Gate 10 item 2, the instinct's solo lap within 1.5 % of the standard driver's: on Copper
   * Quay, QA's design legal-9 (recorded in its own BLOCKERS.md section, with the ruling to keep
   * it as an expected failure the way gates 3 and 4 are).
   */
  gate10: {
    blockers: "Gate 10: the instinct's solo pace on one independent design (2026-11-29)",
    soloTrack: 'copper-quay',
    soloDesign: 'legal-9',
    measured: '2.06% slower than the standard driver (trained network, 2026-11-29)',
  },
  /** Tests marked `it.fails`: two in gate 3, one per public track in gate 4, one in gate 10. */
  count: 6,
} as const;

export const KNOWN_FAILING_PREFIX = 'KNOWN FAILING';

/**
 * The title of a known-failing test: the gate item, what it asserts, where it is recorded (the
 * gate 3 and 4 section unless another is named).
 */
export function knownFailing(
  item: string,
  what: string,
  blockers: string = KNOWN_FAILING.blockers,
): string {
  return `${KNOWN_FAILING_PREFIX} (${item}; BLOCKERS.md, "${blockers}"): ${what}`;
}
