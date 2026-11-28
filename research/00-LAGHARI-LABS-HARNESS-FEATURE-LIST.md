# Laghari Labs Harness — Feature List (built on Pi)

Date: 2026-09-23. Synthesized from four worker reports in this folder (01 by Antigravity Gemini 3.8 Flash; 02 and 04 by OpenCode on its default model; 03 by OpenCode on the free Muse Spark 1.3), primary Pi docs read directly, and the Laghari Labs vault (stuntman, lagharilabs-os, local-LLM sovereign default, delegation standing rule, Pi + Archon note). Anything a worker claimed that I could not confirm from a primary source is marked **(unverified)**.

## 0. What Pi is, in one paragraph

Pi (Mario Zechner, `badlogic/pi-mono` → `earendil-works/pi`, https://pi.dev) is a terminal coding agent with a ~900-token system prompt and four tools: `read`, `write`, `edit`, `bash`. Everything else comes through four resource types shipped as **Pi packages** (`pi install npm:… | git:… | ./local`, manifest = `package.json` `pi` field, `keywords: ["pi-package"]`):

| Surface | Format | Use it for |
|---|---|---|
| Extensions | TypeScript, hot-reload (`/reload`), in-process `pi.on(event)` + `pi.registerTool/Command/Shortcut/Flag/Provider` | tools, guards, routing, UI |
| Skills | `SKILL.md` folders (Agent Skills standard) | CLI-wrapping know-how, workflows |
| Prompt templates | Markdown slash commands | repeatable prompts |
| Themes | JSON | looks |

Events (verified in `docs/extensions.md`): `session_start`, `session_shutdown`, `project_trust`, `before_agent_start`, `agent_end`, `agent_before_settle`, `agent_settled`, `message_end`, `tool_call`, `tool_result`, `provider_stream_event`, `context`, `context_with_system`, `turn_end`, `cache_warming_decision`, `user_bash`; report 01 lists 40 in total from `types.ts` including `session_before_compact`, `input`, `thinking_level_select`, `session_compact_failed`. UI: `ctx.ui.notify/dialogs/status/widgets/titles/editor/custom`. Modes: interactive TUI, `--mode rpc` (JSONL), JSON, `-p` print, and an in-process SDK (`createAgentSession`). Sessions are a **tree** (`/tree`, `/fork`, rewind), compaction is explicit and tunable per model (`compaction.modelOverrides`, `thinkingBudgets`), models switch mid-session (`/model`, `Ctrl+P`, `/scoped-models`, `/thinking`).

Pi deliberately omits: MCP, sub-agents, plan mode, todos, permissions, background bash. The catalogue (5,681 packages on pi.dev/packages) fills every one of those.

## 1. Architecture decision: package first, shallow fork only for the name

**Build `@lagharilabs/harness` as a Pi package + a launcher script (`llh`), not a full source fork.**

- A package rides upstream Pi updates; oh-my-pi shows a real fork becomes an 80k-LoC maintenance job.
- Everything in §3 is expressible as extension/skill/prompt/theme/`models.json`/`settings.json`.
- Rebranding the banner and config dir (`piConfig.name`, `piConfig.configDir`, `bin`) **requires a source fork** per `docs/cli-integration.md`. If you want "Laghari Labs Harness" in the banner, keep a thin fork that changes only `package.json` and pulls upstream regularly; the harness itself still lives in the package.
- Layout: `extensions/`, `skills/`, `prompts/`, `themes/`, `config/models.json`, `config/settings.json`, `bin/llh` (sets `PI_*` env, picks profile, launches `pi`).
- Integrate other tools through RPC or the SDK, never by scraping the TUI (report 01 rec. 2).

## 2. Model layer — the part customized to Hamza

Vault rules applied: **sovereign by default, cloud as explicit toggle** (decision 2026-06-23); **strong model plans and reviews, cheapest model that passes implements** (Stuntman standing rule 2026-07-09, Film Crew v2); **review in a separate session from implementation**.

### 2.1 Connection routes

| Tier | Route | Pi mechanism | Status / caveat |
|---|---|---|---|
| Local (default) | Qwen3-Coder / Gemma 4 via Ollama, LM Studio, `mlx_lm.server`, llama.cpp on the M5 Max 128 GB | `~/.pi/agent/models.json` custom provider (`baseUrl`, `api: openai-completions`, dummy `apiKey`, `compat.supportsDeveloperRole/supportsReasoningEffort: false`, explicit `contextWindow/maxTokens`); llama.cpp is first-class (`/login llama.cpp`, `/llama`, `llama-server --jinja` router mode); `ollama launch pi` is an official one-liner | Verified in docs. Tool-call fidelity is the binding constraint: Qwen coder family and Gemma 4 e4b work, Gemma 3 does not (report 03, anecdotal). Vault gotcha: model tag and transport env must move together |
| Subscription: Claude | Claude Pro/Max | (a) native `/login anthropic` OAuth — verified in pi-ai README; (b) `pi install npm:pi-claude-bridge` (Claude Code Agent SDK as provider + `AskClaude` tool, uses subscription quota per its docs) | Pi ships a `warnings.anthropicExtraUsage` setting and report 03 says third-party-harness traffic bills as *extra usage*, not plan limits **(unverified)**. Vault note 2026-06-28 flags ToS risk. Use Claude as reviewer/advisor, not the default worker, until checked against your account |
| Subscription: Codex | ChatGPT Plus/Pro | native `/login openai-codex` OAuth — verified; "officially endorsed by OpenAI" per report 03 | Vault heuristic: Codex reviews best |
| Subscription: Gemini | Antigravity `agy` | `pi install npm:@estebanforge/pi-antigravity-bridge` (wraps `agy` stream-json / ACP, verified on pi.dev); native `google-antigravity` / `google-gemini-cli` OAuth providers **(unverified**, cited from a fork) | Google's Gemini CLI ToS forbids third-party access and there are ban reports for unofficial Antigravity proxies (report 03). Use only for cheap subtasks; `agy` on this Mac is currently broken by the "Bright Data" MCP name (see §6) |
| Subscription: Copilot | GitHub Copilot | native `/login github-copilot` — verified | multiplexes one sub across tools |
| Free cloud | OpenCode Zen (`opencode-zen` provider, `OPENCODE_API_KEY`) free IDs: `muse-spark-1.3-contributor-free`, `nemotron-3.5-lightning-free`, `mimo-v2.5-free`, `big-pickle`; OpenRouter `:free` (50 req/day, 1,000 after $10 credit) | env key / `/login openrouter` | Muse Spark 1.3 free did solid research work today (see cost line in chat) |
| Metered | Anthropic / OpenAI / DeepSeek / Groq keys | env vars | CI / headless |

Credential precedence: `--api-key` → `auth.json` → `models.json` `apiKey` → env.

### 2.2 Role routing (build on `@yeliu84/pi-model-router`)

`pi-model-router` already does per-turn high/medium/low tiers with heuristics or a fast classifier, phase stickiness, session budget cap, fallback chains, config in `~/.pi/agent/model-router.json`. Wrap it with a Laghari profile:

```
plan     → strong  (Codex GPT-5.x via OAuth, or Claude via bridge)
worker   → local Qwen3-Coder (default) → Muse Spark free → DeepSeek
review   → a DIFFERENT strong model than the planner (Codex ↔ Claude)
tiny     → local 9B for compaction summaries (examples/extensions/custom-compaction.ts pattern), commit messages
```
Plus a `/cloud on|off` sovereign toggle that removes every non-local tier from the router and shows state in the footer. Second opinions: `@bramburn/pi-model-council` (3 models deliberate, 4th synthesizes) = the `llm-council` skill, already packaged.

## 3. Feature list

Value for Hamza 1–5 · effort E/M/H.

### Tier 0 — install, don't build (day 1)

| Feature | Package | Value | Why |
|---|---|---|---|
| Sub-agents (scout / worker / reviewer / oracle, parallel, background, chained) | `pi-subagents` (455K/mo) or `@tintinweb/pi-subagents` (fleet view, mid-run steering) | 5 | The Stuntman pattern inside one session |
| Plan mode + browser plan annotation | `@plannotator/pi-extension` | 5 | Favourite from the Archon note; read-only until approved |
| Todo rail surviving reload/compaction | `@juicesharp/rpiv-todo` or `pi-todo-rail` | 4 | HANDOFF/STATUS discipline in-session |
| Structured questions | `@juicesharp/rpiv-ask-user-question` | 4 | Matches "ask before assuming" in CLAUDE.md |
| Web search / fetch / PDF / GitHub / YouTube | `pi-web-access` | 5 | Keyless DuckDuckGo fallback |
| Diagnostics on every edit (LSP, Ruff/Biome, secrets, ast-grep) | `pi-lens` | 4 | Self-correction for Python/TS/Swift |
| Hash-anchored edits for weak/local models | `pi-hashline-edit-pro` | 5 | oh-my-pi reports weak-model edit success 6.7% → 68.3%; essential for the local-first tier |
| Permission gate + protected paths | `@gotgenes/pi-permission-system` or `cc-safety-net` | 4 | Pi is YOLO; gate `rm -rf`, `.env`, `~/.ssh`, git writes |
| Model router | `@yeliu84/pi-model-router` | 5 | §2.2 |
| MCP, lazily | `pi-mcp-adapter` (one ~200-token proxy tool, lazy-load) | 3 | For `graphify-vault` + a couple of servers; never bulk-add |
| Claude Code config compatibility | `pi-code` (reads `.claude/` commands, skills, hooks, CLAUDE.md, MCP; adds `/plan /todos /memory /rewind /agents`) | 4 | Reuses the ECC / GSD / Stuntman skill investment immediately |
| Local model discovery | `@jamesjfoong/pi-ollama` or `pi-local-models` | 4 | Auto-lists pulled models across Ollama / llama.cpp / oMLX / llama-swap |
| Observability | `@langfuse/pi-observability-plugin` | 3 | Cost per role/turn |
| Status bar | `pi-powerline-footer` | 2 | Model / role / cost at a glance |
| Autonomous optimisation loops | `pi-autoresearch` | 3 | Trading-bot and fine-tune experiments |
| Memory | `pi-hermes-memory` (FTS5, consolidation, secret scan) or `pi-memory` | 3 | Stopgap until the Laghari memory in Tier 2 |

### Tier 1 — small extensions to write (week 1)

| Feature | Hooks | Value · Effort | Notes |
|---|---|---|---|
| Laghari router profile + `/cloud` sovereign toggle | wraps pi-model-router; `registerCommand`, footer widget | 5 · E | The harness identity |
| Verification gate | `agent_end` → run tests/lint → inject failures via `sendMessage` → retry; then fresh-context reviewer subagent on a *branched* session | 5 · M | "Deterministic checks iterate, strong model reviews" |
| Stuck-loop + budget guard | `tool_call` counter: block after 3 identical calls, inject "replan" | 4 · E | OpenCode `doom_loop` equivalent |
| Git checkpoint / `/rewind` | `turn_end` stash (official `git-checkpoint.ts` example) | 4 · E | Pairs with `/tree` |
| Worktree isolation for parallel subagents | wrap `pi-subagents` with `git worktree add` | 4 · M | Needed once two workers run |
| Glob-scoped rules loader | `before_agent_start` picks `rules/*.md` by touched paths | 3 · E | Keeps base prompt lean |
| Cheap-model compaction | `session_before_compact` → local 9B | 3 · E | Bundled example exists |
| Handoff writer | `session_shutdown` → update `HANDOFF.md` / `STATUS.md` | 4 · E | Replaces the Stuntman Stop-hook nudge |
| Notifications | `agent_end` → `terminal-notifier` / Telegram | 3 · E | Gap the community report flags |

### Tier 2 — Laghari-specific (weeks 2–4)

| Feature | Design | Value · Effort |
|---|---|---|
| **Second-brain recall / capture** | `session_start`: `query_graph` on the task (graphify-vault MCP through pi-mcp-adapter, or `graphify` CLI as a skill), inject top nodes with `sendMessage`; `session_shutdown`: offer `/vault` capture. Same auto-recall/auto-capture loop as lagharilabs-os | 5 · M |
| **Stuntman inside Pi** | `/delegate` tool: write zero-decision spec → `stunt exec` with `STUNTMAN_WORKER` → stream result → open diff in a forked session for review (Ronacher's `/review` pattern) | 5 · M |
| **Floor integration** | emit session/worker events to the Stuntman Floor so Pi sessions show next to Claude/Codex ones | 3 · M |
| **Council** | `pi-model-council` configured with Codex + Claude + local as the three voices | 3 · E |
| **Hybrid memory** | SQLite FTS5 + local bge-small embeddings, 0.60 vec / 0.35 BM25 / 0.05 recency (lift from lagharilabs-os) | 4 · M |
| **Headless / cron mode** | `llh run <spec>` = `pi -p --mode json` for overnight jobs; Archon-style workflow files | 4 · E |
| **Skill packs to port** | GSD, ECC, Stuntman, `/vault`, `/checkpoint`, `/handoff` as Pi skills/prompts (via `pi-code` first, native later) | 4 · E |
| **Theme** | Laghari Labs theme JSON | 1 · E |

### Tier 3 — later / maybe

- Browser tool (`pi-agent-browser-native`, `betterwright`); a Playwright CLI skill is enough for now.
- Voice input: nothing in the catalogue; Adversaria's Whisper stack could feed `sendUserMessage`.
- ACP editor integration (oh-my-pi has it for Zed).
- `@llblab/pi-telegram` for phone steering; `/collab` session sharing.
- Multi-Codex-seat pooling (`pi-codex-multi`) only if you ever hold two seats.

## 4. Do NOT port (anti-features Pi users reject)

1. Fat system prompts: every feature opt-in, prompt cost visible.
2. Permission popups on every call: gate destructive ops only; run risky work in a container.
3. MCP as default plumbing: Skills + CLIs first.
4. Yes-man planning: plan mode must challenge, not comply.
5. Silent context loading: keep Pi's startup header listing every loaded file and extension.
6. Hard-coded one-way workflows: everything replaceable.
7. Single-vendor lock-in: multi-provider switching is the moat.
8. Hidden background shells: tmux for observability; background *agents* are fine.

## 5. Build order

1. `pi install` the Tier 0 set; write `models.json` for MLX/Ollama; `/login openai-codex`, set `OPENCODE_API_KEY`; install `pi-claude-bridge`.
2. Router profile + `/cloud` toggle + footer.
3. Verification gate + loop guard + git checkpoint.
4. `/delegate` (Stuntman) + vault recall/capture.
5. Package it, `pi install ./` on every machine, then publish `@lagharilabs/harness`; optional thin fork for the banner.

## 6. Open caveats

- Claude subscription through Pi: verify the extra-usage billing claim against your Anthropic account before making Claude a default tier.
- Google: Gemini CLI ToS prohibits third-party clients; treat Antigravity routes as best-effort.
- `agy` on this machine fails every run because the MCP server named "Bright Data" (space in the name) yields invalid Gemini tool names. Fix: `agy mcp disable "Bright Data"` (or rename it) before using the Antigravity bridge or Stuntman's `agy` worker.
- Catalogue packages run with full system access: pin versions, read source before install.
- The "task state management in core" claim seen in one blog is false; todos remain extension territory.

## Sources

Worker reports: `01-pi-core-and-extension-api.md` (Gemini 3.8 Flash, 40 events catalogued), `02-community-extensions.md` (100+ cited packages), `03-models-and-providers.md` (458 lines), `04-feature-gaps-vs-other-agents.md` (46-feature matrix, top-15, anti-features).
Primary: https://pi.dev · https://pi.dev/packages · https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent/docs (extensions, packages, providers, models, custom-provider, llama-cpp, cli-integration) · https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/ai/README.md · https://mariozechner.at/posts/2025-11-30-pi-coding-agent/ · https://lucumr.pocoo.org/2026/1/31/pi/ · https://github.com/can1357/oh-my-pi · https://composio.dev/content/top-pi-extensions · https://github.com/yeliu84/pi-model-router · https://pi.dev/packages/pi-claude-bridge · https://pi.dev/packages/@estebanforge/pi-antigravity-bridge · https://pi.dev/packages/pi-code
