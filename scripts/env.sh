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

export PADDOCK_ROOT="$_pd_here"
export PADDOCK_TOOLCHAIN="${PADDOCK_TOOLCHAIN:-$_pd_main/.toolchain}"

if [ -d "$PADDOCK_TOOLCHAIN/cargo/bin" ]; then
  export RUSTUP_HOME="$PADDOCK_TOOLCHAIN/rustup"
  export CARGO_HOME="$PADDOCK_TOOLCHAIN/cargo"
  export PATH="$CARGO_HOME/bin:$PATH"
fi
if [ -d "$PADDOCK_TOOLCHAIN/node/node_modules/.bin" ]; then
  export PATH="$PADDOCK_TOOLCHAIN/node/node_modules/.bin:$PATH"
fi
if [ -d "$PADDOCK_TOOLCHAIN" ]; then
  # pnpm 12 reads PNPM_CONFIG_*; older versions read npm_config_*.
  export npm_config_store_dir="$PADDOCK_TOOLCHAIN/pnpm-store"
  export PNPM_CONFIG_STORE_DIR="$PADDOCK_TOOLCHAIN/pnpm-store"
  export PNPM_CONFIG_CACHE_DIR="$PADDOCK_TOOLCHAIN/pnpm-cache"
  export PNPM_CONFIG_UPDATE_NOTIFIER=false
  export npm_config_cache="$PADDOCK_TOOLCHAIN/npm-cache"
  export PLAYWRIGHT_BROWSERS_PATH="$PADDOCK_TOOLCHAIN/ms-playwright"
  export COREPACK_ENABLE_STRICT=0
fi

unset _pd_here _pd_main _pd_common
