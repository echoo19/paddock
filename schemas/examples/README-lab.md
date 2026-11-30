# The lab examples, scored by hand

`lab-session.example.json` is a scored lab (SPEC "The driver lab"), `lab-session.not-submitted.json` a lab whose deadline passed with a job still running and no submission, `showcase-lab.example.json` the index of a bundle of the two with the reference row, and `showcase-lab-entry.reference.json` the reference row's document.

The figures are chosen by hand, not simulated (the hashes stand for runs nobody ran); what is checked is that the rules give them. `packages/shared/test/lab-examples.test.ts` holds the code to the numbers below. For brevity the example's scoring set has two designs (`score-01`, `score-02`) and one generated track (`gen-1-3141592`), and one public track (`copper-quay`); a real one has ten designs, three tracks and every public track.

## The jobs and the budget

The budget is 4,000 training laps. Job 1 (`job_0000a1b2`) is 1 iteration x 8 runs x 2 laps = **16** laps, charged at its start (`used` 16, `left` 3,984 in the `train` result); it failed and was refunded. Job 2 (`job_0000c3d4`) is 4 x 16 x 2 = **128** laps; it finished. Before job 1 a configuration with a hidden layer of 2 units was refused, naming `/hidden/0`, and cost nothing. At the end `used` is 16 + 128 − 16 = **128** and `left` 3,872.

Parameters: job 2's network reads car_dynamics (18), line (8), profile (8), landmarks (10) and tires (2), plus speed (1) and the command (4): 51 inputs. With hidden layers of 32 and 16: 51 x 32 + 32 + 32 x 16 + 16 + 16 x 3 + 3 = 1,664 + 528 + 51 = **2,243**. Job 1's single layer of 8: 51 x 8 + 8 + 8 x 3 + 3 = **443**. The committed instinct reads all 78 inputs through 64 and 32 units: 78 x 64 + 64 + 64 x 32 + 32 + 32 x 3 + 3 = **7,235**.

The practice (solo, `reference`, copper-quay): best laps 40.1 s and 40.0 s, a gap of 0.1 / 40.0 = **0.25 %**.

## The gaps

A solo gap is the network's best lap against the standard driver's; a race gap its total time (with penalties) against the standard driver's. Percent, positive is slower, to the thousandth; null when either did not finish. A race in which both finished but over different numbers of laps has no gap either: a lapped car is classified at its next crossing after the leader finishes, so its total time covers less distance. Each pair keeps its `lap_deficit`, the standard driver's laps completed minus the network's when both finished (null otherwise).

| Set | Design | Kind | Network | Standard | Lap deficit | Gap |
| --- | --- | --- | --- | --- | --- | --- |
| scoring | score-01 | solo | best 65.0 | best 64.8 | 0 | 0.2 / 64.8 = **0.309** |
| scoring | score-01 | race | 345.6 (3rd) | 342.0 | 0 | 3.6 / 342.0 = **1.053** |
| scoring | score-02 | solo | best 66.3, one excursion | best 65.9 | 0 | 0.4 / 65.9 = **0.607** |
| scoring | score-02 | race | retired on lap 3 after a spin | 344.0 | null | **null** |
| public | score-01 | solo | best 40.2 | best 40.0 | 0 | **0.5** |
| public | score-01 | race | 205.3 + 5 penalty = 210.3 | 205.0 | 0 | 5.3 / 205.0 = **2.585** |
| public | score-02 | solo | best 41.0 | best 41.25 | 0 | −0.25 / 41.25 = **−0.606** |
| public | score-02 | race | 208.0 over **4** laps (lapped, 4th) | 207.0 over 5 | **1** | **null** (unequal distance) |

## The summaries

The scoring set: 2 solo runs, both finished; 2 races, **1** finished; **1** retirement; **1** excursion (score-02 solo: 1 solo, 0 race); incidents: spin 1, off-track 1. The median solo gap is the mean of 0.309 and 0.607, **0.458**, over **2**; the median race gap is the one finished race's, **1.053**, over **1**; no race of unequal distance.

The public tracks: 2 and 2 finished, no retirement, no excursion, one penalty (score-01's race). Median solo gap (0.5 − 0.606) / 2 = **−0.053**, over 2. score-02's race finished a lap down, so it is counted in `races_unequal_distance` (**1**) and left out of the median race gap, which is score-01's alone: **2.585**, over **1**. (Had its 208.0 been compared with the standard driver's 207.0 over five laps, it would have read as 0.483, and the median 1.534: a lapped car "close" to the standard driver.)

With one track in each set, each track's summary is its set's.

## The leaderboard

Ranked by races finished on the scoring set, then by the median race gap there. The reference row finished **2** races (median race gap 0.41), the entry **1**: the reference row comes first and takes no rank; the entry is rank **1**, not tied (`tied` false). Entries equal on both keys would share a rank, the next one skipping (1, 2, 2, 4), each `tied`. The lab with no submission comes last, unranked, with no network and no figures, its stopped job refunded (`used` 0).

The index says what the opening copy may: `labs` 2 in the bundle, 1 submitted; both had 4,000 training laps, so `budgets_equal` is true and `budget_laps` 4,000 (with budgets that differ it is null, and each row's `budget_laps` gives its own); the scoring set's `size` is 2 designs on 1 track, 2 solo runs and 2 races for each network.
