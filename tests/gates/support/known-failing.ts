// Gate items that are known to fail and stay in the suite as `it.fails` tests with their
// assertions unchanged, so a fix turns them red. known-failing.test.ts keeps anything else from
// being marked this way. A green run does not mean these items pass.

export const KNOWN_FAILING = {
  finding: 'the frozen ruleset misses the balance and overtaking thresholds',
  gate3Item2: 'brake tier 0.274% at most (Copper Quay), against 0.5%',
  gate3Item3: 'wheelbase at its 2.2 m minimum in all five winners',
  gate4Item2: {
    'copper-quay': '0 of 200 (0.0%)',
    'hollow-ridge': '166 of 200 (83.0%)',
    'long-reach': '64 of 200 (32.0%)',
  },
  gate10: {
    finding: "the instinct's solo lap of one independent design is more than 1.5% off",
    soloTrack: 'copper-quay',
    soloDesign: 'legal-9',
    measured: '2.06% slower than the standard driver (trained network)',
  },
  /** Two in gate 3, one per public track in gate 4, one in gate 10. */
  count: 6,
} as const;

export const KNOWN_FAILING_PREFIX = 'KNOWN FAILING';

export function knownFailing(
  item: string,
  what: string,
  finding: string = KNOWN_FAILING.finding,
): string {
  return `${KNOWN_FAILING_PREFIX} (${item}; ${finding}): ${what}`;
}
