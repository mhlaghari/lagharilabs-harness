#!/usr/bin/env bash
set -euo pipefail

agent_dir=${PI_CODING_AGENT_DIR:-"$HOME/.pi/agent"}
case "$agent_dir" in
	"~") agent_dir=$HOME ;;
	"~/"*) agent_dir="$HOME/${agent_dir#\~/}" ;;
esac
target="$agent_dir/llh/agent-browser"
global_prefix=$(npm prefix -g)
mkdir -p -- "$target"
# Compare filesystem identity so a symlink to the global npm prefix is refused too.
if [[ "$target" -ef "$global_prefix" ]]; then
	echo "Refusing to install into the global npm prefix: $global_prefix" >&2
	exit 1
fi
npm install --prefix "$target" --no-fund --no-audit agent-browser@0.44.0
"$target/node_modules/.bin/agent-browser" --version
