#!/usr/bin/env bash
# Ask GPT 6.2 Astra (through the Codex CLI) for an independent review or a
# second opinion. Read-only: Codex can read the repo but cannot edit files,
# run builds, or push. The answer is printed and saved under .tmp/codex/.
#
#   scripts/ask-codex.sh "question or review request"
#   scripts/ask-codex.sh < prompt.txt
#   CODEX_EFFORT=medium scripts/ask-codex.sh "quick question"
#   CODEX_IMAGES="a.png b.png" scripts/ask-codex.sh "review these screens"
#
# This is an out-of-band advisor for the people and agents building Project: GT3.
# Nothing in the product, its tests, or check.sh may call it.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if ! command -v codex >/dev/null 2>&1; then
  echo "codex CLI not found on PATH" >&2
  exit 127
fi

if [ "$#" -gt 0 ]; then
  PROMPT="$*"
else
  PROMPT="$(cat)"
fi

OUT_DIR="$ROOT/.tmp/codex"
mkdir -p "$OUT_DIR"
OUT="$OUT_DIR/$(date +%Y%m%d-%H%M%S)-$$.md"

PREAMBLE="You are an independent reviewer for Project: GT3, the project in this directory. You have read-only access. Read CLAUDE.md, SPEC.md and BUILD.md for context as needed. Be concrete: cite file paths and line numbers, say how each problem would show up, and rank findings by severity. Do not pad with praise or style nits. If you find nothing wrong in an area, say so in one line.

"

# CODEX_IMAGES: space-separated image paths to attach (screenshots, filmstrips).
IMAGE_ARGS=()
for img in ${CODEX_IMAGES:-}; do
  [ -f "$img" ] || { echo "image not found: $img" >&2; exit 2; }
  IMAGE_ARGS+=(-i "$img")
done

# The prompt goes in on stdin: -i takes several files and would otherwise
# swallow a prompt argument that follows it.
printf '%s' "${PREAMBLE}${PROMPT}" | codex exec \
  -m "${CODEX_MODEL:-gpt-6.2-astra}" \
  -c model_reasoning_effort="\"${CODEX_EFFORT:-high}\"" \
  -s read-only --ephemeral --color never \
  -C "$ROOT" -o "$OUT" \
  ${IMAGE_ARGS[@]+"${IMAGE_ARGS[@]}"} >"$OUT.log" 2>&1 || {
  echo "codex failed, see $OUT.log" >&2
  tail -20 "$OUT.log" >&2
  exit 1
}

cat "$OUT"
echo
echo "(saved to ${OUT#"$ROOT"/})"
