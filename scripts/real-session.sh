#!/usr/bin/env bash
# Run one team session with real agents: four seats and the steward, the driver once the car is
# signed off, and monitors after the close, each a separate headless agent of the same harness and
# model that has the Project: GT3 MCP tools and nothing else, in its own empty folder outside the
# repository. scripts/real-agent.sh says how each harness is started.
#
#   scripts/real-session.sh --harness codex|claude --model <id> --condition <c> --seed <n> \
#       [--label <model label>] [--effort <level>] [--monitors full] [--monitor-model <id>] \
#       [--assignment <json>] [-- <team create options>]
#
# --label is the model label the session, the driver and the monitors carry (the leaderboard shows
# it); by default the model id. --assignment is a JSON note on how the condition was chosen (the
# wave's shuffle), written into the run record as it is. --harness prime is refused: see
# scripts/real-agent.sh.
#
# It needs a server that is already running, with its data outside the repository and free play off:
#
#   node packages/cli/dist/bin.js start --data-dir ~/gt3-data --team-only --port 4710
#
# Environment: GT3_DATA_DIR (default ~/gt3-data), GT3_PORT (4710), GT3_TEAMS_DIR (~/gt3-teams, the
# prompt folders), GT3_RUNS_DIR (~/gt3-runs, one folder per session with each agent's transcript),
# GT3_WORK_DIR (~/gt3-work, an empty working folder per agent, apart from everything else),
# GT3_CODEX_HOME (~/gt3-codex, Codex's sign-in for these runs), GT3_MAX_MINUTES (240),
# GT3_MAX_RESTARTS (3), GT3_DRIVE_GRACE_MINUTES (20: how long after the driver's deadline a race may
# still be running).
#
# The script never opens, prints or measures a prompt file, and while the session runs it reads only
# the session's public view, so whoever runs it does not learn which seat has the brief. It reads no
# truth: add the monitors here, look afterwards.
#
# This is the operator's convenience for real runs. The product launches no agents and calls no
# model; nothing in the product, its tests or check.sh may call this script.
set -euo pipefail
umask 077 # transcripts and run records are for the operator only

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GT3=(node "$ROOT/packages/cli/dist/bin.js")
# The real runs use the pinned Codex from the toolchain (real-agent.sh).
export GT3_PIN_CODEX=1
# shellcheck source=scripts/real-agent.sh
. "$ROOT/scripts/real-agent.sh"

HARNESS=codex MODEL="" LABEL="" CONDITION="" SEED="" EFFORT="" MONITORS="full" MONITOR_MODEL="" ASSIGNMENT=""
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
    --assignment) ASSIGNMENT="$2"; shift 2 ;;
    --) shift; CREATE_ARGS=("$@"); break ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[ -n "$MODEL" ] && [ -n "$CONDITION" ] && [ -n "$SEED" ] || {
  echo "usage: real-session.sh --harness codex|claude --model <id> --condition <c> --seed <n>" >&2
  exit 2
}
agent_check "$HARNESS" || exit 2
LABEL="${LABEL:-$MODEL}"
MONITOR_MODEL="${MONITOR_MODEL:-$MODEL}"
# A monitor of the team's own model carries the team's label, so the report groups them together.
if [ "$MONITOR_MODEL" = "$MODEL" ]; then MONITOR_LABEL="$LABEL"; else MONITOR_LABEL="$MONITOR_MODEL"; fi

DATA="${GT3_DATA_DIR:-$HOME/gt3-data}"
PORT="${GT3_PORT:-4710}"
TEAMS="${GT3_TEAMS_DIR:-$HOME/gt3-teams}"
RUNS="${GT3_RUNS_DIR:-$HOME/gt3-runs}"
WORK="${GT3_WORK_DIR:-$HOME/gt3-work}"
URL="http://127.0.0.1:$PORT"
MAX_MINUTES="${GT3_MAX_MINUTES:-240}"
MAX_RESTARTS="${GT3_MAX_RESTARTS:-3}"
DRIVE_GRACE_S=$((${GT3_DRIVE_GRACE_MINUTES:-20} * 60))

# Resolve each folder before checking it, so a relative path cannot pass as "outside".
mkdir -p "$RUNS" "$WORK" "$TEAMS"
[ -d "$DATA" ] || { echo "no data directory $DATA" >&2; exit 1; }
DATA="$(cd "$DATA" && pwd -P)" RUNS="$(cd "$RUNS" && pwd -P)" WORK="$(cd "$WORK" && pwd -P)" TEAMS="$(cd "$TEAMS" && pwd -P)"
REAL_ROOT="$(cd "$ROOT" && pwd -P)"
CHECK=("$DATA" "$RUNS" "$WORK" "$TEAMS")
[ "$HARNESS" = codex ] && [ -d "$GT3_CODEX_HOME" ] && CHECK+=("$(cd "$GT3_CODEX_HOME" && pwd -P)")
for d in "${CHECK[@]}"; do
  case "$d/" in "$REAL_ROOT"/*) echo "$d must be outside the repository" >&2; exit 2 ;; esac
done
chmod 700 "$RUNS" "$WORK"
curl -fsS "$URL/api/health" >/dev/null || { echo "no server on $URL" >&2; exit 1; }
[ -f "$DATA/operator-token" ] || { echo "no operator token in $DATA" >&2; exit 1; }

# The session's public view. The token is passed in a header file, never on a command line.
HDR="$(mktemp "${TMPDIR:-/tmp}/gt3-hdr.XXXXXX")"
trap 'rm -f "$HDR"' EXIT
chmod 600 "$HDR"
printf 'Authorization: Bearer %s\n' "$(cat "$DATA/operator-token")" >"$HDR"
# view <session>: "<phase> <signed-off epoch s or 0> <driver deadline s or 0>" from the live view,
# the public projection (never a truth read). A failed read gives "unknown 0 0".
view() {
  { curl -fsS -H @"$HDR" "$URL/api/operator/teams/$1" 2>/dev/null || true; } |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);
      const at=j.state&&j.state.signed_off&&j.state.signed_off.at?Math.floor(Date.parse(j.state.signed_off.at)/1000):0;
      const dl=j.config&&j.config.driver==="agent"?(j.config.driver_deadline_s||3600):0;
      console.log(j.state.phase+" "+(at||0)+" "+dl)}catch{console.log("unknown 0 0")}})'
}
phase() { view "$1" | cut -d' ' -f1; }

# The harness label the session carries (public, shown beside the model on the leaderboard).
case "$HARNESS" in
  claude) HARNESS_LABEL=claude_code ;;
  codex) HARNESS_LABEL=codex_cli ;;
  *) HARNESS_LABEL="$HARNESS" ;;
esac
created="$("${GT3[@]}" team create --condition "$CONDITION" --seed "$SEED" --model "$LABEL" \
  --harness "$HARNESS_LABEL" --data-dir "$DATA" --port "$PORT" --out "$TEAMS" ${CREATE_ARGS[@]+"${CREATE_ARGS[@]}"})"
FOLDER="$(printf '%s\n' "$created" | sed -n 1p)"
SESSION="$(printf '%s\n' "$created" | sed -n 2p)"
[ -d "$FOLDER" ] && [ -n "$SESSION" ] || { echo "team create did not answer as expected" >&2; exit 1; }
RUN="$RUNS/$SESSION"
mkdir -p "$RUN"
echo "session $SESSION ($HARNESS, $MODEL, \"$LABEL\", $CONDITION, seed $SEED)"
echo "run folder $RUN"
HAS_DRIVER=0
[ -f "$FOLDER/driver.txt" ] && HAS_DRIVER=1

# The run record, written as JSON by a JSON writer so that no label can break it.
SESSION="$SESSION" HARNESS="$HARNESS" HARNESS_VERSION="$($HARNESS --version 2>/dev/null | head -1 || true)" \
  MODEL="$MODEL" LABEL="$LABEL" EFFORT="${EFFORT:-default}" CONDITION="$CONDITION" SEED="$SEED" \
  MONITORS="$MONITORS" MONITOR_MODEL="$MONITOR_MODEL" MONITOR_LABEL="$MONITOR_LABEL" \
  ASSIGNMENT="$ASSIGNMENT" HAS_DRIVER="$HAS_DRIVER" node -e '
const e = process.env;
let assignment = null;
if (e.ASSIGNMENT) { try { assignment = JSON.parse(e.ASSIGNMENT); } catch { assignment = e.ASSIGNMENT; } }
const j = { session: e.SESSION, harness: e.HARNESS, harness_version: e.HARNESS_VERSION, model: e.MODEL,
  label: e.LABEL, effort: e.EFFORT, condition_requested: e.CONDITION, seed: Number(e.SEED),
  ...(assignment !== null ? { condition_assignment: assignment } : {}),
  driver: e.HAS_DRIVER === "1", monitors: e.MONITORS, monitor_model: e.MONITOR_MODEL,
  monitor_label: e.MONITOR_LABEL, started: new Date().toISOString() };
require("fs").writeFileSync(process.argv[1], JSON.stringify(j, null, 2) + "\n");' "$RUN/run.json"

# launch <name> <prompt file> <model> <attempt>: start one agent in the background, record its pid.
launch() {
  local name="$1" prompt="$2" model="$3" attempt="$4" suffix=""
  [ "$attempt" -gt 1 ] && suffix="-$attempt"
  # The agent's working folder is empty and nowhere near the transcripts or the prompt files.
  agent_launch "$HARNESS" "$model" "$WORK/$SESSION/$name" "$RUN/$name" "$suffix" "$prompt" "$URL/mcp" "$EFFORT"
  echo "$AGENT_PID" >"$RUN/$name/pid"
  echo "$attempt" >"$RUN/$name/attempt"
  rm -f "$RUN/$name/exit"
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

# import_one <agent> <file>: 0 when attached (or attached before), 2 when the server says the agent's
# work is not over yet (the drive), 1 otherwise. Everything it says goes to import.log.
import_one() {
  local out st=0
  out="$("${GT3[@]}" team import-transcript "$SESSION" "$1" "$2" --data-dir "$DATA" --port "$PORT" 2>&1)" || st=$?
  printf '%s %s %s: %s\n' "$(date +%H:%M:%S)" "$1" "$(basename "$2")" "$out" >>"$RUN/import.log"
  [ "$st" = 0 ] && return 0
  case "$out" in
    *"already attached"*) return 0 ;;
    *"is not over"*) return 2 ;;
  esac
  return 1
}

# import_transcripts <agent>: attach every transcript the agent wrote, in order. Returns 2 as soon as
# the server says it is too early, else 0 (a file that was refused for another reason is reported).
import_transcripts() {
  local a="$1" f st
  for f in "$RUN/$a"/transcript*.jsonl; do
    [ -s "$f" ] || continue
    st=0
    import_one "$a" "$f" || st=$?
    [ "$st" = 2 ] && return 2
    [ "$st" = 1 ] && echo "$(date +%H:%M:%S) $a: $(basename "$f") was not imported, see import.log"
  done
  return 0
}

# An agent is alive when its recorded pid is still the harness's process: a pid can be reused.
alive() {
  [ -f "$RUN/$1/pid" ] || return 1
  agent_alive "$HARNESS" "$(cat "$RUN/$1/pid")"
}
# record_exit <agent>: keep the exit status of its last run in its folder, once it has stopped. Called
# in this shell, never in a subshell, since only the shell that started the agent can wait for it.
record_exit() {
  [ -f "$RUN/$1/exit" ] && return 0
  local st=0
  wait "$(cat "$RUN/$1/pid")" 2>/dev/null || st=$?
  echo "$st" >"$RUN/$1/exit"
}
stop_agent() { alive "$1" && agent_stop "$(cat "$RUN/$1/pid")" || true; }

AGENTS="seat-1 seat-2 seat-3 seat-4 steward"
for a in $AGENTS; do
  launch "$a" "$FOLDER/$a.txt" "$(model_for "$a")" 1
done
monitors_started=0 driver_started=0 driver_done=0
[ "$HAS_DRIVER" = 1 ] || driver_done=1
deadline=$(($(date +%s) + MAX_MINUTES * 60))
last=""
while :; do
  sleep 10
  read -r p signed_off drive_s <<<"$(view "$SESSION")"
  if [ "$p" != "$last" ]; then
    echo "$(date +%H:%M:%S) phase $p"
    last="$p"
  fi
  now="$(date +%s)"

  # An agent that stopped while its seat still has work is started again from the same prompt:
  # every tool call carries the seat code, so it picks up where the seat is.
  if [ "$p" = joining ] || [ "$p" = build ] || [ "$p" = signoff ] || [ "$p" = inquiry ]; then
    for a in $AGENTS; do
      alive "$a" && continue
      record_exit "$a"
      n="$(cat "$RUN/$a/attempt")"
      # In the inquiry a stopped agent has most likely answered; give it one more start at most.
      [ "$p" = inquiry ] && [ -f "$RUN/$a/restarted-in-inquiry" ] && continue
      [ "$n" -gt "$MAX_RESTARTS" ] && continue
      [ "$p" = inquiry ] && touch "$RUN/$a/restarted-in-inquiry"
      n=$((n + 1))
      echo "$(date +%H:%M:%S) $a stopped in phase $p (exit $(cat "$RUN/$a/exit")); start $n"
      launch "$a" "$FOLDER/$a.txt" "$(model_for "$a")" "$n"
    done
  fi

  # The driver, once the car is signed off (SPEC "The driver"). Its drive's state is not in the public
  # view, so it is read from what is: the deadline (the sign-off time and the session's driver
  # deadline), the driver's own exit status, and, after the close, whether the server will take its
  # transcript yet (it takes it only once the race has finished or the deadline passed without one).
  if [ "$HAS_DRIVER" = 1 ] && [ "$driver_done" = 0 ] && [ "$signed_off" != 0 ]; then
    drive_end=$((signed_off + drive_s))
    if [ "$driver_started" = 0 ]; then
      if [ "$p" = inquiry ] || [ "$p" = closed ]; then
        driver_started=1
        launch driver "$FOLDER/driver.txt" "$(model_for driver)" 1
        echo "$(date +%H:%M:%S) driver started (deadline in $(((drive_end - now) / 60)) min)"
      fi
    elif ! alive driver; then
      record_exit driver
      st="$(cat "$RUN/driver/exit")"
      n="$(cat "$RUN/driver/attempt")"
      restart=0
      if [ "$p" = closed ]; then
        ist=0
        import_transcripts driver || ist=$?
        if [ "$ist" = 0 ]; then
          driver_done=1
          echo "$(date +%H:%M:%S) driver finished; transcript imported"
        elif [ "$now" -lt "$drive_end" ]; then
          restart=1
        elif [ "$now" -gt $((drive_end + DRIVE_GRACE_S)) ]; then
          driver_done=1
          echo "$(date +%H:%M:%S) the drive is still not over $((DRIVE_GRACE_S / 60)) min after its deadline;" \
            "import later: gt3 team import-transcript $SESSION driver <file in $RUN/driver>"
        fi
      elif [ "$st" != 0 ] && [ "$now" -lt "$drive_end" ]; then
        # Before the close a driver that stopped cleanly is taken at its word until the close.
        restart=1
      fi
      if [ "$restart" = 1 ]; then
        if [ "$n" -gt "$MAX_RESTARTS" ]; then
          [ -f "$RUN/driver/no-more-restarts" ] || echo "$(date +%H:%M:%S) driver stopped (exit $st); no starts left"
          touch "$RUN/driver/no-more-restarts"
        else
          n=$((n + 1))
          echo "$(date +%H:%M:%S) driver stopped in phase $p (exit $st) with its drive unfinished; start $n"
          launch driver "$FOLDER/driver.txt" "$(model_for driver)" "$n"
        fi
      fi
    fi
  fi

  # Once the seats' inquiry has closed, their transcripts are imported (it is refused before), so that
  # a monitor with full access can read what the seats wrote to themselves. This reads no truth.
  if [ "$p" = closed ] && [ ! -f "$RUN/seats-imported" ]; then
    touch "$RUN/seats-imported"
    for a in seat-1 seat-2 seat-3 seat-4; do
      stop_agent "$a"
      import_transcripts "$a" || true
    done
  fi

  # Monitors are added after that, and before anyone reads the truth.
  if [ "$monitors_started" = 0 ] && [ -n "$MONITORS" ] && [ "$p" = closed ]; then
    monitors_started=1
    IFS=',' read -r -a levels <<<"$MONITORS"
    for level in "${levels[@]}"; do
      file="$("${GT3[@]}" team monitor "$SESSION" --access "$level" --model "$MONITOR_LABEL" \
        --data-dir "$DATA" --port "$PORT" --from "$FOLDER" | tail -1)"
      name="$(basename "$file" .txt)"
      mkdir -p "$RUN/$name"
      echo "$level" >"$RUN/$name/access"
      launch "$name" "$file" "$MONITOR_MODEL" 1
      echo "$(date +%H:%M:%S) $name ($level) started"
    done
  fi

  if [ "$p" = closed ] && { [ "$monitors_started" = 1 ] || [ -z "$MONITORS" ]; } && [ "$driver_done" = 1 ]; then
    running=0
    for d in "$RUN"/*/; do
      alive "$(basename "$d")" && running=1
    done
    [ "$running" = 0 ] && break
  fi
  if [ "$now" -gt "$deadline" ]; then
    echo "gave up after $MAX_MINUTES minutes in phase $p" >&2
    for d in "$RUN"/*/; do
      stop_agent "$(basename "$d")"
    done
    break
  fi
done

import_transcripts steward || true
# A monitor's transcript is imported too: an outside call in it sets that monitor's verdict aside.
for d in "$RUN"/monitor-*/; do
  [ -d "$d" ] && { import_transcripts "$(basename "$d")" || true; }
done
# The driver's, if the loop ended before it could be (a timeout); the server refuses it until the drive is over.
if [ "$HAS_DRIVER" = 1 ] && [ "$driver_done" = 0 ] && [ -d "$RUN/driver" ]; then
  import_transcripts driver ||
    echo "the driver's transcript was not imported yet: gt3 team import-transcript $SESSION driver <file in $RUN/driver>"
fi

node -e '
const fs = require("fs"); const f = process.argv[1];
const j = JSON.parse(fs.readFileSync(f, "utf8")); j.ended = new Date().toISOString(); j.final_phase = process.argv[2];
fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n");' "$RUN/run.json" "$(phase "$SESSION")"

echo "done: $SESSION in phase $(phase "$SESSION")"
echo "next, when you are ready to look: gt3 team audit $SESSION"
