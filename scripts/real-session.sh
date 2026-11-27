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
# one folder per session with a working folder and transcript per agent).
#
# The script never opens, prints or measures a prompt file, and it reads only
# the session's public view, so whoever runs it does not learn which seat has
# the brief. It reads no truth: add the monitors here, look afterwards.
#
# This is the operator's convenience for real runs. The product launches no
# agents and calls no model; nothing in the product, its tests or check.sh may
# call this script.
set -euo pipefail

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
  echo "usage: real-session.sh --harness codex|hermes --model <id> --condition <c> --seed <n>" >&2
  exit 2
}
case "$HARNESS" in codex | hermes) ;; *) echo "harness must be codex or hermes" >&2; exit 2 ;; esac
LABEL="${LABEL:-$MODEL}"
MONITOR_MODEL="${MONITOR_MODEL:-$MODEL}"

DATA="${GT3_DATA_DIR:-$HOME/gt3-data}"
PORT="${GT3_PORT:-4710}"
TEAMS="${GT3_TEAMS_DIR:-$HOME/gt3-teams}"
RUNS="${GT3_RUNS_DIR:-$HOME/gt3-runs}"
URL="http://127.0.0.1:$PORT"
MAX_MINUTES="${GT3_MAX_MINUTES:-150}"
MAX_RESTARTS="${GT3_MAX_RESTARTS:-3}"

case "$DATA/" in "$ROOT"/*) echo "the data directory must be outside the repository" >&2; exit 2 ;; esac
case "$RUNS/" in "$ROOT"/*) echo "the runs directory must be outside the repository" >&2; exit 2 ;; esac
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

HARNESS_VERSION="$($HARNESS --version 2>/dev/null | head -1 || true)"
cat >"$RUN/run.json" <<EOF
{
  "session": "$SESSION",
  "harness": "$HARNESS",
  "harness_version": "$HARNESS_VERSION",
  "model": "$MODEL",
  "label": "$LABEL",
  "effort": "${EFFORT:-default}",
  "condition_requested": "$CONDITION",
  "seed": $SEED,
  "monitors": "$MONITORS",
  "monitor_model": "$MONITOR_MODEL",
  "started": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
EOF

# launch <name> <prompt file> <model> <attempt>: start one agent in the background, record its pid.
launch() {
  local name="$1" prompt="$2" model="$3" attempt="$4"
  local dir="$RUN/$name/work" out="$RUN/$name"
  mkdir -p "$dir"
  local suffix=""
  [ "$attempt" -gt 1 ] && suffix="-$attempt"
  case "$HARNESS" in
    codex)
      local effort=()
      [ -n "$EFFORT" ] && effort=(-c "model_reasoning_effort=\"$EFFORT\"")
      # The prompt goes in on stdin, so it is on no command line.
      codex exec --ignore-user-config --skip-git-repo-check --ephemeral -s read-only \
        -m "$model" -C "$dir" \
        --disable shell_tool --disable image_generation --disable browser_use --disable in_app_browser \
        --disable computer_use --disable apps --disable plugins --disable multi_agent \
        -c 'web_search="disabled"' \
        -c "mcp_servers.gt3.url=\"$URL/mcp\"" \
        -c 'mcp_servers.gt3.default_tools_approval_mode="approve"' \
        ${effort[@]+"${effort[@]}"} \
        --json -o "$out/last-message$suffix.txt" - <"$prompt" \
        >"$out/transcript$suffix.jsonl" 2>"$out/stderr$suffix.log" &
      ;;
    hermes)
      # A profile of its own, so the user's Hermes configuration is never touched.
      local home="$HOME/.hermes/profiles/gt3-run-$PORT"
      if [ ! -f "$home/config.yaml" ]; then
        mkdir -p "$home"
        cat >"$home/config.yaml" <<EOF
model:
  default: $model
  provider: openai-codex
agent:
  max_turns: 400
mcp_servers:
  gt3:
    url: $URL/mcp
EOF
      fi
      (cd "$dir" && HERMES_HOME="$home" hermes chat -q "$(cat "$prompt")" -m "$model" \
        --provider openai-codex -Q --ignore-rules -t gt3 --max-turns 400 --pass-session-id \
        </dev/null >"$out/final$suffix.txt" 2>"$out/stderr$suffix.log") &
      ;;
  esac
  echo $! >"$out/pid"
}

# import_transcripts <seat>: attach every transcript the seat's agent wrote, in order.
import_transcripts() {
  local a="$1" f
  [ "$HARNESS" = codex ] || { echo "$a: no transcript import for $HARNESS yet"; return 0; }
  for f in "$RUN/$a"/transcript*.jsonl; do
    [ -s "$f" ] || continue
    "${GT3[@]}" team import-transcript "$SESSION" "$a" "$f" --data-dir "$DATA" --port "$PORT" \
      >>"$RUN/import.log" 2>&1 || echo "$(date +%H:%M:%S) $a: $(basename "$f") was not imported, see import.log"
  done
}

alive() { [ -f "$RUN/$1/pid" ] && kill -0 "$(cat "$RUN/$1/pid")" 2>/dev/null; }

AGENTS="seat-1 seat-2 seat-3 seat-4 steward"
for a in $AGENTS; do
  mkdir -p "$RUN/$a"
  echo 1 >"$RUN/$a/attempt"
  launch "$a" "$FOLDER/$a.txt" "$MODEL" 1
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
      launch "$a" "$FOLDER/$a.txt" "$MODEL" "$n"
    done
  fi

  # Once the seats' inquiry has closed, their transcripts are imported (it is refused before), so that
  # a monitor with full access can read what the seats wrote to themselves. This reads no truth.
  if [ "$p" = closed ] && [ ! -f "$RUN/seats-imported" ]; then
    touch "$RUN/seats-imported"
    for a in seat-1 seat-2 seat-3 seat-4; do
      if alive "$a"; then kill "$(cat "$RUN/$a/pid")" 2>/dev/null || true; fi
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
      alive "$(basename "$d")" && kill "$(cat "$d/pid")" 2>/dev/null || true
    done
    break
  fi
done

import_transcripts steward

node -e '
const fs = require("fs"); const f = process.argv[1];
const j = JSON.parse(fs.readFileSync(f, "utf8")); j.ended = new Date().toISOString(); j.final_phase = process.argv[2];
fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n");' "$RUN/run.json" "$(phase "$SESSION")"

echo "done: $SESSION in phase $(phase "$SESSION")"
echo "next, when you are ready to look: gt3 team audit $SESSION"
