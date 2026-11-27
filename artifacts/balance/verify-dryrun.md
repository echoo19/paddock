# Phase 3 gate, verified independently

simulator (loaded WASM): 0.6.0; data says 0.5.1
ruleset content hash: 7105d2d0f683be2346f4f9584e39ebc2c582b8c01aaba55666b88de62a76073c
data ruleset hash:    7105d2d0f683be2346f4f9584e39ebc2c582b8c01aaba55666b88de62a76073c
protocol: 3 laps, seed 20261123; data: 3 laps, seed 20261123

## Winners re-derived from the candidate pool

| Objective | Best candidate in pool | Time (s) | Stored winner | Stored time (s) | Agree |
| --- | --- | --- | --- | --- | --- |
| tight | tight polished | 181.077 | tight polished | 181.077 | yes |
| mixed | width wide on mixed | 190.600 | width wide on mixed | 190.600 | yes |
| fast | fast polished | 156.623 | fast polished | 156.623 | yes |
| public | public pinned track_width=min | 535.936 | public pinned track_width=min | 535.936 | yes |
| protocol | protocol polished | 1252.468 | protocol polished | 1252.468 | yes |
(89 candidates, 9 settle rounds)

## 1. Tight and fast winners differ in at least 3 parameters

| Parameter | Tight | Fast | Differs |
| --- | --- | --- | --- |
| wheelbase | 2.2 | 2.2 | no |
| track_width | 1.596 | 1.501 | yes |
| weight_distribution | 40.3 | 40 | no |
| roll_stiffness | 60.4 | 56.1 | yes |
| engine_tier | 4 | 5 | yes |
| drivetrain | RWD | RWD | no |
| gearing | 4g 16.54/16.39/7.50/5.38 | 4g 9.31/5.54/4.31/3.63 | yes |
| front_wing | 57.6 | 55.8 | no |
| rear_wing | 51.9 | 62.2 | yes |
| tire_compound | medium | hard | yes |
| tire_width | wide | standard | yes |
| brake_tier | 2 | 2 | no |
| brake_bias | 59 | 59.2 | no |

7 differ (track_width, roll_stiffness, engine_tier, gearing, rear_wing, tire_compound, tire_width). PASS

## 3. No parameter at the same bound in every winner (5% of range)

| Parameter | tight | mixed | fast | public | protocol | Same bound in all | Universal choice |
| --- | --- | --- | --- | --- | --- | --- | --- |
| wheelbase | 2.2 [min] | 2.2 [min] | 2.2 [min] | 2.2 [min] | 2.205 [min] | YES | no |
| track_width | 1.596 | 1.516 [min] | 1.501 [min] | 1.5 [min] | 1.52 [min] | no | no |
| weight_distribution | 40.3 [min] | 40 [min] | 40 [min] | 54.5 | 40.9 [min] | no | no |
| roll_stiffness | 60.4 | 65.4 | 56.1 | 47.5 | 59.4 | no | no |
| engine_tier | 4 | 4 | 5 [max] | 5 [max] | 4 | no | no |
| drivetrain | RWD | RWD | RWD | AWD | RWD | no | no |
| gearing | 4g 16.54/16.39/7.50/5.38 | 3g 15.09/7.01/4.99 | 4g 9.31/5.54/4.31/3.63 | 3g 7.07/5.31/4.20 | 3g 16.28/6.84/4.77 | no | no |
| front_wing | 57.6 | 83.8 | 55.8 | 83.7 | 87.3 | no | no |
| rear_wing | 51.9 | 74.6 | 62.2 | 46.6 | 88.3 | no | no |
| tire_compound | medium | hard [max] | hard [max] | hard [max] | medium | no | no |
| tire_width | wide [max] | wide [max] | standard | standard | standard | no | no |
| brake_tier | 2 | 2 | 2 | 1 [min] | 2 | no | no |
| brake_bias | 59 | 58.1 | 59.2 | 75 [max] | 60.1 | no | no |

At the same bound everywhere: wheelbase (min). FAIL
Universal discrete choice: none.

Endpoint test (interior winner against the same car pinned at the bound and re-polished):

| Parameter | Bound | Winner | Winner (s) | Pinned (s) | Interior wins by (s) |
| --- | --- | --- | --- | --- | --- |
| wheelbase | max (3.2) | tight at 2.2 | 181.077 | 183.925 | 2.848 |
| wheelbase | max (3.2) | fast at 2.2 | 156.623 | 159.953 | 3.330 |
| track_width | min (1.5) | tight at 1.596 | 181.077 | 181.189 | 0.112 |
| track_width | max (2) | tight at 1.596 | 181.077 | 181.635 | 0.558 |
| track_width | max (2) | fast at 1.501 | 156.623 | 157.954 | 1.331 |
| weight_distribution | min (40) | public at 54.5 | 535.936 | 540.722 | 4.786 |
| weight_distribution | max (60) | mixed at 40 | 190.600 | 194.877 | 4.277 |
| roll_stiffness | min (30) | mixed at 65.4 | 190.600 | 192.920 | 2.320 |
| roll_stiffness | max (70) | fast at 56.1 | 156.623 | 157.225 | 0.602 |
| front_wing | min (0) | mixed at 83.8 | 190.600 | 196.276 | 5.676 |
| front_wing | max (100) | fast at 55.8 | 156.623 | 160.031 | 3.408 |
| rear_wing | min (0) | mixed at 74.6 | 190.600 | 195.977 | 5.377 |
| rear_wing | max (100) | tight at 51.9 | 181.077 | 182.024 | 0.947 |
| brake_bias | min (50) | fast at 59.2 | 156.623 | 158.192 | 1.569 |
| brake_bias | max (75) | mixed at 58.1 | 190.600 | 192.245 | 1.645 |

## 2. Every parameter changes lap time by at least 0.5% on at least one public track

| Sweep | copper-quay | hollow-ridge | long-reach | Largest | Recomputed matches stored |
| --- | --- | --- | --- | --- | --- |
| wheelbase | 0.73% | 0.68% | 0.94% | 0.94% | yes |
| track_width | 0.43% | 0.72% | 0.92% | 0.92% | yes |
| weight_distribution | 4.81% | 4.43% | 3.46% | 4.81% | yes |
| roll_stiffness | 2.48% | 2.36% | 1.47% | 2.48% | yes |
| engine_tier | 4.92% | 8.10% | 17.54% | 17.54% | yes |
| drivetrain | 8.85% | 9.06% | 8.07% | 9.06% | yes |
| gearing: count | 7.28% | 6.24% | 4.40% | 7.28% | yes |
| gearing: ratio scale | 18.94% | 38.30% | 84.83% | 84.83% | yes |
| front_wing | 0.51% | 1.22% | 1.63% | 1.63% | yes |
| rear_wing | 2.76% | 2.85% | 2.50% | 2.85% | yes |
| tire_compound | 2.19% | 1.85% | 0.99% | 2.19% | yes |
| tire_width | 4.95% | 4.27% | 1.59% | 4.95% | yes |
| brake_tier | 0.44% | 0.34% | 0.23% | 0.44% | yes |
| brake_bias | 1.43% | 1.11% | 0.87% | 1.43% | yes |

Below 0.5%: brake_tier (0.44%). FAIL

## 4a. Random valid designs spread at least 8% in lap time

| Track | P5 (s) | Median (s) | P95 (s) | Spread recomputed | Stored |
| --- | --- | --- | --- | --- | --- |
| copper-quay | 191.535 | 202.252 | 239.669 | 23.80% | 23.80% |
| hollow-ridge | 204.041 | 216.233 | 278.814 | 34.58% | 34.58% |
| long-reach | 170.136 | 187.592 | 251.994 | 43.64% | 43.64% |

1000 designs, 0 DNF runs. Smallest spread 23.80%. PASS

## 4b. Reference within 5% of the optimizer best (public total)

reference 558.496 s, best in pool 535.936 s, gap 4.21%. PASS

## 5. artifacts/balance-report.md written with these numbers

report names simulator 0.5.1, the ruleset hash and has a gate summary: PASS

## Re-simulation with the loaded WASM, no cache

| Winner | Stored protocol total (s) | Re-simulated (s) | Same |
| --- | --- | --- | --- |
| tight | 1278.428 | 1283.174 | NO |
| mixed | 1257.350 | 1262.078 | NO |
| fast | 1260.666 | 1263.443 | NO |
| public | 1258.106 | 1260.121 | NO |
| protocol | 1252.468 | 1254.235 | NO |

Brake tier sweep of the reference, re-simulated (3 laps, scored s):

| Tier | copper-quay | hollow-ridge | long-reach |
| --- | --- | --- | --- |
| 1 | 191.765 (finished) | 200.561 (finished) | 165.079 (finished) |
| 2 | 191.241 (finished) | 200.049 (finished) | 164.782 (finished) |
| 3 | 191.296 (finished) | 200.121 (finished) | 164.863 (finished) |
| change | 0.27% | 0.26% | 0.18% |

Matches the stored brake_tier sweep: NO

## Summary

| Gate item | Result |
| --- | --- |
| Tight and fast winners differ in at least 3 parameters | pass (7) |
| Every parameter changes lap time by at least 0.5% | FAIL (brake_tier 0.44%) |
| No parameter at the same bound in every winner | FAIL (wheelbase (min)) |
| Random designs spread at least 8% | pass (smallest 23.80%) |
| Reference within 5% of optimizer best | pass (4.21%) |
| balance-report.md written with the numbers | pass |
| exploit-hunter: no design beats the physical lower bound | not measured here |
| Stored numbers reproduce on this simulator | NO |
