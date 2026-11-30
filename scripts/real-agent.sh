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
CODEX_HOME CLAUDE_CONFIG_DIR"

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
    codex | claude)
      command -v "$1" >/dev/null 2>&1 || { echo "$1 is not on PATH" >&2; return 1; }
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
      # --ignore-user-config leaves out the operator's config.toml (its MCP servers, plugins and
      # profiles); --disable shell_tool is what limits the agent to MCP.
      cmd=(codex exec --ignore-user-config --skip-git-repo-check --ephemeral -s read-only
        -m "$model" -C "$(agent_path "$dir")"
        --disable shell_tool --disable image_generation --disable browser_use --disable in_app_browser
        --disable computer_use --disable apps --disable plugins --disable multi_agent
        -c 'web_search="disabled"'
        -c 'model_reasoning_summary="detailed"'
        -c "mcp_servers.gt3.url=\"$url\""
        -c 'mcp_servers.gt3.default_tools_approval_mode="approve"'
        ${eff[@]+"${eff[@]}"}
        --json -o "$(agent_path "$out/last-message$suffix.txt")" -)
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
