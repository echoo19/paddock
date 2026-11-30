#!/usr/bin/env bash
# Start one agent exactly as scripts/real-session.sh does, on a small test prompt of your own, and
# print what its harness says it was given: its tools, MCP servers, plugins, skills, commands and
# sign-in, and the tool calls it made. Use it to check the isolation before a wave.
#
#   scripts/real-smoke.sh --harness claude --model claude-haiku-5-5 --url http://127.0.0.1:4791/mcp \
#       --prompt <test prompt file> --out <run folder> --work <empty folder> [--effort <level>]
#
# The prompt is a test prompt (for instance "list your tools"), never a seat's file. Each run spends
# the harness's usage, so keep them few.
set -euo pipefail
umask 077
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# The real runs use the pinned Codex from the toolchain (real-agent.sh).
export GT3_PIN_CODEX=1
# shellcheck source=scripts/real-agent.sh
. "$ROOT/scripts/real-agent.sh"

HARNESS="" MODEL="" URL="" PROMPT="" OUT="" WORK="" EFFORT=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --harness) HARNESS="$2"; shift 2 ;;
    --model) MODEL="$2"; shift 2 ;;
    --url) URL="$2"; shift 2 ;;
    --prompt) PROMPT="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --work) WORK="$2"; shift 2 ;;
    --effort) EFFORT="$2"; shift 2 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[ -n "$HARNESS" ] && [ -n "$MODEL" ] && [ -n "$URL" ] && [ -n "$PROMPT" ] && [ -n "$OUT" ] && [ -n "$WORK" ] || {
  echo "usage: real-smoke.sh --harness <h> --model <id> --url <mcp url> --prompt <file> --out <dir> --work <dir>" >&2
  exit 2
}
agent_check "$HARNESS"
mkdir -p "$WORK" "$OUT"
[ -z "$(ls -A "$WORK")" ] || { echo "$WORK is not empty" >&2; exit 2; }

agent_launch "$HARNESS" "$MODEL" "$WORK" "$OUT" "" "$PROMPT" "$URL" "$EFFORT"
status=0
wait "$AGENT_PID" || status=$?
echo "exit $status"
[ -z "$(ls -A "$WORK")" ] && echo "working folder: still empty" || echo "working folder: NOT empty"

node -e '
const fs = require("fs");
const lines = fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } });
const calls = [], kinds = {};
for (const e of lines) {
  if (!e) { kinds["(unreadable)"] = (kinds["(unreadable)"] || 0) + 1; continue; }
  const k = e.type + (e.subtype ? "/" + e.subtype : "") + (e.item && e.item.type ? ":" + e.item.type : "");
  kinds[k] = (kinds[k] || 0) + 1;
  if (e.type === "system" && e.subtype === "init") {
    console.log("tools:", JSON.stringify(e.tools));
    console.log("mcp_servers:", JSON.stringify(e.mcp_servers));
    console.log("plugins:", JSON.stringify((e.plugins || []).map((p) => p.source || p.name)));
    console.log("skills:", JSON.stringify(e.skills), " slash_commands:", JSON.stringify(e.slash_commands));
    console.log("agents:", JSON.stringify(e.agents), " permissionMode:", e.permissionMode, " apiKeySource:", e.apiKeySource, " model:", e.model);
  }
  if (/hook/i.test(e.subtype || "") || /hook/i.test(e.type || "")) console.log("HOOK EVENT:", e.type, e.subtype);
  if (e.type === "assistant" && Array.isArray(e.message && e.message.content))
    for (const b of e.message.content) {
      if (b.type === "tool_use" || b.type === "server_tool_use") calls.push(b.name);
      if (b.type === "thinking") console.log("thinking block:", (b.thinking || "").length, "characters of summary");
    }
  if (e.item && (e.type === "item.completed")) {
    if (e.item.type === "mcp_tool_call") calls.push("mcp:" + e.item.server + "/" + e.item.tool);
    else if (e.item.type === "reasoning") console.log("reasoning item:", (e.item.text || "").length, "characters");
    else if (e.item.type !== "agent_message") calls.push("OUTSIDE:" + e.item.type);
  }
  if (e.type === "result") console.log("result:", e.subtype, "is_error", e.is_error, "turns", e.num_turns);
}
console.log("events:", JSON.stringify(kinds));
console.log("calls:", JSON.stringify(calls));' "$OUT/transcript.jsonl"
