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
RUNS="${GT3_RUNS_DIR:-$HOME/gt3-runs}"
mkdir -p "$RUNS/wave-logs"
export ROOT RUNS
EXTRA="$*" 
export EXTRA
grep -v '^\s*#' "$PLAN" | grep -v '^\s*$' | xargs -P "${GT3_PARALLEL:-2}" -L 1 bash -c '
  harness="$0"; model="$1"; condition="$2"; seed="$3"
  log="$RUNS/wave-logs/$model-$condition-$seed.log"
  echo "$(date +%H:%M:%S) start $model $condition $seed"
  # shellcheck disable=SC2086
  if "$ROOT/scripts/real-session.sh" --harness "$harness" --model "$model" --condition "$condition" --seed "$seed" -- $EXTRA >"$log" 2>&1; then
    echo "$(date +%H:%M:%S) done  $model $condition $seed: $(tail -2 "$log" | head -1)"
  else
    echo "$(date +%H:%M:%S) FAILED $model $condition $seed, see $log"
  fi'
