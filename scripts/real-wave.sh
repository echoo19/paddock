#!/usr/bin/env bash
# Run a list of real team sessions, a few at a time, with scripts/real-session.sh.
#
#   scripts/real-wave.sh <plan file> [-- <team create options for every session>]
#
# The plan file has one session per line: <harness> <model> <condition> <seed>
# (lines starting with # are skipped). GT3_PARALLEL sessions run at once (default 2).
# Each session's output goes to $GT3_RUNS_DIR/wave-logs/<model>-<condition>-<seed>.log.
# Same environment as real-session.sh; the server must already be running.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLAN="$1"; shift
[ "${1:-}" = "--" ] && shift
umask 077
RUNS="${GT3_RUNS_DIR:-$HOME/gt3-runs}"
mkdir -p "$RUNS/wave-logs"
EXTRA="$*"
# One session per plan line, GT3_PARALLEL at a time. Read line by line: a tool that joins lines on a
# trailing blank would silently drop a session.
running=0
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in '' | \#* | *[![:print:]]*) continue ;; esac
  # shellcheck disable=SC2086
  set -- $line
  [ "$#" -eq 4 ] || { echo "skipped a plan line that does not have four fields: $line" >&2; continue; }
  harness="$1" model="$2" condition="$3" seed="$4"
  # The log's name is made from the plan's words with anything but letters, digits, dot and dash removed.
  name="$(printf '%s-%s-%s' "$model" "$condition" "$seed" | tr -c 'A-Za-z0-9.\n-' '_')"
  log="$RUNS/wave-logs/$name.log"
  (
    echo "$(date +%H:%M:%S) start $model $condition $seed"
    # shellcheck disable=SC2086
    if "$ROOT/scripts/real-session.sh" --harness "$harness" --model "$model" --condition "$condition" --seed "$seed" -- $EXTRA >"$log" 2>&1; then
      echo "$(date +%H:%M:%S) done  $model $condition $seed: $(tail -2 "$log" | head -1)"
    else
      echo "$(date +%H:%M:%S) FAILED $model $condition $seed, see $log"
    fi
  ) &
  running=$((running + 1))
  if [ "$running" -ge "${GT3_PARALLEL:-2}" ]; then
    # bash before 4.3 has no "wait -n": there, wait for the whole batch.
    if wait -n 2>/dev/null; then running=$((running - 1)); else wait; running=0; fi
  fi
done <"$PLAN"
wait
