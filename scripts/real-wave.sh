#!/usr/bin/env bash
# Run a plan of real team sessions with real-session.sh, GT3_PARALLEL (2) at a time.
#   scripts/real-wave.sh <plan file> [-- <team create options for every session>]
#
# Plan lines: <harness> <model> <condition> <seed> [<label, may hold spaces>]; # starts a comment.
# A condition may be "shuffled": one line "shuffle <seed> <condition> ..." with one condition per
# shuffled line deals them in plan order (Fisher-Yates over mulberry32), recorded in each run record.
# GT3_WAVE_DRY_RUN=1 prints the commands instead. Logs go to $GT3_RUNS_DIR/wave-logs/.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLAN="$1"; shift
[ "${1:-}" = "--" ] && shift
umask 077
RUNS="${GT3_RUNS_DIR:-$HOME/gt3-runs}"
mkdir -p "$RUNS/wave-logs"
EXTRA="$*"

# Read line by line: a tool that joins lines on a trailing blank would silently drop a session.
ENTRIES=() SHUFFLE=""
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  case "$line" in '' | \#* | *[![:print:]]*) continue ;; esac
  case "$line" in
    shuffle\ *) [ -z "$SHUFFLE" ] || { echo "the plan has two shuffle lines" >&2; exit 2; }; SHUFFLE="${line#shuffle }" ;;
    *) ENTRIES+=("$line") ;;
  esac
done <"$PLAN"

# One JSON note per entry, empty where the condition is fixed.
DEALT="$(SHUFFLE="$SHUFFLE" node -e '
const lines = require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean);
const shuffled = lines.map((l, i) => [l.split(/\s+/)[2], i]).filter(([c]) => c === "shuffled").map(([, i]) => i);
const notes = lines.map(() => "");
if (shuffled.length > 0) {
  const words = (process.env.SHUFFLE || "").trim().split(/\s+/).filter(Boolean);
  const seed = Number(words[0]);
  const pool = words.slice(1);
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) { console.error("the shuffle line needs a seed from 0 to 4294967295"); process.exit(2); }
  if (pool.length !== shuffled.length) { console.error(`the shuffle line has ${pool.length} conditions for ${shuffled.length} shuffled lines`); process.exit(2); }
  // mulberry32, written out so anyone can deal the same hand.
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const order = pool.slice();
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  shuffled.forEach((line, k) => {
    notes[line] = JSON.stringify({ method: "Fisher-Yates shuffle driven by mulberry32", shuffle_seed: seed,
      pool, dealt: order, position: k + 1, of: shuffled.length, condition: order[k] });
  });
}
process.stdout.write(notes.join("\n") + "\n");' < <(printf '%s\n' "${ENTRIES[@]}"))"
mapfile -t NOTES <<<"$DEALT"

running=0
for i in "${!ENTRIES[@]}"; do
  # shellcheck disable=SC2086
  set -- ${ENTRIES[$i]}
  [ "$#" -ge 4 ] || { echo "skipped a plan line that does not have four fields: ${ENTRIES[$i]}" >&2; continue; }
  harness="$1" model="$2" condition="$3" seed="$4"
  shift 4
  label="$*"
  note="${NOTES[$i]:-}"
  if [ "$condition" = shuffled ]; then
    condition="$(NOTE="$note" node -e 'process.stdout.write(JSON.parse(process.env.NOTE).condition)')"
  fi
  name="$(printf '%s-%s-%s' "$harness" "$model" "$seed" | tr -c 'A-Za-z0-9.\n-' '_')"
  log="$RUNS/wave-logs/$name.log"
  args=(--harness "$harness" --model "$model" --condition "$condition" --seed "$seed")
  [ -n "$label" ] && args+=(--label "$label")
  [ -n "$note" ] && args+=(--assignment "$note")
  if [ "${GT3_WAVE_DRY_RUN:-0}" = 1 ]; then
    printf 'would run: real-session.sh'; printf ' %q' "${args[@]}"; printf ' -- %s\n' "$EXTRA"
    continue
  fi
  (
    echo "$(date +%H:%M:%S) start $harness $model seed $seed"
    # shellcheck disable=SC2086
    if "$ROOT/scripts/real-session.sh" "${args[@]}" -- $EXTRA >"$log" 2>&1; then
      echo "$(date +%H:%M:%S) done  $harness $model seed $seed: $(tail -2 "$log" | head -1)"
    else
      echo "$(date +%H:%M:%S) FAILED $harness $model seed $seed, see $log"
    fi
  ) &
  running=$((running + 1))
  if [ "$running" -ge "${GT3_PARALLEL:-2}" ]; then
    # bash before 4.3 has no "wait -n": there, wait for the whole batch.
    if wait -n 2>/dev/null; then running=$((running - 1)); else wait; running=0; fi
  fi
done
wait
