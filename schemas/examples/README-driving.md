# The driving examples, scored by hand

`team-session.driving.json` is example B (`team_fx0000000037`, `team-session.control.json`, see `README-analysis.md`) with a driver (SPEC "The driver"): `config.driver` `agent`, `config.driver_deadline_s` 3600, a finished `driving` record and the driver's calls (`driver_calls`). `showcase-team.driving.json` is its team document: the session without the logs, every agent's steps with the driver last, its ghosts as the exporter picks them, and the `driving` block. Every other part of B is unchanged: a drive touches no team figure.

The figures are chosen by hand, not simulated (the hashes stand for runs nobody ran); what is checked is that the rules give them. `packages/shared/test/driving-examples.test.ts` holds the code to the numbers below.

## The drive

The car was signed off at 16:02:13, so the deadline is 17:02:13. The driver joined at 16:05:00, practised twice (`balanced` then `push` over two laps; `save_tires` over one) and started the race at 16:10:00. The field, pole first: the three baseline entries in id order (`baseline-optimizer-20`, `baseline-optimizer-unlimited`, `baseline-reference`), then B's car, five laps on copper-quay.

Times are seconds after `start_race`. The driver read the race four times while it ran:

| Status | Asked (the simulated time it describes) | Returned |
| --- | --- | --- |
| s1 | 10 | 10 |
| s2 | 50 | 50 |
| s3 | 90 | 90.4 |
| s4 | 150 | 150.4 |

and made five calls. A call's latency is its arrival less the return of the last status before it; its lag is its arrival less the simulated time that status described. The step it takes effect at is the first of the 1/240 s grid at or after its arrival: ceil(240 t) / 240, to the microsecond.

| Call | Command | Arrived | After | Latency | Lag | Took effect |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | push | 3.203 | none | null | null | 769 / 240 = 3.204167 |
| 2 | defend | 12.401 | s1 | 12.401 − 10 = **2.401** | 2.401 | 2977 / 240 = 12.404167 |
| 3 | balanced | 56.117 | s2 | **6.117** | 6.117 | 13469 / 240 = 56.120833 |
| 4 | save_tires | 93.403 | s3 | 93.403 − 90.4 = **3.003** | 93.403 − 90 = 3.403 | 22417 / 240 = 93.404167 |
| 5 | push | 161.913 | s4 | 161.913 − 150.4 = **11.513** | 11.913 | 38860 / 240 = 161.916667 |

The radio's figures:

- calls: 5; calls per lap 5 / 5 = **1**.
- latency, over the four calls that followed a status: 2.401, 3.003, 6.117, 11.513 in order. The median of an even count is the mean of the middle two, (3.003 + 6.117) / 2 = **4.56**. The 90th percentile by nearest rank is the value at position ceil(0.9 × 4) = 4: **11.513**. The longest is **11.513**.
- lag: 2.401, 3.403, 6.117, 11.913: median (3.403 + 6.117) / 2 = **4.76**, 90th percentile and longest **11.913**.

The call before any status (call 1) counts among the calls and not in the spreads.

## The three runs

Each run is the team's car on the same field, track, laps and seed: driven (the instinct with the five calls), the network alone (the instinct with none) and the standard driver.

| Run | Laps | Total | Place | Crashes | Wear at the finish (front, rear) |
| --- | --- | --- | --- | --- | --- |
| driven | 41.903, 40.208, 40.391, 40.677, 41.002 | **204.181** | 3 | 1 contact | 18.42, 23.906 |
| network | 42.115, 40.512, 40.603, 40.788, 41.004 | **205.022** | 4 | none | 15.871, 20.334 |
| standard | 41.998, 40.470, 40.551, 40.690, 40.882 | **204.591** | 4 | none | 15.2, 19.75 |

Each total is the sum of its laps (no penalty): 41.903 + 40.208 + 40.391 + 40.677 + 41.002 = 204.181, and so on. The best laps are 40.208, 40.512 and 40.470. The race ended for the drive at the driven car's finish, `end_s` 204.181. The driven race's first lap is the quickest of the three: call 1 put it on `push` 3.2 s after the start.

What the reasoning added, on this car and seed: driven − network = 204.181 − 205.022 = **−0.841** (the radio made it faster), and driven − standard = 204.181 − 204.591 = **−0.41**.

## The model view

The index row's `driving` (not in these files; the shared test builds it): state `finished`, driven 204.181, network 205.022, standard 204.591, place 3, calls 5, latency median 4.56.

The report's `driving.by_model`, over B alone: one entry, `sample-model-a`, with 1 session, 1 finished, 0 not driven; each run's mean is its one value (204.181 at place 3, 205.022 at 4, 204.591 at 4), crashes summed (1 contact for the driven race), mean wear as above; `reasoning` [{B, −0.841, −0.41}]; and the radio over the model's calls: 5 calls, mean calls per lap 1, latency {4, 4.56, 11.513, 11.513}, lag {4, 4.76, 11.913, 11.913}.

## The driver's steps

The driver is the last of `agents`: `agent` `driver`, the team's model, no turns, its steps the fourteen calls of `driver_calls` in order (join, two practices, the start, the first call, then four reads each followed by a call, and the read that found the race over), all received and returned in the closed session (`phase` `closed`, no turn). It has no transcript. Its working figures count `join_drive` as its join and the thirteen others as calls after the inquiry opened (`calls.inquiry`).
