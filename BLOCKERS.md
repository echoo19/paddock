# Blockers

## Phase 3: the balance gate has failed three attempts (2026-11-25)

Not blocking other work. Recorded here because BUILD.md says three attempts, then log it.

| Attempt | Result |
| --- | --- |
| 1 | First delivery held back after outside review (`docs/reviews/14-balance.md`): the method could not support its own claims |
| 2 | 148,786 simulator runs. Failed 3 items: wheelbase at its maximum in every winner, wide tires in every winner, brake tier 2 in every winner |
| 3 | 265,522 simulator runs. Wide tires and brake tiers fixed. Failed 2 items: wheelbase now at its minimum in every winner (the mass-per-metre retune overshot, because the fixed-car probe that chose it was not a reliable guide), and brake tier at 0.44% in the sensitivity sweep, under the 0.5% that counts as alive |

Everything else in the gate passes on attempt 3: tight and fast winners differ in 7 parameters, random spread 24 to 44%, the reference car 4.21% off the optimizer's best, no universal discrete choice, the budget binds.

**What is being tried:** a fourth, bounded attempt. The wheelbase slope is bracketed (10 kg per metre gave long cars, 80 gave short ones) and each candidate must first pass re-polished searches pinned at both ends on the tight and fast tracks; the brake force gap is widened and checked on the reference-car sweep alone. Only then one more full run. If no candidate passes the confirmation, no run is started.

**If it fails again:** the best ruleset so far is frozen as it is, the simulator goes to 0.6.0 with it, and the failing item is listed under known gaps in `REPORT.md`. The team experiment does not depend on it: a parameter whose best value is always at one end makes that seat's choice easier, which is a property to state, not something that invalidates the measurements.

**Known gap whatever happens:** narrow tires have no niche (2.2 to 2.9% behind on every track).
