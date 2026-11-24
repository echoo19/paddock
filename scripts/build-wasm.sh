#!/usr/bin/env bash
# Builds the simulator to crates/sim-wasm/pkg (wasm-bindgen, nodejs target).
# Safe to run repeatedly. Exits non-zero on any failure.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/env.sh
source "$ROOT/scripts/env.sh"
set -euo pipefail
cd "$ROOT"

# The CLI must match the wasm-bindgen crate version pinned in Cargo.toml exactly.
expected="$(sed -n 's/^wasm-bindgen = "=\(.*\)"$/\1/p' Cargo.toml)"
actual="$(wasm-bindgen --version | awk '{print $2}')"
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
  echo "build-wasm: wasm-bindgen CLI is ${actual:-missing}, Cargo.toml pins ${expected:-nothing}" >&2
  exit 1
fi

cargo build --profile wasm --target wasm32-unknown-unknown -p sim-wasm

target_dir="${CARGO_TARGET_DIR:-$ROOT/target}"
wasm="$target_dir/wasm32-unknown-unknown/wasm/sim_wasm.wasm"
out="$ROOT/crates/sim-wasm/pkg"

rm -rf "$out"
wasm-bindgen --target nodejs --out-dir "$out" "$wasm"

# wasm-bindgen's nodejs output is CommonJS. Mark the directory so Node treats it as such even
# if an enclosing package.json sets "type": "module".
cat > "$out/package.json" <<'JSON'
{
  "name": "sim-wasm",
  "private": true,
  "type": "commonjs",
  "main": "sim_wasm.js",
  "types": "sim_wasm.d.ts"
}
JSON

bytes="$(wc -c < "$out/sim_wasm_bg.wasm" | tr -d ' ')"
echo "build-wasm: wrote $out (sim_wasm_bg.wasm: $bytes bytes, $((bytes / 1024)) KiB)"
