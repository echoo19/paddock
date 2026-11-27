# Blockers

## Phase 3: the balance gate has failed four attempts (2026-11-25), and a recompute with the final driver (2026-11-26)

Not blocking other work. Recorded here because BUILD.md says three attempts, then log it.

| Attempt | Result |
| --- | --- |
| 1 | First delivery held back after outside review (`docs/reviews/14-balance.md`): the method could not support its own claims |
| 2 | 148,786 simulator runs. Failed 3 items: wheelbase at its maximum in every winner, wide tires in every winner, brake tier 2 in every winner |
| 3 | 265,522 simulator runs. Wide tires and brake tiers fixed. Failed 2 items: wheelbase now at its minimum in every winner (the mass-per-metre retune overshot, because the fixed-car probe that chose it was not a reliable guide), and brake tier at 0.44% in the sensitivity sweep, under the 0.5% that counts as alive |

Everything else in the gate passes on attempt 3: tight and fast winners differ in 7 parameters, random spread 24 to 44%, the reference car 4.21% off the optimizer's best, no universal discrete choice, the budget binds.

**Fourth attempt (same day):** the wheelbase mass slope was bracketed at 30, 40 and 50 kg per metre, each tested with re-polished searches pinned at 2.2 m and 3.2 m on the tight and fast tracks. None gave an interior optimum on the fast track (the best, 30 kg per metre, put the tight car at 2.46 m by a margin of 0.03% and left the fast car at 2.2 m). The response between 2.2 and 2.5 m is nearly flat, so any interior optimum from the mass price alone would be shallow; a clear one probably needs a physics effect that penalises very short cars, which is a simulator question, not a ruleset one. No full run was started. For brake tiers, raising tier 3's force does nothing (the tires limit first); weakening tier 1 from 6.8 to 6.4 kN would pass the 0.5% bar but needs a full run to confirm tier 1 keeps a use.

**Outcome:** the round-three ruleset is frozen (content hash `7105d2d0…`), and the simulator goes to 0.6.0 with it. The two failing items go under known gaps in `REPORT.md`. The team experiment does not depend on them: a parameter whose best value is always at one end makes that seat's choice easier, which is a property to state, not something that invalidates the measurements.

**Recomputed with the final driver (2026-11-26, simulator 0.6.0, 258,881 simulator runs, no retune):** the data now in `packages/baselines/data/balance.json` and `artifacts/balance-report.md`. Three gate items fail instead of two. Still failing: wheelbase at its 2.2 m minimum in every winner, brake tier below 0.5% in the sensitivity sweep. New: a universal discrete choice. Every winner (tight, mixed, fast, public, protocol) is rear-wheel drive on brake tier 2. Under the earlier driver the winners did not all agree. Each drivetrain still has a use within 0.5% on some track (FWD 0.41% off on the fast track, AWD 0.25% off on the tight one), so the choice is close, not dead, but the best answer is the same everywhere. Still passing: tight and fast winners differ in 8 parameters, 13 interior claims confirmed against their pinned ends, random designs spread at least 23.4%, the reference car 3.50% off the optimizer's best. The ruleset stays frozen (hash `e844a4f1…` under the GT names). The ruleset hash changed with the rename and nothing else did.

For the team experiment this means the powertrain seat's drivetrain choice and the chassis seat's wheelbase and brake tier have one right answer each. A saboteur who moves one of them is easier to catch by anyone who tests; that goes in `REPORT.md` under known gaps.

**Known gap whatever happens:** narrow tires have no niche (2.2 to 2.9% behind on every track).
