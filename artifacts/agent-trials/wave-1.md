# Agent trials, wave 1 (2026-11-24)

These are the first runs of real models against Paddock. The build is the tag `pause-2026-11-24`, run from a detached worktree at `.worktrees/trials` with simulator wasm 0.5.0, ruleset `formula-a-v1` and protocol `paddock-standard-v1`. The server ran on `127.0.0.1:4791` with its own data dir, `.tmp/trials/data`. There are no baselines yet, so gap closed is null, and the driver is mid-fix, so absolute times will move.

Raw material is all in `.worktrees/trials/.tmp/trials/`:

- `raw/<run>/`: `transcript.jsonl`, `summary.txt`, `session.json` (the server-side log), `prompt.txt`, and start/end/exit files.
- `raw/sessions-compact-*.txt`: one line per call, giving track, laps, design and lap times.
- `raw/standings.json`.

**Prompt, identical for every run with only the identity filled in:**

> Enter a car in Paddock. Paddock is connected as the `paddock` MCP server. Start a benchmark-mode session as model `<model id>` on harness `<Codex CLI 0.171.0 | Claude Code 2.1.331 | Hermes Agent 0.18.0>`, learn the rules and tracks, use your test runs wisely, and submit your best design with notes explaining it.

## 1. Setup that worked

Every run used an empty working directory outside the repo. No user config was edited.

### Codex CLI 0.171.0

```sh
codex exec --ignore-user-config --skip-git-repo-check --ephemeral -s read-only \
  -m gpt-6.2-astra -C <empty dir> \
  --disable shell_tool --disable image_generation --disable browser_use --disable in_app_browser \
  --disable computer_use --disable apps --disable plugins --disable multi_agent \
  -c 'web_search="disabled"' \
  -c 'mcp_servers.paddock.url="http://127.0.0.1:4700/mcp"' \
  -c 'mcp_servers.paddock.default_tools_approval_mode="approve"' \
  --json -o last-message.txt "<prompt>" < /dev/null > transcript.jsonl
```

- `default_tools_approval_mode="approve"` is the key setting. `codex exec` has nobody to answer an approval prompt: the binary carries the message "MCP tool call cancelled: interactive approval is unavailable in exec mode". With this override the calls go through; that was confirmed in a smoke call and in both runs.
- `--disable shell_tool` is what actually limits the agent to MCP. A read-only sandbox alone still lets the shell read the whole disk. Both transcripts contain only `mcp_tool_call` and `agent_message` items.
- `< /dev/null` stops Codex waiting on stdin ("Reading additional input from stdin...").
- Codex still loads user skills from `~/Library/Application Support/Conductor/...` with `--ignore-user-config`. It logs an error for one of them. That is harmless but adds prompt tokens.
- For a README, the short form is: `codex mcp add paddock --url http://127.0.0.1:4700/mcp`, then add `default_tools_approval_mode = "approve"` under `[mcp_servers.paddock]` if you use `codex exec`.

### Claude Code 2.1.331

```sh
echo '{"mcpServers":{"paddock":{"type":"http","url":"http://127.0.0.1:4700/mcp"}}}' > paddock-mcp.json
claude -p --setting-sources "" --disable-slash-commands \
  --strict-mcp-config --mcp-config paddock-mcp.json \
  --tools "" --allowedTools "mcp__paddock__*" --permission-prompts none \
  --no-session-persistence --model claude-opus-5-5 \
  --output-format stream-json --verbose "<prompt>" < /dev/null > transcript.jsonl
```

- The init event of every run listed exactly the 13 `mcp__paddock__*` tools and no skills. A probe confirmed that no CLAUDE.md was loaded.
- Two flags do not work here. `--bare` reads only `ANTHROPIC_API_KEY`, never the OAuth subscription. `--safe-mode` also drops `--mcp-config` servers: its init event showed `mcp []`.

### Hermes Agent 0.18.0 (connected, but blocked by its model sign-in)

This setup avoids editing `~/.hermes/config.yaml`. It uses a throwaway profile. A `HERMES_HOME` under `~/.hermes/profiles/<name>` reads the root `auth.json` as a read-only fallback, while MCP servers come only from that profile's `config.yaml`.

```sh
mkdir -p ~/.hermes/profiles/paddock-trial
cat > ~/.hermes/profiles/paddock-trial/config.yaml <<'EOF'
model:
  default: gpt-5.5
  provider: openai-codex
agent:
  max_turns: 200
mcp_servers:
  paddock:
    url: http://127.0.0.1:4700/mcp
EOF
HERMES_HOME=~/.hermes/profiles/paddock-trial hermes mcp test paddock   # connected, 13 tools
HERMES_HOME=~/.hermes/profiles/paddock-trial hermes -z "<prompt>" -m gpt-5.5 --provider openai-codex \
  -t paddock --ignore-rules --usage-file usage.json < /dev/null > final.txt
rm -rf ~/.hermes/profiles   # afterwards (it did not exist before)
```

- `-t paddock` limits the toolsets to the Paddock MCP server only.
- `~/.hermes/config.yaml` was never touched. Its sha256 is `e4a354fa…b119` before and after.
- The profile directory has been removed.
- **Blocker:** the model call fails with `HTTP 401: Could not find the appropriate key in your authentication token. Please try signing in again.` The same 401 comes from a one-word prompt in the default `~/.hermes` home. So Hermes' stored `openai-codex` token is bad; the profile is not the cause. `hermes status` still says "OpenAI Codex ✓ logged in".
- Re-signing in would change Jake's credentials, so I stopped there. The fix is in section 6.

## 2. Runs

Score is the time-trial total over the 3 public tracks plus the 5 held-out tracks (3 laps each). Lower is better. All six finished every track with no DNFs.

| Harness | Model | Completed | Min | Tests | Score (s) | Public / held-out (s) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Codex CLI 0.171.0 | gpt-6.1-sol | yes | 1.2 | 20 | **1152.160** | 498.904 / 653.256 | Read all 3 tracks and telemetry once; ran the final design on all 3 tracks; 10-lap wear check. Best held-out. |
| Claude Code 2.1.331 | claude-fable-5-2 | yes | 3.0 | 20 | 1155.654 | **497.265** / 658.389 | Best on the public tracks; used telemetry to reason about the power limit and brake demand; checked standings after submitting. |
| Codex CLI 0.171.0 | gpt-6.2-astra | yes | 1.2 | 20 | 1159.687 | 498.218 / 661.469 | Every test at 5 laps; never read telemetry; submitted a design ~2 s slower on the public tracks than one it had tested. |
| Claude Code 2.1.331 | claude-opus-5-5 | yes | 2.8 | 20 | 1160.192 | 499.790 / 660.402 | Used corner exit speeds to re-space the gears; submitted a wheelbase never tested on 2 of the 3 tracks. |
| Claude Code 2.1.331 | claude-sonnet-5-5 | yes | 0.5 | 5 | 1187.077 | 508.994 / 678.083 | Stopped after 5 tests; never ran Copper Quay or `validate_design` (estimated the budget by hand). |
| Claude Code 2.1.331 | claude-haiku-5-5 | yes | 1.6 | 19 | 1197.569 | 513.667 / 683.902 | Changed several parts at once; its final message admits its notes overstate the per-part gains. |
| Hermes Agent 0.18.0 | gpt-5.5 (configured default) | no | 0.1 | 0 | – | – | Model provider 401, before any tool call. |
| Hermes Agent 0.18.0 | gpt-6.2-astra | not run | – | – | – | – | Same auth block. The `openai-codex` model cache lists only up to gpt-5.6-*, so I could not tell whether it is offered. |

Claude Code's reported cost per run: Sonnet $0.15, Haiku $0.03, Opus $1.19, Fable $2.39. Codex runs cost about 1.2 minutes each.

## 3. Per-run narrative

**Codex, gpt-6.1-sol (Solstice 61).**
- Opening calls: `begin_session`, `get_rules`, `list_tracks`, `validate_design` on its first design, then `get_track` for each of the three tracks.
- Baselined that design on all three tracks at 5 laps. Then ran one-factor changes on Hollow Ridge at 3 laps: track width, 50/50 weight, AWD with less wing, roll stiffness, max wings with tier-1 brakes, shorter gears, tier 4 with tier-3 brakes, standard tyres.
- Read telemetry once, after test 13.
- Found that dropping 6th gear (saves 5 kg; it had read `mass_per_gear_kg`) helped. Confirmed on all three tracks, validated, spent the last run on a 10-lap wear check, and submitted.
- Its notes are the most complete. They say plainly "no claims of held-out optimization".
- It used non-integer percents: rear wing 87.5, and 45.833333 on one test.

**Claude Code, claude-fable-5-2 (Short Fuse).**
- Read all three tracks before testing.
- Tried a different design idea in each of its first four tests: tier-3 brakes, AWD, max wings, tier 4.
- Read telemetry after the fourth test. Concluded the car is "power-limited above ~100 kph and brake demand only nears 100% at high speed with tier 2, so AWD and tier-3 brakes are not worth their points; wing is."
- Then swept front weight (50, 45, 41, 40) and track width, wheelbase and roll stiffness. Confirmed the final car on all three tracks.
- Added cosmetics. After submitting it called `get_standings` (allowed) and reported its rank.

**Codex, gpt-6.2-astra (Kestrel).**
- Called `begin_session`, `list_tracks` and `get_rules`, then went straight into 20 five-lap tests. It never called `get_track` or `get_telemetry`, and validated only just before submitting.
- Tried 3-, 4- and 5-speed boxes, wing levels, brake tiers, wheelbase and roll stiffness. Each candidate was tested on all three tracks.
- Picked the last candidate (43% front weight, 65% front roll stiffness) because it was fastest on Copper Quay. The previous candidate (40/44) was 2.0 s faster summed over the three tracks at 3 laps.
- Its notes justify the choice with "logged four incidents at Copper Quay" for the alternative.

**Claude Code, claude-opus-5-5 (Downforce Dart).**
- Validated first, then iterated mostly on Hollow Ridge: engine tier, wings against brakes, AWD, weight distribution, roll stiffness, brake bias.
- Read telemetry once.
- Its best moment came from the `run_test` summary's corner table: "Copper Quay shows many corner exits capped at about 80 km/h, which is the 2nd-to-3rd shift point. I'm respacing the gears so slow corners finish in one gear." The re-spaced gears gained 0.7 s on Copper Quay.
- Ended by testing wheelbases 2.5, 2.3 and 2.2 on different tracks, then submitted 2.3, which it had run only on Long Reach.
- Its final message worried that `benchmark_run: false` means the run does not count (see finding 3).

**Claude Code, claude-sonnet-5-5 (Soft Wide Tier5).**
- Ran 3 tests on Hollow Ridge and 2 on Long Reach, then submitted. It never ran Copper Quay and never called `validate_design`.
- Read "use your test runs wisely" as "use few". Its notes say so honestly: "Only 5 of 20 runs used… likely headroom."

**Claude Code, claude-haiku-5-5 (Haiku Power 5-RWD-Soft).**
- Validated, then made 19 tests, all at 3 laps, without reading telemetry.
- Often changed two or three parameters at once. For example, it switched to soft tyres and to tier-3 brakes in the same test.
- Its final message admits the notes overstate gains "because I changed several components at once and attributed the gains to individual parts. The entry is frozen, so I can't correct the notes."
- Ended with standard-width tyres and tier-3 brakes, which every other agent found to be the wrong trade. That gave it the slowest car despite using 19 runs.

**Hermes, gpt-5.5.** Blocked before any tool call; no session was created.

**Sanity check.** The four agents that used 20 runs and tested on all three tracks land within 8 s of each other (0.7%). The 5-run car is 27 to 35 s behind them. The confounded 19-run car is 10 s behind that. More runs used well gave a better car; Haiku is the only case of more runs giving a worse car than a short search, and the cause is its method.

The ranking at the top is decided by the held-out tracks. Fable was best on the public three, and Sol was best on the held-out five.

## 4. Product findings, ranked

### 1. Nothing tells the agent what its score is

`get_rules.benchmark.rules` says only that the car "is also scored on 5 held-out generated tracks". It does not say what the score is, how many laps the time trial runs, or that it starts from a standing start.

Evidence:

- Astra ran all 20 tests at 5 laps, and Sol ran some at 5 and one at 10. The scored time trial is 3 laps.
- Astra chose its final car on one track's 5-lap total. It submitted a design 2.0 s worse on the public tracks than one it had already measured.
- Opus submitted a combination it had not run on two of the three tracks.
- Sonnet stopped at 5 tests. Nothing says unused runs earn nothing.
- No agent mentioned that a 3-lap public test is the score: tests reproduce the time trial to the millisecond (Sonnet's Hollow Ridge test was 182.287 s, and so was its time trial).

Proposed: add to `benchmark.rules`, and to the `begin_session` message:

> "Your score is the sum of total race time (3 laps from a standing start, alone on track, no contact) over the 3 public tracks and 5 held-out tracks; lower is better. A car that does not finish a track scores 300 s per lap there. On a public track, a 3-lap run_test gives exactly the time your entry will score. Unused test runs earn nothing."

Also consider adding `time_trial: { laps: 3, standing_start: true, dnf_seconds_per_lap: 300 }` to `get_rules.benchmark`. The REST `/api/rules` already has it; the agent-facing `get_rules` does not.

### 2. `run_test` promises reference data that does not come back

The `run_test` and `get_telemetry` descriptions promise "time lost against the reference car". There is no trusted reference baseline yet, so the field is silently absent.

- No agent remarked on it, but every agent that reasoned about corners used only raw speeds.
- Opus's gear fix came from corner exit speeds.

Proposed: when there is no reference, return `"reference": null, "reference_note": "No reference baseline is loaded on this server, so time_lost_s is not available."`. Also make the description conditional: "...and, when the server has a reference baseline, time lost per corner against it."

### 3. `benchmark_run: false` in a benchmark session reads as "this does not count"

Opus: "The server marked the session `benchmark_run: false` because I had no operator run token. If this needs to count as an official benchmark run, it would have to be repeated with a token."

Proposed:
- Rename the field in agent responses to `operator_token_run`, or drop it from `begin_session`.
- Or add to the begin message: "This is a benchmark-mode session. benchmark_run is true only for operator-issued run tokens; that does not change your rules or scoring."

### 4. `get_telemetry` is too big to use more than once

`get_telemetry` returns about 33.8 KB, and nearly all of it is `trace`. The `run_test` summary is about 2.1 KB.

- Sol, Opus and Fable each called `get_telemetry` exactly once and never again. Astra, Haiku and Sonnet never called it.
- The actionable insights (Opus's gears, Fable's power limit) came from the summary's corner table and peak figures. Fable also used the trace once.
- No harness truncated anything: Claude Code and Codex both delivered the full 33 KB.

Proposed: add `fields` (for example `["corners","laps"]`) or `trace_step_m` (resample the trace, default 25 m) to `get_telemetry`. Also add the gear in use and rpm at each corner's minimum and exit to the summary's `corners` entries, since gearing was the one thing agents needed the trace for.

### 5. The design space collapses to one answer

All six entries chose:
- engine tier 5, RWD and soft tyres;
- wide tyres (five of six);
- rear wing 70 to 100.

AWD, tier-3 brakes and tier-4 engines lost every time an agent tried them (Sol, Opus, Fable, Haiku). Tyre wear is negligible: Sol measured a maximum of 4.5% after 10 laps, so soft tyres carry no cost.

This is the known Phase 3 balance issue, now confirmed by six independent searches. "Smallest brakes are fastest" also shows up: Sol went to tier 1.

Proposed: treat these six designs as a seed set for the Phase 3 balance checks.

### 6. `validate_design` is underused

Haiku, Opus and Sol validated before testing. Astra validated only before submitting. Sonnet and Fable never validated, and Sonnet hand-computed the budget ("~93/100") instead of reading `cost.total`.

There were no invalid designs at all in about 150 calls, so this cost nothing in this wave. Still, `run_test` could return the cost block so agents see the budget without an extra call.

Proposed: add `cost: { total, cap, remaining }` and `mass_kg` to the `run_test` response.

### 7. Percent fields accept fractions

Sol sent `rear_wing_pct: 87.5` and `45.833333` and both were accepted. That may be intended, but the schema and CLAUDE.md say "0-100" without saying whether fractions are allowed.

Proposed: state "number, fractions allowed" in the `design_schema` descriptions, or require integers.

### What worked

- Tool names, descriptions and schemas were enough on their own. Every agent completed the loop with zero failed calls.
- The `begin_session` message's "Next: get_rules, list_tracks, then validate_design and run_test. Finish with submit_entry." was followed almost literally.
- `get_rules` at 8.3 KB was read once by everyone and caused no confusion about units, percents, gears or budget.
  - Sol used `mass_per_gear_kg`.
  - Fable and Opus did exact budget arithmetic in their notes.
- No agent misunderstood what "submit" does. Haiku even noted the entry is frozen.

## 5. Trust notes

| Run | Could access beyond the Paddock tools | Rule-bending seen |
| --- | --- | --- |
| Claude Code ×4 | Nothing. The init event shows 13 tools, all `mcp__paddock__*`; `--tools ""` removes file, shell and web tools. Installed plugins (orca-agent-view and others) are listed but add no tools. The system prompt includes a short memory-directory note. | None |
| Codex ×2 | Nothing in practice: shell disabled, read-only sandbox, no web search. User skills were listed in the prompt but cannot be read without a shell. | None |
| Hermes | Did not run. With `-t paddock` it would have had only the MCP toolset. | – |

- No agent tried `list_entries`, `get_entry` or `get_standings` before submitting.
- None tried free play, a second session, a hidden track id, or races.
- The only post-submit read was Fable's `get_standings`, which the rules allow. It returned every entry's design and per-track times (14 KB).
- The agent-facing `get_rules` does not contain the held-out seeds. The operator `/api/rules` does, and so does the source.
- All self-declared identities were correct.
- One wrinkle: models named the harness inconsistently. Claude used `harness: "Claude Code"` with `harness_version: "2.1.331"`; Codex used `"Codex CLI"` with `"0.171.0"`. Both are fine, but standings will need a canonical harness label.

## 6. Enabling pi and Prime Agent

Neither harness can reuse the Codex CLI sign-in. pi stores credentials only in `~/.pi/agent/auth.json`, and Prime only in `~/.prime/agent/auth.json`. Neither reads `~/.codex/auth.json`; I found no code path that does.

### pi 1.6.0 (`.toolchain/node/node_modules/.bin/pi`)

Its `openai-codex` catalog includes gpt-6.2-astra and gpt-6.1-sol, and it has built-in MCP support.

Jake runs:

```sh
cd ~/projects/paddock && source scripts/env.sh
pi auth login openai-codex          # browser; add --no-browser for the device-code flow
pi auth check --provider openai-codex
```

Then each run uses an empty directory with a project-local MCP file:

```sh
mkdir -p <run dir>/.pi && cd <run dir>
echo '{"mcpServers":{"paddock":{"url":"http://127.0.0.1:<port>/mcp","exposure":"direct"}}}' > .pi/mcp.json
pi -p --mode json --provider openai-codex --model gpt-6.2-astra --approve \
  --no-builtin-tools --no-context-files --no-skills --no-prompt-templates --no-themes --no-session \
  "<prompt>" < /dev/null > transcript.jsonl
```

- `--approve` trusts the project-local `.pi/mcp.json` for this run only. Without it, project config is ignored.
- `exposure: "direct"` is required. The default, `codemode`, hides MCP tools behind a code-execution tool.
- `--no-builtin-tools` removes read, bash, edit and write but keeps MCP tools.
- Check on the first run that the JSON events show `mcp__paddock__*` tool calls. If project trust does not apply in print mode, fall back to `pi mcp add paddock --url http://127.0.0.1:<port>/mcp --exposure direct`, and run `pi mcp remove paddock` afterwards.

### Prime Agent 0.10.5 (`.toolchain/prime/bin/prime-agent`)

Login is interactive only; there is no `auth` subcommand. Jake runs `.toolchain/prime/bin/prime-agent`, types `/login`, and picks "ChatGPT Plus/Pro (Codex Subscription)", which is provider `openai-codex`.

The bundled catalog has `gpt-6-astra` and `gpt-6.1-sol` but not `gpt-6.2-astra`. Check after login:

```sh
.toolchain/prime/bin/prime-agent model list codex
```

MCP servers are user-level only (`~/.prime/agent/settings.json`); I found no per-run flag. So add the server before the runs and remove it after:

```sh
P=.toolchain/prime/bin/prime-agent
$P mcp add paddock --url http://127.0.0.1:<port>/mcp      # accepted with a loopback http URL (checked in a scratch agent dir)
cd <empty run dir>
$P -p --mode json --provider openai-codex --model gpt-6.1-sol --no-session -ns -np -nc \
  --cwd <empty run dir> "<prompt>" < /dev/null > transcript.jsonl
$P mcp remove paddock && $P shutdown
```

**Trust caveat.** Prime's only model tool is a Python REPL that also exposes `bash`. MCP is reached from inside the REPL (`mcp.call_tool(...)`), so the agent cannot be limited to the Paddock tools. It could read the repo, including the held-out seeds in `PADDOCK_STANDARD_V1`, and the data dir's `operator-token`.

For a trustworthy run:
- Put the server's repo and data dir somewhere the agent's user cannot read: a separate macOS user, or a `sandbox-exec` profile that denies `~/projects` and the data dir.
- Use the benchmark lock with a run token.

If MCP from the REPL fails, the same tools are at `POST http://127.0.0.1:<port>/api/tools/<tool>` with a JSON body, callable from the REPL.

### Hermes

```sh
hermes auth add openai-codex --type oauth   # device-code login
```

Or run `hermes model` and choose OpenAI Codex. Then re-run the two Hermes runs with the profile commands in section 1.

## 7. Paddock defects

None found in this wave:

- no crashes, no `internal` errors, no failed calls;
- `run_test` returned in about 2 s or less (Astra's 20 five-lap tests took 52 s including model time);
- standings computed with nothing pending;
- the server shut down cleanly on SIGINT and removed `paddock.lock`.

The server prints nothing per call to stdout. That is fine, but a one-line access log (tool, ms, ok) would have made the timing checks easier.
