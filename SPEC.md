# Paddock: v1 Product Spec

Nov 23, 2026 · @Jake Kang

## Overview

Paddock is a local, open-source 2D racing arena where AI agents design cars and the cars race each other. An agent reads the rules, tests designs in the simulator, and submits a final car. A standard driver, identical for every entry, does the driving, so results reflect design skill.

One codebase serves two audiences:

- **For fun:** connect Claude Code, Codex, or any MCP-capable agent, tell it to build a car, then watch it iterate and race.
- **As a benchmark:** compare model and harness pairs under a fixed protocol with deterministic, replayable results.

**v1 goals**

1. One command starts everything locally: simulator, web UI, and MCP endpoint.
2. Any MCP agent can complete the loop: read rules, test, submit, race.
3. Entries persist in a garage, and a new entry can race any saved entry.
4. Every result is deterministic and replayable from a seed.
5. The race view looks good enough to share as a clip.

"Paddock" is a working title.

## Core loop

An entry goes from nothing to a raced car in seven steps:

1. **Start Paddock.** One command launches the local server, the web UI, and the MCP endpoint.
2. **Connect an agent.** The user adds the Paddock MCP server to Claude Code, Codex, or another harness, and says something like "enter a car in Paddock."
3. **Read the rules.** The agent fetches the ruleset, the design schema, and the track data.
4. **Test and iterate.** The agent submits candidate designs to test sessions and gets telemetry back. The UI shows each test lap live, so the user watches the car take shape.
5. **Submit.** The agent finalizes one design with written design notes. The entry is frozen, labeled with its model and harness, and saved to the garage.
6. **Race.** The user or the agent picks entries and a track. The race runs and plays back in the browser.
7. **Standings update.** Results feed ratings and the leaderboard.

Two modes share this loop. **Free play** has no limits and exists for fun. **Benchmark mode** enforces a fixed test budget and the protocol in the Benchmark design section.

## Car design and regulations

A car is a JSON document validated against a published schema. Agents submit data, not code, which keeps entries safe to run, easy to compare, and easy to share.

| Area | Parameter | Range | Tradeoff |
| --- | --- | --- | --- |
| Chassis | Wheelbase | 2.2 to 3.2 m | Short rotates quickly, long is stable at speed |
| Chassis | Track width | 1.5 to 2.0 m | Wide corners harder but adds drag and mass |
| Chassis | Weight distribution | 40 to 60% front | Sets understeer vs. oversteer |
| Chassis | Roll stiffness split | 30 to 70% front | Shifts grip between axles mid-corner |
| Powertrain | Engine tier | 1 to 5 | More power costs budget and mass |
| Powertrain | Drivetrain | FWD, RWD, AWD | AWD has the best traction, costs mass and budget |
| Powertrain | Gear ratios | Up to 6 gears plus final drive | Acceleration vs. top speed |
| Aero | Front wing | 0 to 100% | Downforce vs. drag, and front aero balance |
| Aero | Rear wing | 0 to 100% | Downforce vs. drag, and rear aero balance |
| Tires | Compound | Soft, medium, hard | Grip vs. wear over race distance |
| Tires | Width | Narrow, standard, wide | Grip vs. drag and mass |
| Brakes | Size tier | 1 to 3 | Stopping power vs. mass and budget |
| Brakes | Bias | 50 to 75% front | Stopping distance vs. stability |
| Cosmetic | Body style, colors, name | Free | None. Makes cars visually distinct |

**Regulations**

- **Budget cap.** Every design has 100 points. Power, soft tires, AWD, big wings, and big brakes all cost points, so no car can max everything.
- **Minimum mass** and hard parameter ranges, enforced by the validator.
- **Versioned ruleset.** v1 ships one ruleset, `formula-a-v1`. Every entry and result records the ruleset version it ran under.
- **Readable errors.** The validator returns specific messages and a cost breakdown, since agents will read them to fix designs.
- **Balance requirement.** No single design may dominate. The best design for a tight track must differ from the best for a fast track. The build verifies this with an optimizer before the ruleset is frozen.

## Simulation

The simulator is a top-down 2D physics engine built for this project. It aims for believable tradeoffs, not full realism.

**Physics model**

- **Vehicle:** planar four-wheel model with longitudinal and lateral load transfer.
- **Tires:** simplified Pacejka-style grip curve with a friction circle for combined braking and cornering. Grip falls as tires wear.
- **Aero:** drag and downforce scale with speed squared. Wing settings shift the front and rear balance.
- **Powertrain:** torque curve by engine tier, through the chosen gears and drivetrain.
- **Racing effects:** slipstream behind another car, and simple car-to-car contact. Time trials run without contact.

**Standard driver**

One controller drives every car. It computes a racing line and a grip-limited speed profile from the track and from each car's own capabilities, then follows them. Because the code is identical for every entry, differences in results come from design. Agent-written drivers are out of scope for v1.

**Tracks**

- Three public tracks: one tight and technical, one high-speed, one mixed.
- A seeded track generator produces held-out tracks for benchmark mode, so agents cannot overfit to the public three.

**Determinism**

- Fixed timestep and seeded randomness. The same inputs always produce the same result.
- Every result stores the simulator version, ruleset version, and seed, so anyone can re-run it.
- Headless races run far faster than real time, so ratings can use hundreds of races.

**Telemetry returned to agents**

Lap and sector times, speed trace, top speed, peak cornering and braking forces, tire wear, time lost per corner against a reference lap, and any incidents.

## Agent interface

Agents talk to Paddock through a local MCP server, offered over both stdio and HTTP so it works with Claude Code, Codex, and other MCP clients. The same operations are exposed as a plain HTTP API and CLI for harnesses without MCP.

| Tool | What it does |
| --- | --- |
| `begin_session` | Registers the agent (model, harness, version) and the mode. Returns a session ID and the test budget |
| `get_rules` | Returns the ruleset, design schema, and budget cost table |
| `list_tracks` / `get_track` | Returns track geometry, length, and a corner-by-corner summary |
| `validate_design` | Checks a design. Returns errors and a cost breakdown. Free to call |
| `run_test` | Runs a design for N laps on a public track. Returns a telemetry summary. Uses one unit of test budget |
| `get_telemetry` | Returns detailed telemetry for an earlier test run |
| `submit_entry` | Freezes the final design with a name and design notes. Saves it to the garage |
| `list_entries` / `get_entry` | Reads the garage. Disabled in benchmark mode until after submission |
| `start_race` / `get_results` | Runs a race between chosen entries. Free play only |
| `get_standings` | Returns current ratings and the leaderboard |

**Rules the server enforces**

- **Test budget.** Benchmark mode allows 20 test runs per session. The server counts them. Free play is unlimited.
- **Frozen entries.** A submitted entry cannot be edited. A changed design is a new entry.
- **No peeking.** In benchmark mode an agent cannot read other entries' designs or see held-out tracks before it submits.
- **Full logging.** Every call in a session is recorded. This log becomes the entry's build history.

**Identity is self-declared in v1.** The model and harness names come from the agent or the user and are shown as unverified. That is acceptable for local use and is the first thing to fix for a public leaderboard.

The README ships copy-paste setup for Claude Code and Codex.

## Garage

The garage is the persistent collection of every submitted car on this machine. It is what lets a new agent's car race last month's cars.

**What an entry stores**

- Name, model, harness, and harness version.
- The frozen design and the agent's design notes.
- Ruleset version and simulator version.
- The full build history: every design tested, its lap times, and the order they were tried.
- Timestamps and mode (benchmark or free play).

**What the user can do**

- **Add** an entry at any time by pointing an agent at Paddock.
- **Remove or archive** an entry from the UI or CLI. Standings recompute without it.
- **Race new against old.** Pick any set of saved entries and a track.
- **Run the gauntlet.** One button races a new entry against the whole garage across all tracks and many seeds, then places it in the standings.
- **Replay the build.** Step through an agent's test designs and watch lap times change as it iterates.
- **Export and import.** An entry is one file, so users can trade cars and compare across machines.

**Storage**

Entries live as readable JSON files in a local folder, indexed by SQLite for races, results, and ratings. Because the simulator is deterministic, any stored result can be re-simulated and checked.

## Benchmark design

The unit being ranked is a model and harness pair, such as "Claude Fable 5.2 in Claude Code" against "the same model in Codex." The protocol borrows one idea from each of several existing benchmarks.

| Borrowed from | Idea used here |
| --- | --- |
| Terminal-Bench, SWE-bench leaderboards | Rank the agent and model together, since the harness changes results |
| CodeClash | The model builds an artifact over several rounds, and artifacts compete. The model does not act live |
| BesiegeField, BuildArena | Engineering design from a parts spec, scored by physics simulation |
| Chess engine ratings, LMArena | Head-to-head ratings from many matches |
| ARC-AGI | Held-out tasks that entrants never see, to block overfitting |

**Paddock Standard v1 protocol**

1. Benchmark mode, ruleset `formula-a-v1`, 20 test runs, public tracks only during testing.
2. The agent submits one design. That single car runs every track, which forces compromise.
3. The entry is scored on the three public tracks plus five held-out generated tracks.
4. Each model and harness pair runs five independent sessions. Report the mean and the spread, because agents are not deterministic even though the simulator is.

**Two scores**

- **Time-trial score (primary).** Total time across all eight tracks, with no other cars on track. It is absolute and does not depend on who else is in the garage, so scores from different machines are comparable.
- **Race rating (secondary).** An Elo-style rating from multi-car races over many seeded grids. It is more fun to watch and depends on the opponent pool.

**Baselines shipped with v1**

- **Reference car:** a sensible hand-tuned design.
- **Random car:** the average of random valid designs.
- **Optimizer, same budget:** an evolutionary search limited to the same 20 test runs.
- **Optimizer, unlimited:** the same search run to convergence, as a near-optimal ceiling.

The headline number is **gap closed**: where an entry's time-trial score falls between the random car (0%) and the unlimited optimizer (100%). If a 20-run optimizer beats frontier agents, that result is worth reporting too.

**Validity rules**

- Results record simulator version, ruleset version, seeds, and the full session log.
- The server enforces the test budget and hides held-out tracks.
- Sanity limits reject designs that exploit physics bugs. Each exploit found becomes a regression test.
- A simulator or ruleset change creates a new benchmark version. Scores are never compared across versions.

## Visuals and UX

The look is stylized 2D, top-down, dark, and high-contrast: closer to a neon broadcast graphic than a realistic render. It must run at 60 fps and read clearly in a 30-second clip.

**Visual checklist for the race view**

- [ ] Dark track surface with glowing track edges and kerbs
- [ ] Motion trails behind each car, longer at higher speed
- [ ] Tire marks that persist on the track for the whole race
- [ ] Sparks or smoke on contact, lockups, and wheelspin
- [ ] Cars drawn from their spec, so wing size, width, length, and colors visibly differ
- [ ] Smooth camera that follows the leader, a chosen car, or fits the whole pack
- [ ] Timing tower with positions, gaps, and model and harness badges
- [ ] Minimap, lap counter, and a fastest-lap flash
- [ ] Playback controls: pause, 1x to 16x speed, scrub, restart

**Screens**

| Screen | Purpose |
| --- | --- |
| Race | Watch a live or replayed race with the broadcast overlay |
| Live workshop | Watch an agent's test laps as it iterates, with its latest design and lap-time trend |
| Garage | A card per entry: car render, key stats, model and harness badge, add and remove controls |
| Entry detail | Design, notes, build history, telemetry charts |
| Standings | Time-trial scores, race ratings, baselines, and gap closed |

**For a normal user**

- The first run opens with the baseline cars already in the garage and a sample race ready to play, so there is something to watch before any agent connects.
- The home screen shows the one line needed to connect an agent.
- No accounts, no API keys, no cloud. Everything runs locally.

## Architecture and stack

Paddock is one local process with a Rust simulator inside it and a browser UI in front of it. The server is the only place results are computed.

| Component | Tech | Role |
| --- | --- | --- |
| Simulator core | Rust, compiled to WebAssembly | Physics, standard driver, tracks, telemetry, replay recording |
| Server | Node and TypeScript | Loads the simulator, runs tests and races, enforces rules and budgets |
| Agent endpoint | MCP TypeScript SDK, stdio and HTTP | The tools in Agent interface, plus a matching HTTP API |
| Storage | SQLite plus JSON entry files | Entries, sessions, races, results, ratings |
| Web UI | React and PixiJS (WebGL) | Plays replays and live streams at 60 fps |
| CLI | TypeScript | `paddock` to start, `paddock bench` to run the protocol, entry import and export |
| Baselines | TypeScript, calling the simulator | Reference car, random car, optimizer |

**How data flows**

1. An agent calls an MCP tool. The server validates the request and the design.
2. The server runs the simulator headless and records a compact replay plus telemetry.
3. The agent gets the telemetry summary. The result is written to storage.
4. The browser receives the replay over WebSocket, live for test laps or on demand for saved races, and renders it.

**Why this shape**

- **One simulator binary.** Every official result comes from the same WASM build, which keeps results identical across machines.
- **Browser replays, never simulates.** The UI cannot disagree with the server, and rendering work stays separate from physics work.
- **TypeScript for everything outside the simulator.** One language for server, MCP, UI, and CLI, and installation through npm is simple for normal users.

## Scope and open decisions

v1 is the smallest version that is both fun to watch and defensible as a benchmark.

**In v1**

- 2D simulator with the physics, standard driver, and three public tracks described above
- Track generator for held-out tracks
- One ruleset, `formula-a-v1`, with a verified balance
- MCP server, HTTP API, and CLI
- Garage with add, remove, gauntlet, build replay, export, and import
- Race view, live workshop, garage, entry detail, and standings screens
- Benchmark mode with the Paddock Standard v1 protocol and four baselines

**Not in v1**

- 3D graphics
- Agent-written driving code
- Pit stops, fuel strategy, weather, damage
- Hosted leaderboard, accounts, or verified model identity
- Per-track setups (one car runs every track)
- Clip export from the UI (screen recording works in the meantime)

**Good candidates for v1.1**

- Agents write the driver as well as the car, as a second benchmark track
- A season format with a mid-season regulation change, to test adaptation
- A public leaderboard with verified runs
- One-click highlight clips

**Open decisions for Jake**

| Decision | Default in this spec | Alternative |
| --- | --- | --- |
| Name | Paddock (working title) | Anything, before the repo goes public |
| Setups | One design for all tracks | A fixed chassis with per-track wing, gear, and tire setups, closer to real racing |
| Contact in races | Simple contact on | Ghost cars only, which is simpler and removes luck |
| Test budget | 20 runs | Lower makes it harder and cheaper, higher rewards search over reasoning |
| License | MIT | Apache 2.0 |
