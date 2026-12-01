#!/usr/bin/env bash
# Installs the build toolchain into .toolchain/ inside the repo. Nothing is
# written outside the project directory and no shell profile is modified.
#
# Installs only what is missing from PATH:
#   - Rust stable (+ rustfmt, clippy, wasm32-unknown-unknown target)
#   - wasm-bindgen-cli (version pinned in scripts/versions.env)
#   - pnpm
#
# Usage: scripts/bootstrap.sh [--force]   (--force installs local copies even
#        when a system tool is already on PATH)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck disable=SC1091
[ -f "$ROOT/scripts/versions.env" ] && source "$ROOT/scripts/versions.env"
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

TC="${GT3_TOOLCHAIN:-$ROOT/.toolchain}"
mkdir -p "$TC"
export RUSTUP_HOME="$TC/rustup"
export CARGO_HOME="$TC/cargo"
export npm_config_cache="$TC/npm-cache"
export PATH="$CARGO_HOME/bin:$TC/node/node_modules/.bin:$PATH"

need() { [ "$FORCE" = 1 ] || ! command -v "$1" >/dev/null 2>&1; }

# Windows (Git Bash) without MSVC: the windows-gnu host, LLVM's dlltool and rust-lld as the
# linker (see env.sh). wasm-bindgen is built without TLS, which it does not need to make bindings.
WB_FEATURES=()
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*)
    TC="$(cygpath -u "$TC")"
    export RUSTUP_HOME="$TC/rustup" CARGO_HOME="$TC/cargo"
    export PATH="$CARGO_HOME/bin:$TC/win-bin:$PATH"
    export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=rust-lld
    export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS="-C linker-flavor=ld.lld"
    WB_FEATURES=(--no-default-features)
    if need cargo; then
      echo "==> installing Rust (windows-gnu host) into $TC"
      curl --proto '=https' --tlsv1.2 -sSfL -o "$TC/rustup-init.exe" \
        https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-gnu/rustup-init.exe
      "$TC/rustup-init.exe" -y --no-modify-path --profile minimal \
        --default-host x86_64-pc-windows-gnu --default-toolchain "${RUST_TOOLCHAIN:-stable}" \
        --component rustfmt --component clippy --target wasm32-unknown-unknown
      rm -f "$TC/rustup-init.exe"
    fi
    rustup component add llvm-tools
    mkdir -p "$TC/win-bin"
    # llvm-ar acts as llvm-dlltool when its file is named dlltool.
    cp "$(cygpath -u "$(rustc --print sysroot)")/lib/rustlib/x86_64-pc-windows-gnu/bin/llvm-ar.exe" \
      "$TC/win-bin/dlltool.exe"
    ;;
esac

if need cargo; then
  echo "==> installing Rust stable into $TC"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs -o "$TC/rustup-init.sh"
  sh "$TC/rustup-init.sh" -y --no-modify-path --profile minimal \
    --default-toolchain "${RUST_TOOLCHAIN:-stable}" \
    --component rustfmt --component clippy \
    --target wasm32-unknown-unknown
  rm -f "$TC/rustup-init.sh"
else
  echo "==> cargo found: $(command -v cargo)"
  rustup target add wasm32-unknown-unknown 2>/dev/null || true
fi

want_wb="${WASM_BINDGEN_VERSION:-}"
have_wb="$(wasm-bindgen --version 2>/dev/null | awk '{print $2}' || true)"
if [ -z "$have_wb" ] || { [ -n "$want_wb" ] && [ "$have_wb" != "$want_wb" ]; }; then
  echo "==> installing wasm-bindgen-cli ${want_wb:-latest}"
  if [ -n "$want_wb" ]; then
    cargo install wasm-bindgen-cli --version "$want_wb" --locked ${WB_FEATURES[@]+"${WB_FEATURES[@]}"} --root "$CARGO_HOME"
  else
    cargo install wasm-bindgen-cli --locked ${WB_FEATURES[@]+"${WB_FEATURES[@]}"} --root "$CARGO_HOME"
  fi
else
  echo "==> wasm-bindgen found: $have_wb"
fi

if need pnpm; then
  echo "==> installing pnpm into $TC/node"
  mkdir -p "$TC/node"
  npm install --prefix "$TC/node" --no-fund --no-audit "pnpm@${PNPM_VERSION:-latest}"
else
  echo "==> pnpm found: $(command -v pnpm)"
fi

echo "==> done. Run: source scripts/env.sh"
