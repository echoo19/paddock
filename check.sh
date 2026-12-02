#!/usr/bin/env bash
# Format, lint, build and test everything. Exits non-zero on the first failure.
#   ./check.sh          everything, including the slow gate and e2e suites
#   ./check.sh quick    skips the gate and e2e suites
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
# Tests write scratch files under .tmp/, which a fresh clone lacks.
mkdir -p .tmp
# shellcheck disable=SC1091
source scripts/env.sh

MODE="${1:-full}"
case "$MODE" in
  full | quick) ;;
  *) echo "usage: ./check.sh [quick]" >&2; exit 2 ;;
esac

for tool in cargo wasm-bindgen pnpm node; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "missing tool: $tool. Run scripts/bootstrap.sh first." >&2
    exit 1
  fi
done

STEP_NAMES=()
STEP_SECS=()
step() {
  local name="$1"
  shift
  printf '\n==> %s\n' "$name"
  local t0=$SECONDS
  if ! "$@"; then
    printf '\nFAILED: %s\n' "$name" >&2
    exit 1
  fi
  STEP_NAMES+=("$name")
  STEP_SECS+=("$((SECONDS - t0))")
}

step "install JS dependencies" pnpm install --frozen-lockfile --prefer-offline

step "rust format" cargo fmt --all -- --check
step "rust lint" cargo clippy --workspace --all-targets -- -D warnings
step "generated types are current" pnpm codegen:check
step "ts format" pnpm format:check
step "ts lint" pnpm lint

step "build wasm simulator" scripts/build-wasm.sh
step "wasm smoke test" node crates/sim-wasm/smoke.mjs
step "build ts packages" pnpm build
step "build the lab trainer (gt3-train)" cargo build --release -p sim-core --bin gt3-train
step "ts typecheck" pnpm typecheck

# Release builds keep the physics-heavy tests fast. tests/sim-gates is slow and runs in full mode only.
step "rust tests" cargo test --release --workspace --exclude sim-gates
step "ts unit tests (includes schema validation of examples, rules, tracks)" pnpm test

if [ "$MODE" = "full" ]; then
  step "rust gate tests" cargo test --release -p sim-gates
  # Each gate worker starts its own servers; an uncapped pool runs out of memory on many cores.
  step "gate, golden, and exploit tests" pnpm test:gates --maxWorkers="${GT3_GATE_WORKERS:-6}"
  step "e2e tests" pnpm test:e2e
  step "web browser tests (app and offline showcase)" pnpm --filter @gt3/web run e2e
  # Last and alone: these measure wall time and fail on a busy machine.
  step "serial: race speed on WASM, timed exploit attacks" pnpm --filter @gt3/tests run test:speed
fi

printf '\n==> summary (%s)\n' "$MODE"
for i in "${!STEP_NAMES[@]}"; do
  printf '  ok  %4ss  %s\n' "${STEP_SECS[$i]}" "${STEP_NAMES[$i]}"
done
if [ "$MODE" = "quick" ]; then
  echo "quick mode: gate and e2e suites were NOT run."
fi
echo "check.sh: all green"
