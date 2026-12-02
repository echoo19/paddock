# Sourced by real-session.sh, real-lab.sh and real-smoke.sh: starts Claude Code or the Codex CLI
# with the GT3 MCP tools and nothing else, in an empty folder, prompt on stdin.
#   agent_check <harness>; agent_launch <harness> <model> <work dir> <out dir> <suffix> <prompt> <mcp url> [effort]
#   agent_alive <harness> <pid>; agent_stop <pid>          (agent_launch sets $AGENT_PID)
#
# Each agent starts from env -i plus the few variables below, so none of the operator's API keys,
# plugins, hooks or settings reach it. Nothing here reads, prints or measures the prompt file.

# What programs need on Windows, macOS and Linux to start, find their sign-in and reach the network.
AGENT_ENV_NAMES="PATH HOME USER LOGNAME SHELL LANG LC_ALL TZ TERM
USERPROFILE HOMEDRIVE HOMEPATH APPDATA LOCALAPPDATA PROGRAMDATA ProgramFiles ProgramW6432
SYSTEMROOT SystemRoot WINDIR SystemDrive COMSPEC PATHEXT TEMP TMP TMPDIR
USERNAME USERDOMAIN COMPUTERNAME OS PROCESSOR_ARCHITECTURE NUMBER_OF_PROCESSORS
HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy SSL_CERT_FILE NODE_EXTRA_CA_CERTS
CLAUDE_CONFIG_DIR"

# Codex gets a CODEX_HOME of its own, apart from the operator's ~/.codex.
GT3_CODEX_HOME="${GT3_CODEX_HOME:-$HOME/gt3-codex}"
# Codex is pinned to 0.171.0 from the toolchain: another version may name its features differently,
# and a --disable below would then quietly miss a tool. Only the real-run scripts set GT3_PIN_CODEX=1;
# anything else that sources this file (a test with a stub on PATH) gets the `codex` on PATH, so no
# test can start the real harness.
if [ -z "${GT3_CODEX_BIN:-}" ] && [ "${GT3_PIN_CODEX:-0}" = 1 ]; then
  for c in "$GT3_TOOLCHAIN"/codex-0.171.0/node_modules/@openai/codex-*/vendor/*/bin/codex.exe \
    "$GT3_TOOLCHAIN"/codex-0.171.0/node_modules/@openai/codex-*/vendor/*/bin/codex; do
    [ -x "$c" ] && { GT3_CODEX_BIN="$c"; break; }
  done
fi
GT3_CODEX_BIN="${GT3_CODEX_BIN:-codex}"

agent_env() {
  AGENT_ENV=()
  local n v
  for n in $AGENT_ENV_NAMES; do
    v="$(printenv "$n" 2>/dev/null || true)"
    [ -n "$v" ] && AGENT_ENV+=("$n=$v")
  done
  # Windows keeps this one with parentheses in its name, which a shell variable cannot hold.
  v="$(printenv 'ProgramFiles(x86)' 2>/dev/null || true)"
  [ -n "$v" ] && AGENT_ENV+=("ProgramFiles(x86)=$v")
  return 0
}

# A path as the harness's own program reads it: a Windows path on Windows (Git Bash), else as it is.
agent_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi
}

agent_check() {
  case "$1" in
    codex)
      command -v "$GT3_CODEX_BIN" >/dev/null 2>&1 || { echo "no codex at $GT3_CODEX_BIN" >&2; return 1; }
      case "$("$GT3_CODEX_BIN" --version 2>/dev/null)" in
        *0.171.0*) ;;
        *) echo "codex at $GT3_CODEX_BIN is not 0.171.0, the version these flags were checked on" >&2; return 1 ;;
      esac
      [ -f "$GT3_CODEX_HOME/auth.json" ] || {
        echo "Codex is not signed in for GT3 runs. Run:  CODEX_HOME=\"$GT3_CODEX_HOME\" codex login" >&2
        return 1
      }
      ;;
    claude)
      command -v claude >/dev/null 2>&1 || { echo "claude is not on PATH" >&2; return 1; }
      ;;
    prime)
      # Prime Agent 0.10.5 gives the model only a Python REPL that can run any code, and reaches MCP
      # only from inside it, with no option to remove it. Its agent could read the data folder and
      # the other seats' prompts.
      echo "harness prime is refused: Prime Agent's only tool is a Python REPL that can run any code," >&2
      echo "so its agent cannot be limited to the GT3 tools (see scripts/real-agent.sh)" >&2
      return 1
      ;;
    *)
      echo "harness must be codex or claude (prime is refused, see scripts/real-agent.sh)" >&2
      return 1
      ;;
  esac
}

# Tells the harness's process from a reused pid.
agent_proc_name() {
  case "$1" in
    codex) printf 'codex' ;;
    claude) printf 'claude' ;;
  esac
}

agent_launch() {
  local harness="$1" model="$2" dir="$3" out="$4" suffix="$5" prompt="$6" url="$7" effort="${8:-}"
  mkdir -p "$dir" "$out"
  agent_env
  local cmd=()
  case "$harness" in
    codex)
      local eff=()
      [ -n "$effort" ] && eff=(-c "model_reasoning_effort=\"$effort\"")
      # GT3_CODEX_HOME holds only a sign-in, so none of the operator's hooks, skills, memories, rules
      # or AGENTS.md reach the agent; --ignore-user-config and --ignore-rules skip config there too.
      # shell_tool and unified_exec are the shell. Code mode (functions.exec) must stay: in this
      # version every tool call, the GT3 ones included, goes through it. Its scripts have no file
      # system, network or module loading, and the read-only sandbox refuses apply_patch. The other
      # --disable flags remove the harness's tools that reach past the GT3 server.
      # --strict-config turns an unknown key into an error instead of a no-op.
      # No flag removes the collaboration tools (spawn_agent and the rest); the audit counts each
      # collab_tool_call as a call outside GT3.
      cmd=("$GT3_CODEX_BIN" exec --strict-config --ignore-user-config --ignore-rules --skip-git-repo-check
        --ephemeral -s read-only -m "$model" -C "$(agent_path "$dir")"
        --disable shell_tool --disable unified_exec --disable image_generation --disable view_image
        --disable browser_use --disable in_app_browser --disable computer_use --disable apps
        --disable plugins --disable multi_agent --disable hooks --disable goals --disable sleep_tool
        --disable skill_search --disable tool_suggest --disable skill_mcp_dependency_install
        --disable memories
        -c 'web_search="disabled"'
        -c 'model_reasoning_summary="detailed"'
        -c "mcp_servers.gt3.url=\"$url\""
        -c 'mcp_servers.gt3.default_tools_approval_mode="approve"'
        ${eff[@]+"${eff[@]}"}
        --json -o "$(agent_path "$out/last-message$suffix.txt")" -)
      AGENT_ENV+=("CODEX_HOME=$(agent_path "$GT3_CODEX_HOME")")
      ;;
    claude)
      # --setting-sources "" loads no user, project or local settings (so none of their hooks,
      # plugins, permissions or MCP servers); --settings adds only these keys.
      printf '{"mcpServers":{"gt3":{"type":"http","url":"%s"}}}\n' "$url" >"$out/mcp.json"
      printf '{"disableAllHooks":true,"alwaysThinkingEnabled":true,"showThinkingSummaries":true}\n' \
        >"$out/claude-settings.json"
      local eff=()
      [ -n "$effort" ] && eff=(--effort "$effort")
      # --thinking-display summarized puts reasoning summaries in the stream; without it every
      # thinking block arrives empty. It is not listed in --help.
      cmd=(claude -p --model "$model" --thinking-display summarized
        --setting-sources "" --settings "$(agent_path "$out/claude-settings.json")"
        --strict-mcp-config --mcp-config "$(agent_path "$out/mcp.json")"
        --tools "" --allowedTools "mcp__gt3__*" --permission-prompts none
        --disable-slash-commands --no-session-persistence
        ${eff[@]+"${eff[@]}"}
        --include-hook-events --output-format stream-json --verbose)
      # No CLAUDE.md, auto memory, claude.ai connectors, update or other background traffic.
      AGENT_ENV+=(CLAUDE_CODE_DISABLE_CLAUDE_MDS=1 CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
        ENABLE_CLAUDEAI_MCP_SERVERS=false DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1)
      ;;
    *)
      agent_check "$harness"
      return 1
      ;;
  esac
  # The prompt goes on stdin, so it is on no command line. env execs the harness, so $! is its pid.
  env -i -C "$dir" "${AGENT_ENV[@]}" "${cmd[@]}" <"$prompt" \
    >"$out/transcript$suffix.jsonl" 2>"$out/stderr$suffix.log" &
  AGENT_PID=$!
}

# Plain "ps -p" works on macOS, Linux and Git Bash; Git Bash has no "-o".
agent_alive() {
  [ -n "$2" ] && ps -p "$2" 2>/dev/null | grep -q "$(agent_proc_name "$1")"
}

agent_stop() {
  kill "$1" 2>/dev/null || true
}
