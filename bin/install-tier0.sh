#!/usr/bin/env bash
# Tier 0 community packages from research/00-LAGHARI-LABS-HARNESS-FEATURE-LIST.md.
# Every package runs with full system access inside Pi: read its source on pi.dev/packages before trusting it.
# Comment out anything you do not want. Re-runnable.
set -e
pkgs=(
  npm:pi-subagents                       # scout / worker / reviewer sub-agents
  npm:@plannotator/pi-extension          # plan mode + browser plan annotation
  npm:@juicesharp/rpiv-todo              # todo rail surviving reload/compaction
  npm:@juicesharp/rpiv-ask-user-question # structured questions
  npm:pi-web-access                      # web search / fetch / PDF / GitHub
  npm:pi-lens                            # LSP diagnostics, linters, secrets scan on every edit
  npm:pi-hashline-edit-pro               # hash-anchored edits (big win for local models)
  npm:@yeliu84/pi-model-router           # per-turn tier routing with fallback chains
  npm:pi-mcp-adapter                     # lazy MCP bridge (graphify-vault etc.)
  npm:pi-code                            # reads .claude/ skills, commands, hooks, CLAUDE.md
  npm:pi-powerline-footer                # status bar
)
for p in "${pkgs[@]}"; do
  echo "== pi install $p"; pi install "$p" || echo "!! failed: $p"
done
pi list
