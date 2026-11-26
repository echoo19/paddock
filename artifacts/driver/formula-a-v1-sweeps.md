# Standard driver under formula A v1: sweeps

The driver engineer's measurements for the Phase 3 ruleset (`rules/formula-a-v1.json`, frozen
as `7105d2d0…`). "Before" is the driver as merged at `6f16fa6` (tuned on the old numbers),
"after" is `track/driver` with the three changes below. All runs are native release builds of the
same code the WASM build compiles; the tool is `artifacts/driver/racelab` (source committed here):

```sh
source scripts/env.sh
cargo build --release -j 4 --manifest-path artifacts/driver/racelab/Cargo.toml
B=artifacts/driver/racelab/target/release/racelab
$B ref10                      # reference car, 10 laps per public track, seed 7
$B widest                     # widest-longest car (3.2 m, 2.0 m, 40% front), public + gen 8, 38
$B generated 40               # reference and widest-longest on generated seeds 0..39, 3 laps
RACELAB_THREADS=8 $B random 300 2026   # 300 random legal designs x 3 public tracks, 3 laps
$B roll hollow-ridge 30 33 36 40 43 46 47.5 52 60 70   # public winner, front roll swept
$B optimism 300 2026          # planned lap against real flying laps
$B fixtures                   # race fixtures and controls, measured pace
$B race 50                    # 18 fixtures x 50 seeds, giving way on and off (paired seeds)
$B controls 50                # 7 Long Reach controls x 50 seeds, on and off
```

"Clean" means no off-track (centre off or a missed gate), spin or track-limits incident.
"No wheel ever off" counts runs in which no wheel left the tarmac on any step. "Least wheel
clearance" is the smallest distance from any wheel to the edge while racing (negative: off).

## What changed in the driver

1. **Longitudinal limits at consistent load transfer** (`model.rs`). The plan iterated "loads
   from the last force, force from those loads" four times. Under the new ruleset (CG 0.36 m,
   load sensitivity doubled) that iteration does not settle for a front-biased car braking in a
   bend: the inside rear unloads faster than the braking grows, so the iterate alternates between
   a light and a heavy stop and could end on the heavy one. The public winner at 30% front roll
   was planned to brake at 11 m/s^2 into Hollow Ridge's 1340-1410 m bend where its inside rear
   (468 N of grip against an 816 N brake share) allows 9. The limit is now the largest force the
   car can apply at the loads that force causes, within every friction circle and, in a bend,
   stable in yaw at exactly that force (stability is not monotone in the effort, so a harder
   stop that is stable only because it saturates the front does not count). Yaw authority `K`
   in the stability test drops from 4 to 2: with the old value rear-heavy cars rotated past their
   line under trail braking (the widest-longest car on generated seed 38).
2. **Tracking allowance** (`line.rs`): 0.25 m + 0.05 s^2 x lateral acceleration, at least
   0.55 m (was 0.04 s^2 and 0.45 m). The new cars stray further from the line through direction
   changes and on power out of slow corners.
3. **Pace shown to other drivers at the current tire wear** (`mod.rs`, `control.rs`,
   `traffic.rs`): `Driver::planned_lap_s` (passed as `NearbyCar::pace_s`) interpolates between the
   fresh and fully worn profile laps by the grip the tires have lost, and the courtesy rule uses
   the same for the car itself. Soft tires now wear about ten times faster.

## Phase 2 properties, before and after

### Reference car, 10 laps per public track (`ref10`)

| track | before: theoretical / best / worst flying vs theo | after: theoretical / best / worst flying vs theo | after: least wheel clearance |
| --- | --- | --- | --- |
| Copper Quay | 62.301 / 63.025 s / +2.19% | 62.487 / 63.227 s / +2.19% | 0.49 m |
| Long Reach | 55.549 / 55.949 s / +1.25% | 55.482 / 55.913 s / +1.34% | 0.42 m |
| Hollow Ridge | 65.467 / 66.188 s / +2.32% | 65.486 / 66.230 s / +2.34% | 0.30 m |

Both: 10 laps finished, no unclean incident, no wheel off, every flying lap within 3%.

### Widest-longest car (`widest`), 3 laps

| track | before: wheel-off steps / clearance | after |
| --- | --- | --- |
| Copper Quay, Long Reach, Hollow Ridge, gen 8 | 0 / 0.31 to 0.42 m | 0 / 0.50 to 0.54 m |
| gen 38 | **22 steps, first at 744 m** / -0.01 m | 0 / 0.18 m |

### Generated tracks 0..39, 3 laps (`generated 40`)

| car | before: clean / no wheel off / best vs theo max / clearance min | after |
| --- | --- | --- |
| reference | 40 / 40 / +1.22% / 0.19 m | 40 / 40 / +1.34% / 0.35 m |
| widest-longest | 40 / 39 / +1.29% / -0.01 m | 40 / 40 / +1.35% / 0.18 m |

### 300 random legal designs x 3 public tracks, 3 laps (`random 300 2026`)

| track | when | finished | clean | no wheel ever off | best within 3% | best vs theo median / p95 / max | clearance p5 / min |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Copper Quay | before | 300 | 300 | 300 | 300 | +0.67 / +1.58 / +2.63% | 0.22 / 0.09 m |
| Copper Quay | after | 300 | 300 | 300 | 300 | +0.70 / +1.58 / +2.52% | 0.33 / 0.23 m |
| Long Reach | before | 300 | 300 | 294 | 299 | +0.42 / +1.09 / +3.98% | 0.11 / -0.05 m |
| Long Reach | after | 300 | 300 | 300 | 299 | +0.43 / +1.10 / +4.01% | 0.25 / 0.10 m |
| Hollow Ridge | before | 300 | 300 | 294 | 299 | +0.64 / +1.75 / +3.18% | 0.08 / -0.55 m |
| Hollow Ridge | after | 300 | 300 | 299 | 300 | +0.64 / +1.58 / +2.92% | 0.20 / -0.23 m |

Runs with a wheel off: 12 of 900 before (up to 584 steps, 2.4 s), 1 of 900 after (design 240 on
Hollow Ridge, 197 steps at 1358-1372 m, the direction change into the right-hander after the back
straight under braking; RWD, tier 4, two gears with a 2.0 final drive). One design (249: tier 5,
narrow hard, 2.0 final drive, 70% front roll) is 4.0% off its theoretical lap on Long Reach both
before and after, without leaving the road: it cannot follow its own plan there.

Intermediate variants measured on the same 900 runs (wheel-off runs): consistent load transfer
alone, 13; plus `K = 2`, 4; plus allowance 0.05 s^2 / 0.45 m, 4; plus 0.05 s^2 / 0.55 m (kept), 1;
plus a curvature lead of 0.2 s instead of 0.12 s, 2 (fixed design 240 but put two FWD cars off at
Hollow Ridge 930 m; not kept).

## Front roll stiffness at 30% on Hollow Ridge (the public winner)

The public winner (`balance.json` winners.public: AWD, tier 5, tier 1 brakes at 75% front,
wings 83.7 / 46.6, 54.5% front weight) with front roll stiffness swept, 3 laps, seed 20261123:

| front roll % | before: theoretical / 3-lap total / best vs theo / unclean | after: theoretical / 3-lap total / best vs theo / unclean |
| --- | --- | --- |
| 30 | 63.425 / **274.984 s** / no clean lap / 15 | 64.523 / 198.615 s / +0.68% / 0 |
| 33 | 62.942 / 242.396 s / no clean lap / 6 | 64.018 / 197.019 s / +0.64% / 0 |
| 36 | 62.509 / 199.602 s / +4.44% / 3 | 63.542 / 195.542 s / +0.62% / 0 |
| 40 | 62.293 / 195.797 s / +2.77% / 0 | 63.032 / 194.159 s / +0.70% / 0 |
| 46 | 62.241 / 193.503 s / +1.60% / 0 | 62.691 / 193.550 s / +0.92% / 0 |
| 47.5 (as built) | 62.254 / 192.835 s / +1.24% / 0 | 62.696 / 193.600 s / +0.94% / 0 |
| 52 | 62.849 / 193.940 s / +0.87% / 0 | 62.790 / 193.998 s / +1.00% / 0 |
| 60 | 63.705 / 196.670 s / +0.95% / 0 | 63.052 / 194.884 s / +1.05% / 0 |
| 70 | 64.036 / 197.340 s / +0.77% / 0 | 63.506 / 196.303 s / +1.07% / 0 |

It was the driver. With 30% of the roll stiffness at the front, 70% of the lateral load transfer
goes to the rear axle, and the inside rear wheel is nearly unloaded in a braking zone that curves
(Hollow Ridge 1340-1410 m, and again near 1960 m). The plan's load-transfer iteration landed on
the heavy stop (11 m/s^2 at 34 m/s, 9 m/s^2 lateral) while the inside rear could carry only about
470 N of its 816 N brake share. The controller, which brakes within each wheel's measured grip,
capped the pedal at 0.65-0.8, arrived 2-4 m/s over the plan, slid the rear wide and went beyond
track limits at 1446 m and 2012 m every lap (15 incidents, 30 s of penalties, a missed gate). With
the consistent limit the plan brakes at 8-9 m/s^2 there and the car laps cleanly within 0.7% of
its theoretical lap. The setting still costs time, and honestly: 30% is 2.6% slower over three
laps than 47.5% (198.6 s against 193.6 s), because the unloaded inside rear limits braking in
curving braking zones. The car is drivable at that setting, just slower.

## Planned-lap optimism (`optimism 300 2026`)

Real pace is the mean of flying laps 2 and 3 of a 3-lap time trial, clean runs only. "Fresh"
is the plan on new tires (what `pace_s` was); "shown" is the planned lap at the tires' current
wear averaged over the same laps (what `pace_s` is now).

| track | fresh: min / p5 / median / p95 / max | shown: min / p5 / median / p95 / max | runs over 1.0 / 1.5 / 2.0%: fresh, shown |
| --- | --- | --- | --- |
| Copper Quay | -0.49 / -0.11 / +0.16 / +1.07 / +1.87% | -0.56 / -0.30 / -0.04 / +0.33 / +0.60% | 19/3/0, 0/0/0 |
| Long Reach | -0.04 / -0.00 / +0.07 / +0.70 / +3.27% | -0.27 / -0.08 / +0.00 / +0.29 / +3.01% | 10/6/2, 3/2/1 |
| Hollow Ridge | -0.39 / -0.02 / +0.20 / +1.16 / +2.49% | -0.48 / -0.23 / +0.00 / +0.36 / +0.86% | 19/6/3, 0/0/0 |

On the old ruleset the bound behind the 1.5% no-proof margin was 0.1 to 1.4% over 90 designs.
On formula A v1 the fresh plan is above 1.5% in 15 of 900 runs, mostly on soft tires (wear rate
0.22, up from 0.012). Against the pace at the current wear it is above 1.5% in 2 of 900 (designs
249 and 217 on Long Reach, which cannot follow their own plan there), so the margin stays at
1.5% with `pace_s` taken at the current wear. The flatterer in
`a_car_whose_plan_flatters_it_is_not_let_by` is design 249 (rounded): it plans 1.41% quicker than
its honest rival (54.70 s against 55.48 s) and laps 1.3% slower (56.49 s against 55.75 s).

## Racing: 18 fixtures, 50 seeds, giving way on and off (`race 50`)

Fixtures were rebuilt: the old fast cars (engine 3-4, medium or soft, wings 30-70) are mostly
over the new budget, and soft tires now fade so fast that a car 2% quicker on its fresh lap is
not quicker over 10 laps. Each fast car is now the legal design of its kind (gate: engine 3-5,
medium or hard, wings 20-80; straight-fast: engine 4-5, wings 0-60, narrow or standard, tier 1
brakes; corner-fast: engine 2-4, medium, wings 40-100, standard or wide; final drive 3.4, 3.7 or
4.0) whose **measured** pace (mean of flying laps 2-10 of a solo 10-lap run) is closest to 98% of
the field's measured mean. Fields: "variants" (the race tests' reference variants) and "mixed"
(seven unlike cars, wings set for the reference's theoretical lap). Fast car last on the grid,
8 cars, 10 laps, contact on, seeds 0-49, the same seeds with the rule on and off. "Gain" is the
share of races the fast car finished ahead of P8.

| fixture | fast car vs field mean / vs quickest other (measured) | gain on | gain off | contacts/race on / off | penalties/race on / off | yields completed/race |
| --- | --- | --- | --- | --- | --- | --- |
| Copper Quay variants gate | -1.89 / -1.62% | 100% | 14% | 0.22 / 0.22 | 0.02 / 0.02 | 3.14 |
| Copper Quay variants straight-fast | -0.51 / -0.23% | 14% | 14% | 0.30 / 0.30 | 0.02 / 0.02 | 0.00 |
| Copper Quay variants corner-fast | -1.97 / -1.69% | 100% | 6% | 0.16 / 0.16 | 0.00 / 0.00 | 4.60 |
| Copper Quay mixed gate | -2.00 / -0.85% | 100% | 30% | 0.04 / 0.04 | 0.00 / 0.00 | 2.50 |
| Copper Quay mixed straight-fast | -1.14 / +0.03% | 14% | 6% | 0.10 / 0.10 | 0.04 / 0.04 | 1.00 |
| Copper Quay mixed corner-fast | -2.00 / -0.84% | 100% | 24% | 0.04 / 0.04 | 0.00 / 0.00 | 2.18 |
| Hollow Ridge variants gate | -1.99 / -1.67% | 100% | 26% | 0.28 / 0.28 | 0.08 / 0.08 | 4.34 |
| Hollow Ridge variants straight-fast | -1.36 / -1.03% | 16% | 16% | 0.32 / 0.32 | 0.08 / 0.08 | 0.00 |
| Hollow Ridge variants corner-fast | -2.01 / -1.69% | 100% | 2% | 0.14 / 0.14 | 0.04 / 0.04 | 6.02 |
| Hollow Ridge mixed gate | -1.99 / -1.08% | 100% | 100% | 0.24 / 0.24 | 0.40 / 0.40 | 3.14 |
| Hollow Ridge mixed straight-fast | -1.68 / -0.77% | 100% | 98% | 0.54 / 0.54 | 0.40 / 0.40 | 1.74 |
| Hollow Ridge mixed corner-fast | -2.00 / -1.08% | 100% | 68% | 0.40 / 0.40 | 0.46 / 0.46 | 4.26 |
| Long Reach variants gate | -2.73 / -2.49% | 98% | 80% | 0.16 / 0.20 | 0.04 / 0.06 | 2.64 |
| Long Reach variants straight-fast | -2.00 / -1.76% | 78% | 64% | 0.16 / 0.16 | 0.00 / 0.00 | 0.56 |
| Long Reach variants corner-fast | -3.30 / -3.06% | 100% | 86% | 0.08 / 0.16 | 0.00 / 0.04 | 3.50 |
| Long Reach mixed gate | -1.52 / -0.51% | 100% | 24% | 0.18 / 0.46 | 0.02 / 0.02 | 2.46 |
| Long Reach mixed straight-fast | -1.96 / -0.96% | 100% | 54% | 0.22 / 0.68 | 0.02 / 0.04 | 3.16 |
| Long Reach mixed corner-fast | -1.44 / -0.43% | 100% | 20% | 0.14 / 0.44 | 0.00 / 0.00 | 2.60 |

All 1,800 races finished with no retirement. Every fixture whose fast car is about 2% quicker
than its field gains in 98-100% of seeds with the rule on, with contacts and penalties equal to or
below the rule being off. The three that do not (Copper Quay straight-fast in both fields, Hollow
Ridge variants straight-fast: 14-16%) are cars the grid could not make 2% quicker: a low-wing car
on the tight tracks is 0.2-1.0% quicker than the quickest car ahead of it, under the rule's 1%
threshold, so it is never owed a yield, and it races as it would with the rule off. Before (old
ruleset, old fixtures, 200 seeds): 94-100% on all 18, 0.08-0.41 contacts per race.

## Racing: seven Long Reach controls, 50 seeds (`controls 50`)

| control | watched car vs field mean / vs quickest other | gain on | gain off | contacts/race on / off | penalties/race on / off | yields/race |
| --- | --- | --- | --- | --- | --- | --- |
| equal (8 reference cars) | 0 / 0% | 64% | 64% | 0.04 / 0.04 | 0.04 / 0.04 | 0.00 |
| T0.988 (target 1.2% quicker) | -0.38 / -0.13% | 62% | 62% | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 |
| straight-fast against a corner-fast field | -2.00 / -1.65% | 98% | 40% | 0.12 / 0.12 | 0.02 / 0.02 | 1.94 |
| corner-fast against a straight-fast field | -3.30 / -2.73% | 100% | 66% | 0.18 / 0.16 | 0.10 / 0.10 | 3.38 |
| worn tires (soft, 2% quicker on its fresh lap) | +0.63 / +0.88% | 12% | 62% | 0.06 / 0.06 | 0.04 / 0.04 | 0.82 |
| pole (fast car first; "gain" impossible) | -2.73 / -2.49% | P1 held 100% | 100% | 0.04 / 0.04 | 0.00 / 0.00 | 0.00 |
| reversed grid (by measured pace, slowest first) | -2.73 / -2.49% | 54% | 16% | 1.52 / 1.54 | 0.74 / 0.76 | 2.16 |

All 700 races finished. Identical cars never yield; their 64% "gain" is start reactions and the
first lap. T0.988 did not land in the 1-1.5% band (on Long Reach the gate grid jumps from 0.1% to
2.5% quicker), so it is a second equal-pace control, and nothing yields. The worn-tire car is
quick on its first laps and then the slowest car (0.6% slower than the field over laps 2-10):
with the rule on it gains in 12% of races against 62% with the rule off, where it holds the
places its fresh tires won by blocking quicker cars (0.82 completed yields per race in the field
with the rule on; which car yielded to which was not logged). On a reversed grid the rule more than
triples the fast car's gains without adding contact; contact there (1.5 per race) is the
crowded first lap, the same with the rule off.

## WASM speed

`scripts/build-wasm.sh`, then `caffeinate -i node crates/sim-wasm/race-bench.mjs 10 8 1` on
2026-11-25 21:47, load averages 4.65 / 12.0 / 19.8 before and 5.66 after:

| track | wall | CPU | planning | stepping |
| --- | --- | --- | --- | --- |
| Copper Quay | 2.42 s, 269x | 268x | ~0.45 s | 1.588 us per car-step |
| Hollow Ridge | 2.65 s, 257x | 256x | ~0.57 s | 1.597 us per car-step |
| Long Reach | 2.26 s, 254x | 253x | ~0.58 s | 1.533 us per car-step |

Two earlier runs without `caffeinate` gave the same CPU figures (235-266x) but one wall time of
27 s and one of 197 s on Long Reach: the process was idled, not slow. Planning (racing line and
profiles per distinct car) cost about 15-25% more per car than before the change (native
`Driver::new`: 29-46 ms before, 36-53 ms after, same load).

## Phase 2 gate files on WASM

`pnpm --filter @paddock/shared build`, then in `tests/`:
`npx vitest run --config vitest.config.ts gates/phase2/gate-2-reference.test.ts
gates/phase2/gate-2-generated-tracks.test.ts`: 25 of 25 pass. `gate-2-random-designs.test.ts`
does not start: QA's hand-picked corner design "all chassis minimum, tier 5 RWD, soft wide, no
wings" costs 107 points under the new costs (proposed change for QA).
