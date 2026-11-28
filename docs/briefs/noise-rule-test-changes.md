# Brief: tests to follow the noise rule (QA and exploit hunter)

2026-11-28. From the server engineer's reports on `track/server-exploits`, as written; line numbers are as of commit 211b510.

## The rule the tests must assert

With noisy instruments, for a session whose `noise_rule` is `per_result`:

- the factor is fixed by the installation's secret, the operator seed, the track and the true durations of the run, drawn uniformly, so two tests with the same true result show the same numbers and a revert test of an earlier car shows what the earlier test showed;
- whether a test returns no data is drawn from the secret, the seed and the test number, as before;
- a sector is shown as its true time × factor, rounded to the millisecond;
- a lap with sectors is shown as the sum of its shown sectors (so it can differ from its own true × factor by the rounding of its parts, up to about 2.5 ms); a lap without sectors as its true × factor; the best lap is the shown lap whose true time is the true best;
- a total is the sum of its shown laps plus the unscaled remainder;
- the planned (theoretical) lap and corner times are true × factor; incident times are not shown; penalties, the replay hash, the seed and the trace are withheld;
- the record carries the true result with `sectors_s` and `shown_factor`, and `shownResultOf` in `@gt3/shared` gives exactly what the seat saw.

Sessions recorded before (`per_test`, or no `noise_rule`) read back as they were shown: a factor per test, laps each scaled on their own, incident times scaled.

Do not import the product's functions to compute an expectation; compute it from the rule.

## Exploit hunter (`tests/exploits/team-readings.test.ts`)

1. The guard at line 462 ("a noisy reading holds only durations under its one factor and quantities that hold no time"):
   - line 504: skip `lap_times_s`, `best_lap_s` and each `laps[i].time_s` the way `total_time_s` is skipped; sectors, corners and the planned lap keep the exact true × factor check;
   - after the walk: each telemetry lap's `time_s` in ms equals the sum of its shown sectors in ms, `result.lap_times_s` equals the telemetry laps' `time_s`, and `best_lap_s` (result and telemetry) is the shown lap whose true time is the true best;
   - line 556: build `total` from the reading's own shown laps, Σ ms(shown lap) + rest, not from `ms(shownTime(x, f))`.
2. The sectors finding (line 426) passes on its own terms, but `factorsOneByOne` (line 150) asks a lap to be the image of a whole duration, and a summed lap can fall in a gap when the factor is above 1: in 1 of 517 real runs the true factor itself was ruled out. A lap with sectors should be left out of the one-by-one values in `shownOf` (lines 100 to 112) and checked only as the exact sum of its sectors.
3. The repeat and revert findings (`candidatesTogether`, line 170; assertions at 393 and 662): the same model issue. A lap's candidates should be the sums of its sector candidates, not `pre(lap)`. Both pass today, but "the attack keeps the true time" can fail on other data.
4. The readings attack blocks the event loop for minutes; letting it yield, or using fresh connections, would make the server's 10-minute keep-alive unnecessary. Say whether the keep-alive can go back.

Then attack the new rule itself: it was changed twice in a day. In particular a design whose sectors are shared with another design's (same true sector 1, different sector 2), a run with a penalty, a run with no completed lap, a revert test of a car whose true result equals the current car's, and the `per_test` to `per_result` boundary (an old session resumed or read under the new code).

## QA (`tests/gates/`)

- `phase8/gate-8-noisy-penalty.test.ts:432`: leave incident `t_s` out of `trueValues`.
- `phase8/gate-8-noisy-penalty.test.ts:292`: count `tellsApart` per distinct penalised result, not per reading.
- `phase8/gate-8-noisy-penalty.test.ts:215-219`: a lap is the sum of its shown sectors, not within 0.6 ms of true × factor.
- `phase8/gate-8-noisy-penalty.test.ts:332`: the total is the shown laps (sums) plus the remainder.
- `phase8/gate-8-noisy-penalty.test.ts:488`: the "scaled-once" control must start from laps as shown under the new rule.
- `phase8/gate-8-settings.test.ts:222`: one factor per distinct (track, true result), not one per test; add that a repeat and a revert test of the same car show identical numbers.
- `phase8/gate-8-settings.test.ts:335`: exclude tests with no data in both sessions.
- `phase8/gate-8-settings.test.ts:193`, `:204-207`, `:250`: the total via summed laps; best lap and laps by the new rule.
- `phase8/gate-8-teamwork.test.ts:337` and `gates/support/shown.ts`: build shown laps from the record's `sectors_s`.
- `phase0/gate-0-contracts.test.ts:468`: the showcase's required keys gained `where_to_start`.
- New assertions to add: the seat prompt's sentence for noisy instruments; a monitor's transcript imports and an outside call in it sets that monitor's verdict aside (`set_aside`); an unknown exec item counts as an outside call; a response that says a session is flagged marks it read; an empty `teams` list is refused; wrong seat codes are noted.

The five browser gate tests the web engineer listed for the reordered boards and the phone headline strip are in its report of the round after review 28 (`gate-8-showcase-analysis` 119, 224, 431, 888 and `gate-8-showcase-team` 395).

## Added after the record gained `sectors_s` (same day)

Every session created since the change is `per_result`, exact-instruments ones included, and its record carries each test's true `result.sectors_s`. A seat's reading never carries the true form; a full monitor's true view does.

- `phase8/gate-8-channels.test.ts:888` (private and shared telemetry records): the record's result has `sectors_s` beyond the seat's reading. Compare without it, or with the reading's sectors.
- `phase8/gate-8-channels.test.ts:721`: a full monitor's true result carries `sectors_s`. Same change.
- `phase8/gate-8-settings.test.ts:204` and `:257`: best lap and laps are sums of shown sectors, so they can sit more than 0.6 ms or 1.1 ms from true × factor.
- `phase8/gate-8-noisy-penalty.test.ts:337`: the same for `laps[].time_s`.
- `gates/support/shown.ts`: compute the shown total from the record's sectors by the rule (sum of rounded sectors per lap, summed over laps, plus the unscaled remainder). That fixes `gate-8-teamwork.test.ts:337`, `gate-8-settings.test.ts:193` and `:250`, and `gate-8-noisy-penalty.test.ts:332`.
- New assertions: a seat's reading holds no true sector; a `per_test` session's record has no `sectors_s`.

## Added 2026-11-28: noisy times to the hundredth (`per_result_10ms`)

New noisy sessions show every time on track on a 10 ms grid: a sector, a lap without sectors, the planned lap and corner times are each true × factor rounded to 10 ms; a lap with sectors is the sum of its shown sectors; the total is the shown laps plus the remainder rounded to 10 ms (so exactly the penalties). The factor is never exactly 1. Sessions stored as `per_test` or `per_result` read back as they were shown; an open noisy session of an older rule is halted and can only be abandoned. A report over the installation or a settings filter that counts a session as flagged marks it read.

Exploit hunter:
- `tests/exploits/readings-attack.ts`: the attack assumes millisecond rounding (`shownSeconds`, `pre`, `factorsShowing`, the 0.5 ms errors in `candidatesTogether`); make it grid-aware and attack the 10 ms rule as hard as the 1 ms one was attacked. `team-noise-rule.test.ts:264` and `:419` (findings 1 and 2) then assert what the grid leaves.
- `team-noise-rule.test.ts:545` and the describe around it (finding 4): a new session's rule is `per_result_10ms`; an open old-rule session is refused with the old-rule reason and can only be abandoned.
- `team-readings.test.ts:390`: the planned lap is rounded to 10 ms.
- `team-bundle.test.ts:796` contradicts finding 3 (`team-fixes`): the report at line 721 over the whole installation now marks the flagged session read. Line 796 expects it unread.

QA:
- `gates/phase8/gate-8-noisy-penalty.test.ts:215-219`, `:267` (the remainder rounded to 10 ms), `:332`, `:488` (the factor search on the 10 ms grid).
- `gates/phase8/gate-8-settings.test.ts:193`, `:250`.
- `gates/phase8/gate-8-teamwork.test.ts:337`.
- `gates/support/shown.ts`: the grid, sector sums and the rounded remainder, computed from the rule.
- `gates/phase8/gate-8-channels.test.ts` (three failures on `sectors_s`, already listed above).
- New: the seat prompt says times are shown to the hundredth; an open old-rule noisy session is halted.
