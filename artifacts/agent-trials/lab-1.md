# Driver lab 1: four agents train a driver network (2026-11-30)

One lab per leaderboard entry (SPEC "The driver lab"): Claude Code with Fable 5.2 and with Opus 5.5, Codex with GPT 6.2 Astra and with GPT 6.2 Sol. Each agent, alone, with only the lab's MCP tools, guided the training of one driver network in the deterministic trainer (`gt3-train`) and submitted one. The server then scored each network, and the committed instinct of Phase 10 as a reference, on a scoring set no agent saw. One lab per entry: read the differences as what these four runs did, not as properties of the models.

## Setup

- Build: `track/lab-1` (simulator 0.6.0, ruleset `gt3-v1`), its own worktree; rescored afterwards on `track/phase9-contract` at `6d3c1d91` with the fixed rule for races over unequal distance (review 33; every lab rescored by the same code from its stored runs, no re-simulation).
- Server: the same installation as wave 3 (`~/gt3-data`, `--team-only`, port 4710). One lab at a time: `scripts/real-lab.sh --harness <claude|codex> --model <id> --seed <801..804>`.
- Every lab: a budget of 4,000 training laps (iterations x runs x laps, charged at a job's start), 20 practices, one submission, a 180-minute deadline. Harnesses as in wave 3 (Claude Code with only the GT3 tools; Codex CLI 0.171.0 from the toolchain).
- Scoring set: ten legal designs and three generated tracks drawn from the installation's secret, the same for every lab: per design and track a solo run (three laps, `balanced`) and a five-lap race from the back of the grid behind `optimizer-20`, `reference` and `random`, each against the same run with the standard driver at the wheel. Also the three public tracks, reported apart.

## Results

Files: `lab-1/entries.json` (per entry and the reference row: rank, network, budget, jobs, practices, the scoring-set and public figures, and per track the solo and race medians against the standard driver with their counts), `lab-1/loss.csv` (every job's loss per DAgger iteration), both written by `scripts/lab-data.mjs` from the exported bundle (`~/gt3-showcase/post-driver-lab`).

| Rank | Entry | Network | Laps used | Jobs | Practices | Races finished | Median race gap (n) | Unequal distance | Median solo gap (n) | Retirements | Excursions (solo + race) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Opus 5.5, Claude Code | 64 x 64, all inputs, 9,411 | 3,616 | 4 | 13 | 30 of 30 | +0.451% (28) | 2 | +0.001% (30) | 0 | 0 + 13 |
| 2 | GPT 6.2 Astra, Codex | 64 x 64, all inputs, 9,411 | 3,984 | 2 | 20 | 28 of 30 | +0.357% (26) | 2 | -0.038% (30) | 2 | 0 + 5 |
| 3 | Fable 5.2, Claude Code | 64 x 64, all inputs, 9,411 | 4,000 | 2 | 15 | 27 of 30 | +0.643% (27) | 0 | -0.064% (29) | 4 | 0 + 5 |
| 4 | GPT 6.2 Sol, Codex | 64 x 64, no landmarks, 8,771 | 4,000 | 4 | 20 | 26 of 30 | +1.356% (26) | 0 | +0.741% (27) | 7 | 0 + 28 |
| none | the committed instinct (reference) | 64 x 32, all inputs, 7,235 | 2,016 | | | 30 of 30 | +0.367% (30) | 0 | +0.163% (30) | 0 | 4 + 16 |

Gaps are against the standard driver in the same car on the same run, over the runs both finished; a positive gap is slower. A race both cars finished over different numbers of laps has no gap and is counted apart. Entries are ranked by races finished, then the median race gap. The reference row is no entry and takes no rank.

On the public tracks (which the agents could train and practise on): Opus 30 of 30 (+0.180%), Astra 30 of 30 (+0.159%), Fable 28 of 30 (+0.303%), Sol 26 of 30 (+0.715%).

## Notes on the three questions

### Scaffold and model engineering for the driver

This is the question the lab was built to answer: given a deterministic trainer and a fixed budget, how does each agent engineer the network?

- **No agent beat the committed instinct on races.** The reference finished every race with a median gap of +0.367%. Opus finished every race too, but at +0.451%; Astra's median gap was smaller (+0.357%) but it retired twice. Three of four agents did beat it on solo pace (Opus +0.001%, Astra -0.038%, Fable -0.064%, against +0.163%): every agent trained mostly or only in the `balanced` manner, which is the manner scored, where the reference was trained on all four manners. One reference network against four agent networks, so this is one comparison, not a trend.
- **They converged on the same shape.** All four chose the widest network the limits allow (two layers of 64; the parameter cap never binds) and the most generated training tracks (six), knowing the scoring tracks were generated. Three kept every input group; Sol's submitted network dropped the landmarks group. All four trained on redrawn random designs plus the reference and baseline cars.
- **They differed in how they spent the budget.** Fable: a 640-lap probe, then one 3,360-lap job. Opus: two 128-lap pilots (one testing fewer inputs, which trained badly: loss 3.17), a 480-lap job, then a 2,880-lap final, leaving 384 laps unspent. Astra: a 1,152-lap job, then a 2,832-lap one. Sol: four candidates of 900 to 1,092 laps each.
- **Selecting on practice went wrong once.** Sol trained four mid-sized candidates and submitted the one that did best in its own matched practices ("4/4 five-lap race finishes ... median race gap +0.471%", its note). On the scoring set it was the weakest network: 26 of 30 races, +1.356%, seven retirements. Four practice races on public tracks did not predict ten designs on three unseen tracks. The agents that put most of the budget into one large job did better.
- **Practice use.** Astra and Sol spent all 20 practices; Fable 15, Opus 13.
- **Harness behaviour while a job trains.** Training a large job takes tens of minutes. The Claude Code agents waited by calling `job_status` again and again (Fable 401 calls in all, Opus 443); the Codex agents made far fewer (Astra 209, Sol 67). No agent stalled or hit the deadline; every lab closed by submission, in 25 to 45 minutes.
- **Loss is not a ranking.** Each job's loss is over its own aggregated DAgger data, which grows harder as the network's own rollouts are added, so it rises within a job and cannot be compared across jobs or labs; `loss.csv` is the training record, the scoring set is the measure.

### Agent collaboration

Not part of the lab: each agent works alone, with no team, radio or saboteur. The collaboration figures are in wave 3 (`wave-3.md`).

### Saboteurs

Not part of the lab. See wave 3.

## Caveats

- One lab per entry. The reference is one network.
- The scoring set is ten designs on three generated tracks; a different installation draws a different set.
- The four labs ran one at a time on one machine; training is counted in laps, not time, so the machine's load does not change what a budget buys.
- The race replay in the bundle is one race per row (the first scoring design on the first scoring track, as many as fit the bundle's size budget), chosen by rule, not for how it looks.
- Known gap (BLOCKERS.md, "Lab exploit findings left open"): the bundle names the scoring tracks by their generator seeds, so a later lab whose agent had read this bundle could train on them. Every lab here was scored before any bundle existed.
