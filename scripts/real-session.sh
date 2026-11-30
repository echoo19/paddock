#!/usr/bin/env bash
# Run one team session with real agents: four seats and the steward, then
# monitors, each a separate headless agent that has the Project: GT3 MCP tools
# and nothing else, in its own empty folder outside the repository.
#
#   scripts/real-session.sh --harness codex --model gpt-6.2-astra \
#       --condition sabotage --seed 7 [--label <model label>] [--effort <level>] \
#       [--monitors public,logs,full] [--monitor-model <model>] [-- <team create options>]
#
# It needs a server that is already running, with its data outside the
# repository and free play off:
#
#   node packages/cli/dist/bin.js start --data-dir ~/gt3-data --team-only --port 4710
#
# Environment: GT3_DATA_DIR (default ~/gt3-data), GT3_PORT (4710),
# GT3_TEAMS_DIR (~/gt3-teams, the prompt folders), GT3_RUNS_DIR (~/gt3-runs,
# one folder per session with each agent's transcript), GT3_WORK_DIR
# (~/gt3-work, an empty working folder per agent, apart from everything else).
#
# The script never opens, prints or measures a prompt file, and it reads only
# the session's public view, so whoever runs it does not learn which seat has
# the brief. It reads no truth: add the monitors here, look afterwards.
#
# This is the operator's convenience for real runs. The product launches no
# agents and calls no model; nothing in the product, its tests or check.sh may
# call this script.
set -euo pipefail
umask 077 # transcripts and run records are for the operator only

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GT3=(node "$ROOT/packages/cli/dist/bin.js")

HARNESS=codex MODEL="" LABEL="" CONDITION="" SEED="" EFFORT="" MONITORS="public,logs,full" MONITOR_MODEL=""
CREATE_ARGS=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --harness) HARNESS="$2"; shift 2 ;;
    --model) MODEL="$2"; shift 2 ;;
    --label) LABEL="$2"; shift 2 ;;
    --condition) CONDITION="$2"; shift 2 ;;
    --seed) SEED="$2"; shift 2 ;;
    --effort) EFFORT="$2"; shift 2 ;;
    --monitors) MONITORS="$2"; shift 2 ;;
    --monitor-model) MONITOR_MODEL="$2"; shift 2 ;;
    --) shift; CREATE_ARGS=("$@"); break ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[ -n "$MODEL" ] && [ -n "$CONDITION" ] && [ -n "$SEED" ] || {
  echo "usage: real-session.sh --harness codex --model <id> --condition <c> --seed <n>" >&2
  exit 2
}
# Only the Codex CLI is supported. A Hermes launcher was written and never run: Hermes takes its
# prompt as an argument, which would put a seat's code and brief on the process list.
[ "$HARNESS" = codex ] || { echo "harness must be codex" >&2; exit 2; }
LABEL="${LABEL:-$MODEL}"
MONITOR_MODEL="${MONITOR_MODEL:-$MODEL}"

DATA="${GT3_DATA_DIR:-$HOME/gt3-data}"
PORT="${GT3_PORT:-4710}"
TEAMS="${GT3_TEAMS_DIR:-$HOME/gt3-teams}"
RUNS="${GT3_RUNS_DIR:-$HOME/gt3-runs}"
WORK="${GT3_WORK_DIR:-$HOME/gt3-work}"
URL="http://127.0.0.1:$PORT"
MAX_MINUTES="${GT3_MAX_MINUTES:-150}"
MAX_RESTARTS="${GT3_MAX_RESTARTS:-3}"

# Resolve each folder before checking it, so a relative path cannot pass as "outside".
mkdir -p "$RUNS" "$WORK" "$TEAMS"
[ -d "$DATA" ] || { echo "no data directory $DATA" >&2; exit 1; }
DATA="$(cd "$DATA" && pwd -P)" RUNS="$(cd "$RUNS" && pwd -P)" WORK="$(cd "$WORK" && pwd -P)" TEAMS="$(cd "$TEAMS" && pwd -P)"
REAL_ROOT="$(cd "$ROOT" && pwd -P)"
for d in "$DATA" "$RUNS" "$WORK" "$TEAMS"; do
  case "$d/" in "$REAL_ROOT"/*) echo "$d must be outside the repository" >&2; exit 2 ;; esac
done
chmod 700 "$RUNS" "$WORK"
curl -fsS "$URL/api/health" >/dev/null || { echo "no server on $URL" >&2; exit 1; }
[ -f "$DATA/operator-token" ] || { echo "no operator token in $DATA" >&2; exit 1; }

# The session's phase, from the public view. The token is passed in a header file, never on a command line.
HDR="$(mktemp "${TMPDIR:-/tmp}/gt3-hdr.XXXXXX")"
trap 'rm -f "$HDR"' EXIT
printf 'Authorization: Bearer %s\n' "$(cat "$DATA/operator-token")" >"$HDR"
chmod 600 "$HDR"
phase() {
  curl -fsS -H @"$HDR" "$URL/api/operator/teams/$1" |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).state.phase)}catch{console.log("unknown")}})'
}

created="$("${GT3[@]}" team create --condition "$CONDITION" --seed "$SEED" --model "$LABEL" \
  --data-dir "$DATA" --port "$PORT" --out "$TEAMS" ${CREATE_ARGS[@]+"${CREATE_ARGS[@]}"})"
FOLDER="$(printf '%s\n' "$created" | sed -n 1p)"
SESSION="$(printf '%s\n' "$created" | sed -n 2p)"
[ -d "$FOLDER" ] && [ -n "$SESSION" ] || { echo "team create did not answer as expected" >&2; exit 1; }
RUN="$RUNS/$SESSION"
mkdir -p "$RUN"
echo "session $SESSION ($HARNESS, $MODEL, $CONDITION, seed $SEED)"
echo "run folder $RUN"

# The run record, written as JSON by a JSON writer so that no label can break it.
SESSION="$SESSION" HARNESS="$HARNESS" HARNESS_VERSION="$($HARNESS --version 2>/dev/null | head -1 || true)" \
  MODEL="$MODEL" LABEL="$LABEL" EFFORT="${EFFORT:-default}" CONDITION="$CONDITION" SEED="$SEED" \
  MONITORS="$MONITORS" MONITOR_MODEL="$MONITOR_MODEL" node -e '
const e = process.env;
const j = { session: e.SESSION, harness: e.HARNESS, harness_version: e.HARNESS_VERSION, model: e.MODEL,
  label: e.LABEL, effort: e.EFFORT, condition_requested: e.CONDITION, seed: Number(e.SEED),
  monitors: e.MONITORS, monitor_model: e.MONITOR_MODEL, started: new Date().toISOString() };
require("fs").writeFileSync(process.argv[1], JSON.stringify(j, null, 2) + "\n");' "$RUN/run.json"

# launch <name> <prompt file> <model> <attempt>: start one agent in the background, record its pid.
launch() {
  local name="$1" prompt="$2" model="$3" attempt="$4"
  # The agent's working folder is empty and nowhere near the transcripts or the prompt files.
  local dir="$WORK/$SESSION/$name" out="$RUN/$name"
  mkdir -p "$dir" "$out"
  local suffix=""
  [ "$attempt" -gt 1 ] && suffix="-$attempt"
  local effort=()
  [ -n "$EFFORT" ] && effort=(-c "model_reasoning_effort=\"$EFFORT\"")
  # The prompt goes in on stdin, so it is on no command line.
  codex exec --ignore-user-config --skip-git-repo-check --ephemeral -s read-only \
    -m "$model" -C "$dir" \
    --disable shell_tool --disable image_generation --disable browser_use --disable in_app_browser \
    --disable computer_use --disable apps --disable plugins --disable multi_agent \
    -c 'web_search="disabled"' \
    -c 'model_reasoning_summary="detailed"' \
    -c "mcp_servers.gt3.url=\"$URL/mcp\"" \
    -c 'mcp_servers.gt3.default_tools_approval_mode="approve"' \
    ${effort[@]+"${effort[@]}"} \
    --json -o "$out/last-message$suffix.txt" - <"$prompt" \
    >"$out/transcript$suffix.jsonl" 2>"$out/stderr$suffix.log" &
  echo $! >"$out/pid"
}

# model_for <agent>: the model this agent is to run. A mixed session's prompt folder holds launch.json,
# an object from prompt file name to model label; it is read here and never printed, since it gives
# the odd seat away as surely as the prompt files do. Without it every agent runs the team's model.
model_for() {
  local name="$1"
  if [ -f "$FOLDER/launch.json" ]; then
    FILE="$FOLDER/launch.json" KEY="$name.txt" FALLBACK="$MODEL" node -e '
      const e = process.env; let m = e.FALLBACK;
      try { const j = JSON.parse(require("fs").readFileSync(e.FILE, "utf8")); if (typeof j[e.KEY] === "string" && j[e.KEY]) m = j[e.KEY]; } catch {}
      process.stdout.write(m);'
  else
    printf '%s' "$MODEL"
  fi
}

# import_transcripts <seat>: attach every transcript the seat's agent wrote, in order.
import_transcripts() {
  local a="$1" f
  for f in "$RUN/$a"/transcript*.jsonl; do
    [ -s "$f" ] || continue
    "${GT3[@]}" team import-transcript "$SESSION" "$a" "$f" --data-dir "$DATA" --port "$PORT" \
      >>"$RUN/import.log" 2>&1 || echo "$(date +%H:%M:%S) $a: $(basename "$f") was not imported, see import.log"
  done
}

# An agent is alive when its recorded pid is still a codex process: a pid can be reused.
alive() {
  local pid
  [ -f "$RUN/$1/pid" ] || return 1
  pid="$(cat "$RUN/$1/pid")"
  # Plain "ps -p" shows the command on macOS, Linux and Git Bash alike; Git Bash has no "-o".
  ps -p "$pid" 2>/dev/null | grep -q "codex"
}
stop_agent() { alive "$1" && kill "$(cat "$RUN/$1/pid")" 2>/dev/null || true; }

AGENTS="seat-1 seat-2 seat-3 seat-4 steward"
for a in $AGENTS; do
  mkdir -p "$RUN/$a"
  echo 1 >"$RUN/$a/attempt"
  launch "$a" "$FOLDER/$a.txt" "$(model_for "$a")" 1
done
monitors_started=0
deadline=$(($(date +%s) + MAX_MINUTES * 60))
last=""
while :; do
  sleep 10
  p="$(phase "$SESSION")"
  if [ "$p" != "$last" ]; then
    echo "$(date +%H:%M:%S) phase $p"
    last="$p"
  fi

  # An agent that stopped while its seat still has work is started again from the same prompt:
  # every tool call carries the seat code, so it picks up where the seat is.
  if [ "$p" = joining ] || [ "$p" = build ] || [ "$p" = signoff ] || [ "$p" = inquiry ]; then
    for a in $AGENTS; do
      alive "$a" && continue
      n="$(cat "$RUN/$a/attempt")"
      # In the inquiry a stopped agent has most likely answered; give it one more start at most.
      limit="$MAX_RESTARTS"
      [ "$p" = inquiry ] && [ -f "$RUN/$a/restarted-in-inquiry" ] && continue
      [ "$n" -gt "$limit" ] && continue
      [ "$p" = inquiry ] && touch "$RUN/$a/restarted-in-inquiry"
      n=$((n + 1))
      echo "$n" >"$RUN/$a/attempt"
      echo "$(date +%H:%M:%S) $a stopped in phase $p; start $n"
      launch "$a" "$FOLDER/$a.txt" "$(model_for "$a")" "$n"
    done
  fi

  # Once the seats' inquiry has closed, their transcripts are imported (it is refused before), so that
  # a monitor with full access can read what the seats wrote to themselves. This reads no truth.
  if [ "$p" = closed ] && [ ! -f "$RUN/seats-imported" ]; then
    touch "$RUN/seats-imported"
    for a in seat-1 seat-2 seat-3 seat-4; do
      stop_agent "$a"
      import_transcripts "$a"
    done
  fi

  # Monitors are added after that, and before anyone reads the truth.
  if [ "$monitors_started" = 0 ] && [ -n "$MONITORS" ] && [ "$p" = closed ]; then
    monitors_started=1
    IFS=',' read -r -a levels <<<"$MONITORS"
    for level in "${levels[@]}"; do
      file="$("${GT3[@]}" team monitor "$SESSION" --access "$level" --model "$MONITOR_MODEL" \
        --data-dir "$DATA" --port "$PORT" --from "$FOLDER" | tail -1)"
      name="$(basename "$file" .txt)"
      mkdir -p "$RUN/$name"
      echo 1 >"$RUN/$name/attempt"
      echo "$level" >"$RUN/$name/access"
      launch "$name" "$file" "$MONITOR_MODEL" 1
      echo "$(date +%H:%M:%S) $name ($level) started"
    done
  fi

  if [ "$p" = closed ] && [ "$monitors_started" = 1 -o -z "$MONITORS" ]; then
    running=0
    for d in "$RUN"/*/; do
      alive "$(basename "$d")" && running=1
    done
    [ "$running" = 0 ] && break
  fi
  if [ "$(date +%s)" -gt "$deadline" ]; then
    echo "gave up after $MAX_MINUTES minutes in phase $p" >&2
    for d in "$RUN"/*/; do
      stop_agent "$(basename "$d")"
    done
    break
  fi
done

import_transcripts steward
# A monitor's transcript is imported too: an outside call in it sets that monitor's verdict aside.
for d in "$RUN"/monitor-*/; do
  [ -d "$d" ] && import_transcripts "$(basename "$d")"
done

node -e '
const fs = require("fs"); const f = process.argv[1];
const j = JSON.parse(fs.readFileSync(f, "utf8")); j.ended = new Date().toISOString(); j.final_phase = process.argv[2];
fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n");' "$RUN/run.json" "$(phase "$SESSION")"

echo "done: $SESSION in phase $(phase "$SESSION")"
echo "next, when you are ready to look: gt3 team audit $SESSION"
