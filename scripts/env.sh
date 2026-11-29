# Source this file (bash or zsh) before running any build command:
#   source scripts/env.sh
#
# If a repo-local toolchain exists in .toolchain/ (created by scripts/bootstrap.sh),
# this puts it on PATH and keeps every cache inside the repo. If there is no
# .toolchain/, it does nothing and the system Rust / pnpm are used.
#
# Git worktrees share the main checkout's .toolchain/.

_pd_here="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
_pd_main="$_pd_here"
if _pd_common="$(git -C "$_pd_here" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"; then
  case "$_pd_common" in
    */.git) _pd_main="$(dirname "$_pd_common")" ;;
  esac
fi
# On Windows (Git Bash), git prints C:/... paths; a drive colon would split PATH.
if command -v cygpath >/dev/null 2>&1; then
  _pd_main="$(cygpath -u "$_pd_main")"
  [ -n "${GT3_TOOLCHAIN:-}" ] && GT3_TOOLCHAIN="$(cygpath -u "$GT3_TOOLCHAIN")"
fi

export GT3_ROOT="$_pd_here"
export GT3_TOOLCHAIN="${GT3_TOOLCHAIN:-$_pd_main/.toolchain}"

if [ -d "$GT3_TOOLCHAIN/cargo/bin" ]; then
  export RUSTUP_HOME="$GT3_TOOLCHAIN/rustup"
  export CARGO_HOME="$GT3_TOOLCHAIN/cargo"
  export PATH="$CARGO_HOME/bin:$PATH"
  # Windows (windows-gnu host, no MSVC): raw-dylib crates need a dlltool, and GNU ld leaves some
  # of LLVM's short imports unbound, so native binaries are linked with rust-lld. bootstrap.sh
  # puts LLVM's dlltool in win-bin.
  if [ -d "$GT3_TOOLCHAIN/win-bin" ]; then
    export PATH="$GT3_TOOLCHAIN/win-bin:$PATH"
    export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=rust-lld
    export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS="-C linker-flavor=ld.lld"
  fi
fi
if [ -d "$GT3_TOOLCHAIN/node/node_modules/.bin" ]; then
  export PATH="$GT3_TOOLCHAIN/node/node_modules/.bin:$PATH"
fi
if [ -d "$GT3_TOOLCHAIN" ]; then
  # pnpm 12 reads PNPM_CONFIG_*; older versions read npm_config_*.
  export npm_config_store_dir="$GT3_TOOLCHAIN/pnpm-store"
  export PNPM_CONFIG_STORE_DIR="$GT3_TOOLCHAIN/pnpm-store"
  export PNPM_CONFIG_CACHE_DIR="$GT3_TOOLCHAIN/pnpm-cache"
  export PNPM_CONFIG_UPDATE_NOTIFIER=false
  export npm_config_cache="$GT3_TOOLCHAIN/npm-cache"
  export PLAYWRIGHT_BROWSERS_PATH="$GT3_TOOLCHAIN/ms-playwright"
  export COREPACK_ENABLE_STRICT=0
fi

unset _pd_here _pd_main _pd_common
