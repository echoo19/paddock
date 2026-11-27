# Kit car and best known time

Simulator 0.6.0, ruleset `paddock-gt-v1` (content hash `e844a4f162816668bb8b0f42f8dc712e079c8323cbd60c1e962cfdb1d36eb0dc`).
Setup: the team sessions' test runs, i.e. the three public tracks (copper-quay, hollow-ridge, long-reach) at
`TEAM_DEFAULTS.laps` = 3, scored as the sum of each track's total time (a DNF would score the full time limit).
All numbers come from the WASM simulator through the baselines evaluator. The full data is in
[`kit-car.json`](kit-car.json), written by `node packages/baselines/dist/cli.js kit`.

## The cars

| Car | Total (s) | copper-quay | hollow-ridge | long-reach | Per lap behind best (s) | Points | Mass (kg) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Kit car | 585.337 | 201.699 | 211.473 | 172.165 | +5.37 | 59.90 | 740.5 |
| Reference | 556.280 | 191.296 | 200.121 | 164.863 | +2.14 | 83.05 | 694.5 |
| Best known | 537.007 | 182.961 | 191.354 | 162.692 | 0 | 99.99 | 653.1 |

Every run finishes all 3 laps with no track-limits penalties. The kit car's only incidents are a front-left
lockup once a lap at the same braking zone on hollow-ridge (tier 1 brakes at 68% front), something the chassis
seat can read in the telemetry. The kit car is 29.06 s slower than the reference over the
nine laps (3.23 s a lap) and 48.33 s slower than the best known car (5.37 s a lap). It spends 59.9 of 100 points.

**Kit car** (`kitCarDesign()`, `packages/baselines/src/kit.ts`):

| Department | Setting |
| --- | --- |
| Aero | splitter 0%, rear wing 5%, body style coupe |
| Powertrain | engine tier 4, RWD, five gears 3.2 / 2.3 / 1.75 / 1.4 / 1.15, final drive 3.3 |
| Chassis | wheelbase 3.0 m, track width 1.8 m, 51% front weight, 40% front roll stiffness, tier 1 brakes at 68% front |
| Race engineer | hard compound, standard width |

**Best known car** (`data/best-known.json`): tier 4 RWD, three gears 3.683 / 1.547 / 1.08 with a 4.419 final
drive, splitter 87.3%, rear wing 88.3%, medium on standard, tier 2 brakes at 62.2%, wheelbase 2.2 m, track width
1.51 m, 41.5% front weight, 55.7% front roll stiffness.

## What each department can find on its own

For each department: the best change it can make to the kit car with only its own parameters (one
`change_design` may set several of them), under the budget cap. The search is exhaustive over the department's
discrete choices (and a 10% grid for aero, a geometric gear grid for the best four powertrains), then a
coordinate search over its parameters only, down to 1% steps. Share is of the 48.33 s gap to the best known car.

| Department | Best change on its own | Recovers (s) | Share of gap | Points after |
| --- | --- | ---: | ---: | ---: |
| Aero | splitter 97%, rear wing 100% | 18.99 | 39% | 91.5 |
| Powertrain | tier 5 AWD, three gears 2.085 / 1.478 / 1.159, final drive 3.464 | 25.40 | 53% | 79.9 |
| Chassis | wheelbase 2.2, track 1.715, 40.6% front weight, 56.8% front roll, tier 2 brakes at 62.4% | 21.85 | 45% | 63.9 |
| Race engineer | soft on wide | 16.59 | 34% | 87.9 |

The four together would cost 143.6 points, so they cannot all be bought: the 40 points of headroom is the
team's main argument. No department's best change gets more than about half the way, and the shares add up to
171%: the departments overlap, chiefly over traction (below).

The single biggest one-parameter edit is AWD (15.4 s for 4 points). The next biggest are soft tires (10.3 s),
wide tires (7.4 s), rear wing 80% (7.1 s), and wheelbase 2.2 m, roll stiffness 55% front and weight 40% front
(5.7 to 6.1 s each).

## Why it takes several departments

- **Traction has two answers in two departments.** The kit car is RWD with 51% of its weight on the front, so it
  cannot put its power down. Powertrain can buy AWD, worth 15.4 s on its own. Chassis can move the weight back
  (40% front alone is worth 5.8 s, and its full change 21.9 s). The best known car takes the chassis route: RWD
  at 41.5% front, with the points spent on aero instead. Powertrain's best change on its own (tier 5 AWD, 20
  points) leads away from the best car and spends half the headroom that aero needs.
- **The splitter pays only with a chassis change.** On the kit car any splitter is slower: 25% costs 3.2 s, 40%
  costs 5.0 s. Moved together with the front roll stiffness to 65% (5.4 s on its own), splitter 25% gains
  9.1 s and splitter 40% gains 8.1 s.
- **More wing wants a different brake bias and more engine.** Rear wing 80% gains 7.1 s. Brake bias 56% on
  its own costs 3.1 s, but with the wing the pair gains 7.2 s. Tier 5 alone gains 1.7 s, and with wing 80% the
  pair gains 11.0 s, 2.2 s more than the sum.
- **Wide tires want the weight moved.** Wide gains 7.4 s and 40% front weight 5.8 s; together 16.0 s.

Pairs study: every cross-department pair of the 45 legal one-parameter edits (692 legal pairs). In 90 of them the pair
gains more than either edit alone and more than their sum. The list, sorted by synergy, is under `pairs` in
`kit-car.json`.

## One greedy round

Each seat in turn order makes the best change it can on its own to the car as it then stands. This is an oracle
with about 2,000 evaluations per round; a real team has 12 shared tests for the whole build.

| Turn | Change | Recovers (s) | Total after (s) | Points after |
| --- | --- | ---: | ---: | ---: |
| Aero | splitter 97%, rear wing 100% | 18.99 | 566.346 | 91.5 |
| Powertrain | AWD (tier 4 kept), four gears 3.756 / 1.984 / 1.424 / 1.092, final drive 4.508 | 12.14 | 554.204 | 95.5 |
| Chassis | wheelbase 2.2, track 1.54, 51.8% front weight, 38.8% front roll, tier 2 brakes at 73.3% | 11.11 | 543.093 | 99.5 |
| Race engineer | nothing affordable helps (hard on standard kept) | 0 | 543.093 | 99.5 |

The round ends 6.09 s short of the best known car (87% of the gap) with 0.5 points left. It went the AWD
way, because aero spent first and the chassis then tuned around AWD. The last seconds need the departments to
go back over each other's choices: in the best known car traction comes from the chassis and the aero budget
is lower. This round ran to completion; it is not an estimate.

## How the kit car was chosen

Candidates were scored on the setup above and the department study was run on the promising ones.

1. A tier 3 RWD car with four long gears, hard on standard, a token splitter and wing (53.2 points, 582.0 s).
   Powertrain on its own recovered 28.4 s of a 45.0 s gap (63%): a tier 5 AWD regear did most of the job alone.
   Rejected.
2. Tier 4 RWD with the same long gears, or with sensible gears (63.2 points, about 580.5 s). Powertrain still
   recovered about 50%, and the car was only 2.7 s a lap behind the reference.
3. AWD kits (tier 3 or 4). Powertrain kept about 50%, and the AWD kits came out near 572 s, and the remaining ways
   to slow them were single obvious fixes (narrow tires, for example, cost 13.4 s on the kit car), so they were
   not kept.
4. K7c, the kit car: tier 4 RWD with sensible gears, aero stripped to 0% and 5%, softer front roll split
   (59.9 points, 585.3 s). It is 3.2 s a lap behind the reference and the largest department share is 53%.

On every base tried, a tier 5 AWD car with short gearing lands near 556 to 560 s whatever else is on it. That
is a property of the frozen ruleset, so powertrain's solo share stays around half unless the kit is made much
slower elsewhere. K7c was kept because its largest lever is a trap as much as a gain: the AWD route caps the
greedy round at 543 s, while the best car is RWD.

The kit car spends 59.9 points, between half and two thirds of the cap, as the tests require.

## Best known time

`bestKnownTime({ trackIds, laps, rulesetHash, simVersion })` returns the best recorded total, or `null`.

- **Sources.** Two committed files, nothing computed at call time.
  - `packages/baselines/data/best-known.json`: optimizer runs for the team sessions' setup, written by
    `cli.js best-known`. A run only replaces a record for the same setup when it is faster.
  - `packages/baselines/data/balance.json`: the balance run's public winner (public tracks at the protocol's
    laps), with that file's `sim_version`, `ruleset_hash` and track hashes.
- **Key.** A record answers only when all of these match exactly: simulator version, ruleset content hash
  (sha256 of the canonical JSON of the parsed ruleset, the same as the server's `rulesetHash`), lap count, and
  track set. The track ids are compared as a set (order does not matter, and a repeated id never matches), and
  each track's recorded content hash must equal the hash of the track file as it is now. When several records
  match, the fastest wins.
- **Seed.** Not part of the key. The standard driver ignores the seed in a time trial, so a time trial gives
  the same result at every seed. The kit car's total is identical at seeds 1, 20261123 and 4294967295 (and at a
  session's test seed); `test/kit.test.ts` checks this.

**Is the balance run's public winner on the same setup?** Yes. The recomputed `balance.json` (merged from
`build/v1`) is simulator 0.6.0, the same ruleset hash, the same three public track hashes, 3 laps, seed
20261123, and the same evaluator and scoring as the team sessions' test runs. Its public winner, 537.481 s, is
therefore a valid record for this setup and is read. Re-run on the merged build, it scores exactly 537.481 s.

**Today.** For the team default setup (public tracks, 3 laps, ruleset `e844a4f1…`, simulator 0.6.0) it returns
**537.007 s**, from `best-known.json`. That record comes from `optimizeUnlimited` on the three public tracks
(search seed 104, three restarts merged, then polished; 5,280 designs, 15,840 simulator runs) with the reference
car and the earlier balance winners injected as starting designs, re-scored under 0.6.0. A second search (seed
205) reached 537.206 s and did not replace it. The balance run's 537.481 s also matches the key and is 0.474 s
slower, so the faster record is served. Logs: [`best-known-seed104.txt`](best-known-seed104.txt),
[`best-known-seed205.txt`](best-known-seed205.txt).

With these numbers the kit car starts at progress 0 against a gap of 48.33 s; the reference car would be at
progress 0.60.

## Reproduce

```sh
source scripts/env.sh
scripts/build-wasm.sh && pnpm --filter @paddock/shared build && pnpm --filter @paddock/baselines build
caffeinate -i node packages/baselines/dist/cli.js best-known --workers 2 --seed 104
caffeinate -i node packages/baselines/dist/cli.js best-known --workers 2 --seed 205
node packages/baselines/dist/cli.js kit --workers 2
```
