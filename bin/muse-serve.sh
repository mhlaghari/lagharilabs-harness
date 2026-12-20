#!/usr/bin/env bash
# Serve Muse Glimmer 1.5 30B Uncensored (Q4_K_M) on 127.0.0.1:8091 for the `muse` provider in ~/.pi/agent/models.json.
# Needs a recent llama.cpp. Homebrew 0.5.0 (build 11146) cannot parse the model's chat template;
# the Unsloth build (13171) can. Override with LLAMA_SERVER=/path/to/llama-server.
set -euo pipefail
BIN="${LLAMA_SERVER:-$HOME/.unsloth/llama.cpp/build/bin/llama-server}"
GGUF="$(ls "$HOME"/.cache/huggingface/hub/models--AtomicChat--Muse-Glimmer-1.5-30B-Uncensored-GGUF/snapshots/*/Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf | head -1)"
exec "$BIN" -m "$GGUF" --jinja -ngl 99 -c 65536 -np 1 -fa on --host 127.0.0.1 --port 8091 --alias muse-glimmer
