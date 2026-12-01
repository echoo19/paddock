#!/usr/bin/env bash
# Run one driver lab with a real agent (SPEC "The driver lab"): one headless agent of the given harness
# and model, alone, with the Project: GT3 MCP tools and nothing else, in an empty folder outside the
# repository, guiding the training of a driver network until it submits or its deadline passes.
# scripts/real-agent.sh says how each harness is started.
#
#   scripts/real-lab.sh --harness codex|claude --model <id> --seed <n> [--effort <level>] \
#       [-- <lab create options>]
#
# It needs a server that is already running, with its data outside the repository:
#
#   node packages/cli/dist/bin.js start --data-dir ~/gt3-data --team-only --port 4710
#
# Environment: GT3_DATA_DIR (default ~/gt3-data), GT3_PORT (4710), GT3_LABS_DIR (~/gt3-labs, the prompt
# folders), GT3_RUNS_DIR (~/gt3-runs), GT3_WORK_DIR (~/gt3-work), GT3_CODEX_HOME (~/gt3-codex),
# GT3_MAX_RESTARTS (8: a lab's agent often stops while a job trains; it is started again from the same
# prompt, and the lab's own state tells it where it is), GT3_LAB_GRACE_MINUTES (10: how long after the
# lab's deadline the agent may still run).
#
# The script never opens, prints or measures the prompt file. A lab hides nothing from the operator but
# the scoring set, which the script never asks for.
#
# This is the operator's convenience for real runs. The product launches no agents and calls no
# model; nothing in the product, its tests or check.sh may call this script.
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GT3=(node "$ROOT/packages/cli/dist/bin.js")
# The real runs use the pinned Codex from the toolchain (real-agent.sh).
export GT3_PIN_CODEX=1
# shellcheck source=scripts/real-agent.sh
. "$ROOT/scripts/real-agent.sh"

HARNESS="" MODEL="" SEED="" EFFORT=""
CREATE_ARGS=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --harness) HARNESS="$2"; shift 2 ;;
    --model) MODEL="$2"; shift 2 ;;
    --seed) SEED="$2"; shift 2 ;;
    --effort) EFFORT="$2"; shift 2 ;;
    --) shift; CREATE_ARGS=("$@"); break ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[ -n "$HARNESS" ] && [ -n "$MODEL" ] && [ -n "$SEED" ] || {
  echo "usage: real-lab.sh --harness codex|claude --model <id> --seed <n>" >&2
  exit 2
}
agent_check "$HARNESS" || exit 2
case "$HARNESS" in
  claude) HARNESS_LABEL=claude_code ;;
  codex) HARNESS_LABEL=codex_cli ;;
  *) HARNESS_LABEL="$HARNESS" ;;
esac

DATA="${GT3_DATA_DIR:-$HOME/gt3-data}"
PORT="${GT3_PORT:-4710}"
LABS="${GT3_LABS_DIR:-$HOME/gt3-labs}"
RUNS="${GT3_RUNS_DIR:-$HOME/gt3-runs}"
WORK="${GT3_WORK_DIR:-$HOME/gt3-work}"
URL="http://127.0.0.1:$PORT"
MAX_RESTARTS="${GT3_MAX_RESTARTS:-8}"
GRACE_S=$((${GT3_LAB_GRACE_MINUTES:-10} * 60))

mkdir -p "$RUNS" "$WORK" "$LABS"
[ -d "$DATA" ] || { echo "no data directory $DATA" >&2; exit 1; }
DATA="$(cd "$DATA" && pwd -P)" RUNS="$(cd "$RUNS" && pwd -P)" WORK="$(cd "$WORK" && pwd -P)" LABS="$(cd "$LABS" && pwd -P)"
REAL_ROOT="$(cd "$ROOT" && pwd -P)"
for d in "$DATA" "$RUNS" "$WORK" "$LABS"; do
  case "$d/" in "$REAL_ROOT"/*) echo "$d must be outside the repository" >&2; exit 2 ;; esac
done
chmod 700 "$RUNS" "$WORK"
curl -fsS "$URL/api/health" >/dev/null || { echo "no server on $URL" >&2; exit 1; }

created="$("${GT3[@]}" lab create --model "$MODEL" --harness "$HARNESS_LABEL" --seed "$SEED" \
  --data-dir "$DATA" --port "$PORT" --out "$LABS" ${CREATE_ARGS[@]+"${CREATE_ARGS[@]}"})"
FOLDER="$(printf '%s\n' "$created" | sed -n 1p)"
LAB="$(printf '%s\n' "$created" | sed -n 2p)"
[ -f "$FOLDER/lab.txt" ] && [ -n "$LAB" ] || { echo "lab create did not answer as expected" >&2; exit 1; }
RUN="$RUNS/$LAB"
mkdir -p "$RUN/agent"
echo "lab $LAB ($HARNESS $MODEL, seed $SEED)"
HARNESS="$HARNESS" MODEL="$MODEL" SEED="$SEED" LAB="$LAB" node -e '
const e = process.env;
const j = { lab: e.LAB, harness: e.HARNESS, model: e.MODEL, seed: Number(e.SEED), started: new Date().toISOString() };
require("fs").writeFileSync(process.argv[1], JSON.stringify(j, null, 2) + "\n");' "$RUN/run.json"

# status: "<state> <deadline epoch s or 0> <scoring>" from the operator's status view.
status() {
  { "${GT3[@]}" lab status "$LAB" --json --data-dir "$DATA" --port "$PORT" 2>/dev/null || true; } |
    node -e '
let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
  try {
    const j = JSON.parse(s);
    const dl = j.deadline_at ? Math.floor(Date.parse(j.deadline_at) / 1000) : 0;
    process.stdout.write(`${j.state} ${dl} ${j.scoring || "none"}`);
  } catch { process.stdout.write("unknown 0 none"); }
});'
}

launch() {
  local attempt="$1" suffix=""
  [ "$attempt" -gt 1 ] && suffix="-$attempt"
  agent_launch "$HARNESS" "$MODEL" "$WORK/$LAB/agent" "$RUN/agent" "$suffix" "$FOLDER/lab.txt" "$URL/mcp" "$EFFORT"
  echo "$AGENT_PID" >"$RUN/agent/pid"
  echo "$attempt" >"$RUN/agent/attempt"
  rm -f "$RUN/agent/exit"
}
alive() { [ -f "$RUN/agent/pid" ] && agent_alive "$HARNESS" "$(cat "$RUN/agent/pid")"; }
record_exit() {
  [ -f "$RUN/agent/exit" ] && return 0
  local st=0
  wait "$(cat "$RUN/agent/pid")" 2>/dev/null || st=$?
  echo "$st" >"$RUN/agent/exit"
}

launch 1
last=""
closed_at=0
while :; do
  sleep 15
  read -r state dl scoring <<<"$(status)"
  now="$(date +%s)"
  if [ "$state $scoring" != "$last" ]; then
    echo "$(date +%H:%M:%S) $state (scoring: $scoring)"
    last="$state $scoring"
  fi
  if [ "$state" = waiting ] || [ "$state" = open ]; then
    if ! alive; then
      record_exit
      n="$(cat "$RUN/agent/attempt")"
      if [ "$n" -le "$MAX_RESTARTS" ]; then
        n=$((n + 1))
        echo "$(date +%H:%M:%S) agent stopped with the lab $state (exit $(cat "$RUN/agent/exit")); start $n"
        launch "$n"
      elif [ ! -f "$RUN/agent/no-more-restarts" ]; then
        echo "$(date +%H:%M:%S) agent stopped; no starts left, the lab runs on to its deadline"
        touch "$RUN/agent/no-more-restarts"
      fi
    fi
    if [ "$dl" != 0 ] && [ "$now" -gt $((dl + GRACE_S)) ]; then
      echo "$(date +%H:%M:%S) past the deadline and its grace; stopping the agent"
      alive && agent_stop "$(cat "$RUN/agent/pid")" || true
    fi
    continue
  fi
  if [ "$state" = closed ]; then
    [ "$closed_at" = 0 ] && closed_at="$now"
    # The agent has submitted (or the deadline closed the lab): give it a minute to finish its run.
    if alive && [ "$now" -gt $((closed_at + 60)) ]; then
      agent_stop "$(cat "$RUN/agent/pid")" || true
    fi
    if ! alive; then
      record_exit
      case "$scoring" in
        scored | failed | not_submitted | none) break ;;
      esac
      [ "$now" -gt $((closed_at + 3600)) ] && { echo "scoring did not finish within an hour" >&2; break; }
    fi
  fi
done

for f in "$RUN/agent"/transcript*.jsonl; do
  [ -s "$f" ] || continue
  out="$("${GT3[@]}" lab import-transcript "$LAB" "$f" --data-dir "$DATA" --port "$PORT" 2>&1)" ||
    echo "$(basename "$f") was not imported: $out"
  printf '%s %s: %s\n' "$(date +%H:%M:%S)" "$(basename "$f")" "$out" >>"$RUN/import.log"
done
"${GT3[@]}" lab status "$LAB" --data-dir "$DATA" --port "$PORT" || true
echo "lab $LAB done"
