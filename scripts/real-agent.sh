# Sourced by scripts/real-session.sh and scripts/real-smoke.sh: how each harness is started so that
# the agent has the Project: GT3 MCP tools and nothing else, in an empty working folder, with its
# prompt on stdin and its transcript written to its run folder.
#
#   agent_check <harness>             refuses a harness that cannot be run under these rules
#   agent_launch <harness> <model> <work dir> <out dir> <suffix> <prompt file> <mcp url> [effort]
#                                     starts one agent in the background; its pid is in $AGENT_PID
#   agent_alive <harness> <pid>       true while that pid is still the harness's process
#   agent_stop <pid>                  stops it
#
# Every agent runs in a clean environment (env -i plus the few variables a program needs to run on
# this machine): no API key, plugin folder, hook endpoint or other setting of whoever launches it
# reaches the agent. Each harness then reads its own sign-in from its usual place.
#
# The prompt file is opened only as the agent's stdin. Nothing here reads, prints or measures it.

# The variables an agent's process gets, when they are set: what Windows, macOS and Linux programs
# need to start, find their sign-in and reach the network. Nothing else is passed.
AGENT_ENV_NAMES="PATH HOME USER LOGNAME SHELL LANG LC_ALL TZ TERM
USERPROFILE HOMEDRIVE HOMEPATH APPDATA LOCALAPPDATA PROGRAMDATA ProgramFiles ProgramW6432
SYSTEMROOT SystemRoot WINDIR SystemDrive COMSPEC PATHEXT TEMP TMP TMPDIR
USERNAME USERDOMAIN COMPUTERNAME OS PROCESSOR_ARCHITECTURE NUMBER_OF_PROCESSORS
HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy SSL_CERT_FILE NODE_EXTRA_CA_CERTS
CLAUDE_CONFIG_DIR"

# Codex runs with a CODEX_HOME of its own, apart from the operator's ~/.codex.
GT3_CODEX_HOME="${GT3_CODEX_HOME:-$HOME/gt3-codex}"
# The Codex CLI the runs use: 0.171.0, installed in the toolchain from npm (DECISIONS.md, 2026-11-30),
# the version the first real waves were run and audited with. The machine's own codex may be another
# version whose feature names differ, so that a --disable below would quietly miss a tool.
# Only the real-run scripts ask for the pin (GT3_PIN_CODEX=1, set by real-session.sh, real-lab.sh and
# real-smoke.sh before sourcing this file): anything else that sources it, such as a test with a stub
# harness on PATH, gets the `codex` on PATH, so no test can start the real harness.
if [ -z "${GT3_CODEX_BIN:-}" ] && [ "${GT3_PIN_CODEX:-0}" = 1 ]; then
  for c in "$GT3_TOOLCHAIN"/codex-0.171.0/node_modules/@openai/codex-*/vendor/*/bin/codex.exe            "$GT3_TOOLCHAIN"/codex-0.171.0/node_modules/@openai/codex-*/vendor/*/bin/codex; do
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
      # Prime Agent 0.10.5 (the Rust build its official installer puts on Windows) gives the model one
      # tool, a persistent Python REPL that can run any code and shell command, and reaches MCP servers
      # only from inside that REPL. It has no option that removes the REPL or exposes MCP tools on
      # their own (no --tools, --no-builtin-tools or extensions in that build), so an agent in it
      # could read the data folder and the other seats' prompt files. That breaks the rule these runs
      # depend on: the GT3 tools and nothing else.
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

# The program name ps shows for the harness's process, to tell it from a reused pid.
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
      # The agent's CODEX_HOME is GT3's own (GT3_CODEX_HOME), signed in once and holding nothing
      # else, so none of the operator's hooks.json, skills, memories, rules or AGENTS.md reach it.
      # --ignore-user-config and --ignore-rules leave out any config.toml and rules there too.
      # --disable shell_tool and unified_exec remove the shell. "Code mode" (functions.exec) stays: in
      # this version every tool, the GT3 tools included, is called from inside it, so disabling it
      # leaves the agent no way to reach the server. Probed on 2026-11-30: its scripts have no file
      # system, network or module loading, apply_patch is refused by the read-only sandbox, and each GT3
      # call is an mcp_tool_call in the exec stream. The other features removed are the
      # harness's own tools that reach past the GT3 server (images and files on disk, browsers,
      # computer use, plugins and apps, hooks, goals, sleep, skill and tool search, memories).
      # --strict-config makes a key this version does not know an error instead of a no-op.
      # Not removable by any flag of this version: the collaboration tools (spawn_agent and the rest,
      # the harness's own sub-agents). Each use is a collab_tool_call in the exec stream, which the
      # audit counts as a call outside Project: GT3 (DECISIONS.md, 2026-11-30).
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
      # The one MCP server, and the settings this run needs. --setting-sources "" loads none of the
      # user, project or local settings files (so none of their hooks, plugins, permissions or MCP
      # servers); --settings adds only these keys.
      printf '{"mcpServers":{"gt3":{"type":"http","url":"%s"}}}\n' "$url" >"$out/mcp.json"
      printf '{"disableAllHooks":true,"alwaysThinkingEnabled":true,"showThinkingSummaries":true}\n' \
        >"$out/claude-settings.json"
      local eff=()
      [ -n "$effort" ] && eff=(--effort "$effort")
      # --thinking-display summarized is what puts the reasoning summaries in the stream (it is not in
      # --help on 2.1.332; without it every thinking block arrives empty, the setting alone does not).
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
  # env -i starts from nothing; -C runs the agent in its empty folder. The prompt goes in on stdin, so
  # it is on no command line. env hands its pid to the harness, so $! is the harness's own process.
  env -i -C "$dir" "${AGENT_ENV[@]}" "${cmd[@]}" <"$prompt" \
    >"$out/transcript$suffix.jsonl" 2>"$out/stderr$suffix.log" &
  AGENT_PID=$!
}

# Plain "ps -p" shows the command on macOS, Linux and Git Bash alike; Git Bash has no "-o".
agent_alive() {
  [ -n "$2" ] && ps -p "$2" 2>/dev/null | grep -q "$(agent_proc_name "$1")"
}

agent_stop() {
  kill "$1" 2>/dev/null || true
}
