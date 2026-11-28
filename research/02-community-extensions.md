# Pi Community Extension Ecosystem — Research Inventory

Date: 2026-09-23. Subject: `pi`, the minimal terminal coding agent by Mario Zechner
(upstream repo moved `badlogic/pi-mono` → `earendil-works/pi` under Earendil Inc.;
npm `@earendil-works/pi-coding-agent`, formerly `@mariozechner/pi-coding-agent`).
Catalogue: https://pi.dev/packages — **5,681 packages** at time of research
(cited: https://pi.dev/packages shows "1-50 / 5681").
Stock pi ships exactly four tools (`read`, `write`, `edit`, `bash`), no MCP,
no sub-agents, no plan mode, no permissions, no todos, no background bash
(cited: https://composio.dev/content/top-pi-extensions,
https://www.explainx.ai/blog/pi-minimal-agent-harness-mario-zechner-guide-2026).

Install idiom used below: `pi install npm:<package>` (cited: same sources).
Scores are 1–5 usefulness for a solo dev building a personal pi fork (5 = install first).

Method note: the task brief pointed at `https://github.com/can1357/oh-my-pi` as the
batteries-included fork. That URL today serves oh-my-pi ("omp", Stencil Labs,
by Can Bölük) — a full Pi fork whose README states "Fork of Pi by @mariozechner"
(cited: https://github.com/can1357/oh-my-pi). Section 1 diffs are drawn from that
README plus https://explainx.ai/blog/oh-my-pi-terminal-coding-agent-omp-mario-zechner-2026.
Where the brief's description and the live repo disagree on numbers (40+ vs 60+
providers, 27k vs ~80k Rust LoC), both figures are reported with sources.

---

## 1. Forks and distributions

| Name | What it does (one sentence) | Who / where | Implementation in pi terms | Score |
|---|---|---|---|---|
| oh-my-pi / omp | Batteries-included Pi fork adding hash-anchored edits, LSP, DAP debugging, 40–60+ providers, 31–32 tools, and subagent orchestration. | Can Bölük / Stencil Labs — https://github.com/can1357/oh-my-pi, https://omp.sh | Full fork (core change): TypeScript + Rust (pi-shell, pi-natives, pi-walker, pi-iso, pi-ast, pi-voice crates) | 5 |
| @selesai/code | Maintained extension-first Pi coding agent with built-in workflows, subagents, web research, questions, skills, enhanced TUI. | SelesaiInTech — https://pi.dev/packages/@selesai/code, https://github.com/SelesaiInTech/selesai-code | Distribution package (workflows+subagents+TUI out of the box) | 4 |
| gentle-pi | Turns Pi into a senior-architect harness with SDD/OpenSpec, subagents, strict TDD evidence, review guardrails, skill discovery. | Gentleman-Programming — https://pi.dev/packages/gentle-pi | Package (opinionated workflow bundle) | 4 |
| pi-code | Claude Code experience for pi: reads `.claude` config (rules, commands, skills, hooks, MCP servers, agents) and adds todo, checkpoints, memory, web, subagents, goals. | ilovepixelart — https://pi.dev/packages/pi-code | Package (compat shim + extension/skill bundle) | 4 |
| @companion-ai/feynman | Research-first CLI agent built on Pi and alphaXiv. | Companion-Inc — https://pi.dev/packages/@companion-ai/feynman | Distribution built on pi (product on harness) | 2 |
| OpenClaw | Agent product (Slack/chat, scheduling, skills) that embeds Pi via its SDK instead of raw API calls. | Peter Steinberger ecosystem — cited: https://lucumr.pocoo.org/2026/1/31/pi/, https://www.explainx.ai/blog/pi-minimal-agent-harness-mario-zechner-guide-2026 | SDK embedding (`createAgentSession`, RPC mode) | 3 |
| Prime Agent | Self-improving RLM coding agent built on Pi (Prime Intellect). | Prime Intellect — cited only via related-reading link title in https://www.explainx.ai/blog/pi-minimal-agent-harness-mario-zechner-guide-2026 | (unverified) SDK-based agent | 2 |
| pi-mom / mom | Self-managing Slack bot in the pi-mono monorepo: installs its own tools, writes its own CLI skills, Docker-sandboxed, cron events. | Upstream pi-mono — cited: https://hoangyell.com/pi-mono-explained/ | Official satellite package (Slack adapter + sandbox) | 4 |

### oh-my-pi feature-by-feature diff vs stock pi

Sources: https://github.com/can1357/oh-my-pi (README),
https://explainx.ai/blog/oh-my-pi-terminal-coding-agent-omp-mario-zechner-2026.
Stock pi = 4 tools (`read write edit bash`), no LSP/DAP/subagents/permissions (per §7).

| # | oh-my-pi feature | What it changes vs stock pi |
|---|---|---|
| 1 | Hashline / hash-anchored edits | Model points at content-hash anchors instead of retyping `old_string`; stale anchors rejected pre-corruption. Cited benchmarks: Grok Code Fast 1 6.7%→68.3%, Grok 4 Fast −61% output tokens, MiniMax 2.1× pass rate |
| 2 | `lsp` tool (14 ops) | Diagnostics, go-to-def, references, symbols, rename via `workspace/willRenameFiles`, code actions, raw requests — stock pi has none |
| 3 | `debug` tool (28 DAP ops) | Drives lldb/dlv/debugpy (breakpoints, stepping, threads, variables, eval) — stock pi only sprinkles prints |
| 4 | `task` subagent fan-out | Parallel workers in isolated worktrees (APFS/btrfs/zfs/overlayfs/projfs/rcopy), schema-validated yields; plus `hub` supervision, Agent Hub UI (`Alt+A`), IRC DMs — stock pi has no sub-agents |
| 5 | Advisor / second-model review | Reviewer model on own context injects notes/blockers inline every turn (`/advisor`) |
| 6 | 60+ providers, 9 role routes | `default/smol/slow/plan/commit/vision/task/advisor/tiny` roles, fallback chains on 429s, round-robin keys, path-scoped models, custom OpenAI-compatible providers in `models.yml` (stock pi: 15+ providers, no roles) |
| 7 | `web_search` (23 backends) + site-aware extraction | auto-chain across perplexity/gemini/anthropic/codex/xai/exa/tavily/brave/kagi/…; GitHub/arXiv/SO/registries → structured markdown (stock pi: no web) |
| 8 | `browser` + `computer` tools | Puppeteer/Chromium tabs + host-desktop control (windows, screenshots, AX tree, clipboard) |
| 9 | Time-traveling stream rules | Regex match aborts stream mid-token, injects rule as system reminder, retries; survives compaction |
| 10 | Memory suite | `retain/recall/reflect/memory_edit/learn/manage_skill/checkpoint/rewind`, backends local/Hindsight/Mnemopi |
| 11 | `eval` code execution w/ tool-calling | Persistent Python + Bun kernels that call back into agent tools over loopback bridge |
| 12 | In-process native core | ripgrep/glob/find, 58 coreutils (ls/sed/jq/…), PTY, AST, BPE counting, image decode — zero fork/exec on hot path; same binary macOS/Linux/Windows |
| 13 | `ast_edit`/`ast_grep`, `conflict://` URLs, 16 internal schemes | Structural rewrites with preview→Accept cards; merge conflicts as writable URLs; `pr:// issue:// agent:// skill:// ssh://` resolve inside FS tools |
| 14 | GitHub-as-filesystem + `omp commit` | PRs/issue reads as paths; atomic dependency-ordered commit splits |
| 15 | `/review` with verdict + `/annotate` | Parallel reviewer subagents, P0–P3 ranked issues, pin notes to diff lines |
| 16 | `/collab` session sharing | Relay link + QR, read-write or read-only browser watch; sealed client-side |
| 17 | ACP mode (`omp acp`) | Editor-drivable agent (Zed): reads visible buffer, writes via save path, permission prompts |
| 18 | Magic keywords + session controls | `ultrathink` / `orchestrate` / `workflowz` prose triggers; `/vibe` director mode, `/fresh` stream reset |
| 19 | `tts` + `generate_image` | Grok Voice TTS (5 voices); image gen/edit via Gemini/GPT/Grok |
| 20 | omp-stats dashboard | Local AI usage statistics package (`@oh-my-pi/omp-stats`, cited: explainx omp article) |

---

## 2. Tool extensions

| Name | What it does | Who / where | Implementation | Score |
|---|---|---|---|---|
| pi-mcp-adapter | Exposes all MCP servers through one ~200-token proxy tool with lazy-load and auto-detect of existing MCP configs (Cursor/Claude/Codex). | nicobailon — https://pi.dev/packages/pi-mcp-adapter (~1M/mo) | Extension hook (tool) | 5 |
| pi-mcp-extension | MCP client extension connecting Pi to any MCP server. | irahardianto — https://pi.dev/packages/pi-mcp-extension (36.3K/mo) | Extension hook (tool) | 3 |
| @mariozechner/pi-mcp | Alleged MCP package. | Mentioned in https://hoangyell.com/pi-mono-explained/ FAQ; **404 on https://pi.dev/packages/@mariozechner/pi-mcp** | (unverified) | 1 |
| mcporter | Exposes MCP calls via CLI/TS bindings as an alternative to in-context MCP tools. | steipete — cited: https://lucumr.pocoo.org/2026/1/31/pi/ (Ronacher: "what OpenClaw does to support MCP") | External CLI + skill/README pattern | 3 |
| pi-web-access (+ `-lean` variant) | Web search (~20 providers, keyless DuckDuckGo fallback), URL/PDF extraction, GitHub cloning, YouTube understanding; `Ctrl+S` result inspector. | nicobailon — https://pi.dev/packages/pi-web-access (429.8K/mo); https://composio.dev/content/top-pi-extensions | Extension hook (tools + keybinding + TUI) | 5 |
| pi-web-search | Provider-native web search via model APIs (Gemini URL context, Grok, OpenAI Responses, Anthropic, OpenCode Zen/Go). | ttttmr — https://pi.dev/packages/pi-web-search | Extension hook (tool) | 3 |
| @parallel-web/pi-extension | Parallel web search, fetch, research tools. | parallel-web — https://pi.dev/packages (recently published) | Extension | 3 |
| @ollama/pi-web-search | Web search/fetch via Ollama APIs. | jmorgan — https://pi.dev/packages/@ollama/pi-web-search | Extension | 2 |
| donsetch | MCP server giving agents web (fetch/search/crawl/screenshot) from one local Rust binary, zero API keys. | dondai44423 — https://pi.dev/packages/donsetch | MCP server package | 3 |
| pi-lens | Runs LSP diagnostics, linters, type-checkers, formatters (Biome/Ruff/ESLint), secrets scan, ast-grep rules on every write/edit; adds `symbol_search`, `/lens-map`. | apmantza — https://pi.dev/packages/pi-lens (92.6K/mo); https://composio.dev/content/top-pi-extensions | Extension hook (tool_call event) | 5 |
| pi-hashline-edit-pro | Hash-anchored read/replace/insert/grep tools; 4-char stable anchors, stale-anchor rejection, undo across restarts. | YuGiMob — https://pi.dev/packages/pi-hashline-edit-pro | Extension hook (tools) | 4 |
| @ff-labs/pi-fff | FFF-powered fuzzy file and content search. | dmtr.kovalenko — https://pi.dev/packages/@ff-labs/pi-fff | Extension hook (tool) | 3 |
| pi-agent-browser-native | Exposes agent-browser as a native tool for browser automation. | fitchmultz — https://pi.dev/packages/pi-agent-browser-native | Extension hook (tool) | 3 |
| betterwright | Persistent policy-guarded Playwright browser: network controls, trusted credential fill, proof screenshots, CAPTCHA helpers. | BetterWright — https://pi.dev/packages/betterwright | Package (browser + policy) | 3 |
| @onkernel/browser-loop | Framework-neutral browser tool catalog + Kernel-browser execution with pi binding. | kernel — https://pi.dev/packages/@onkernel/browser-loop | Extension + binding | 2 |
| web-browser skill (Ronacher) | Replaces browser CLIs/MCPs with a hand-made skill driving CDP directly. | Armin Ronacher — https://github.com/mitsuhiko/agent-stuff/blob/main/skills/web-browser/SKILL.md (cited: https://lucumr.pocoo.org/2026/1/31/pi/) | Skill (prompt template) | 4 |
| pi-background-tasks | Durable background shell tasks, read-only delegated agents, attested Pi runs, Fusion workflows via child Pi processes. | ismailsaleekh — https://pi.dev/packages/pi-background-tasks (103.2K/mo) | Extension hook | 4 |
| rpiv-todo | `todo` tool + `/todos` with live overlay surviving `/reload` and compaction; `blockedBy` deps + cycle detection. | juicesharp (rpiv-mono) — https://pi.dev/packages/@juicesharp/rpiv-todo; https://composio.dev/content/top-pi-extensions | Extension hook (tool + TUI overlay) | 5 |
| rpiv-ask-user-question | Structured keyboard-navigable question dialogs (typed options, multi-select) so the agent asks instead of guessing. | juicesharp — https://pi.dev/packages/@juicesharp/rpiv-ask-user-question; https://composio.dev/content/top-pi-extensions | Extension hook (tool + TUI) | 4 |
| pi-interview | Interactive interview form extension. | nicobailon — https://pi.dev/packages/pi-interview | Extension hook (TUI form) | 3 |
| @mjasnikovs/pi-task | Deterministic crash-safe `/task` pipelines with verify/enforce gates, remote web view, worker subagents. | mjasnikovs — https://pi.dev/packages/@mjasnikovs/pi-task | Extension hook | 3 |
| pi-goal-x | `/goal` conversational goal planning with persistent progress + independent completion auditor. | tmonk — https://pi.dev/packages/pi-goal-x (90K/mo) | Extension hook | 3 |
| @narumitw/pi-goal (+ @schovest fork) | Autonomous single-objective `/goal` completion. | narumiruna — https://pi.dev/packages/@narumitw/pi-goal | Extension hook | 3 |
| pi-memory | Memory with qmd-powered semantic search across daily logs, long-term memory, scratchpad. | jayzeng — https://pi.dev/packages/pi-memory | Package (memory + search) | 4 |
| pi-hermes-memory | Token-aware policy-only memory, SQLite FTS5 session search, auto-consolidation, procedural skills, secret scanning (732 tests; ported from Hermes). | chandra447 — https://pi.dev/packages/pi-hermes-memory | Extension + skill | 4 |
| gentle-engram | One local-or-cloud brain shared across sessions, compactions, MCP agents. | Gentleman-Programming — https://pi.dev/packages/gentle-engram | Extension | 3 |
| @mem0/pi-agent-plugin (+ @amaster.ai/pi-memory-mem0, @remnic/plugin-pi) | Mem0 persistent scoped semantic memory across sessions/projects. | mem0ai et al. — https://pi.dev/packages/@mem0/pi-agent-plugin | Extension | 3 |
| context-mode | Sandboxes bulky tool output (claimed 98% context saving) + SQLite BM25 persistent memory; cross-harness. | mksglu — https://pi.dev/packages/context-mode; https://composio.dev/content/top-pi-extensions | Package (proxy + memory) | 4 |
| @llblab/pi-state-flow | Incremental scoped state/context/memory compiler, SKILL.state-inspired. | llblab — https://pi.dev/packages (recently published) | Extension | 2 |
| @awebai/oats-pi | Runtime bridge: memory session events + pre-workspace bootstrap over OATS kernel. | awebai — https://pi.dev/packages (recently published) | Extension | 2 |
| @gotgenes/pi-permission-system | Permission enforcement for the agent. | gotgenes — https://pi.dev/packages/@gotgenes/pi-permission-system (41.2K/mo) | Extension hook (event guard) | 4 |
| cc-safety-net | Blocks destructive commands and secret-file access. | kenryu42 — https://pi.dev/packages/cc-safety-net | Package (hook/guard) | 4 |
| @trim21/personal-pi-extensions | bwrap sandbox, workspace guard, opencode-style edit, more. | trim21 — https://pi.dev/packages/@trim21/personal-pi-extensions | Package (guards + tools) | 4 |
| latchkey | Injects API credentials into curl calls to third-party services. | imbue-ai — https://pi.dev/packages/latchkey | Package (credential helper) | 2 |
| tts / generate_image (omp built-ins) | Text-to-speech (Grok Voice, 5 voices) and image gen/edit inside the agent loop. | oh-my-pi — https://github.com/can1357/oh-my-pi | Core tools in fork | 2 |

---

## 3. Workflow extensions

| Name | What it does | Who / where | Implementation | Score |
|---|---|---|---|---|
| pi-subagents | Delegation to reviewer/oracle/scout/researcher/worker roles; foreground, background, parallel, chained; live inspector. | nicobailon — https://pi.dev/packages/pi-subagents (455.5K/mo); https://composio.dev/content/top-pi-extensions | Extension + parent skill | 5 |
| @tintinweb/pi-subagents | Claude-Code-like sub-agents: parallel exec, live widget, fleet view, custom types, mid-run steering, dynamic workflows. | tintinweb — https://pi.dev/packages/@tintinweb/pi-subagents | Extension hook | 4 |
| @gotgenes/pi-subagents | Focused in-process sub-agent core + typed API/lifecycle events; fork of tintinweb's. | gotgenes — https://pi.dev/packages/@gotgenes/pi-subagents | Extension hook | 3 |
| @henryqw/pi-subagent | Bounded single/parallel/chained delegation to isolated Pi roles. | HenryQW — https://pi.dev/packages/@henryqw/pi-subagent | Package | 3 |
| @quintinshaw/pi-dynamic-workflows | Fan out across 100s of subagents with model routing, token/cost accounting, resume, git-worktree isolation, `/workflows` TUI, `/deep-research`. | QuintinShaw — https://pi.dev/packages/@quintinshaw/pi-dynamic-workflows | Package (orchestrator + TUI) | 4 |
| /control (Ronacher) | One Pi agent sends prompts to another — minimal multi-agent without orchestration. | Ronacher — https://github.com/mitsuhiko/agent-stuff/blob/main/extensions/control.ts (cited: https://lucumr.pocoo.org/2026/1/31/pi/) | Extension (slash command) | 2 |
| agent-comms | Cross-harness comms mesh: rooms, DMs, presence, realtime push over TCP. | ExaDev — https://pi.dev/packages/agent-comms | Package | 2 |
| @plannotator/pi-extension | File-based plan mode (destructive cmds blocked) + browser UI to highlight/comment/annotate plans, diffs, specs with one-click feedback. | backnotprop — https://pi.dev/packages/@plannotator/pi-extension; https://composio.dev/content/top-pi-extensions | Extension + web UI | 5 |
| @narumitw/pi-plan-mode | Codex-like read-only `/plan` collaboration mode. | narumiruna — https://pi.dev/packages/@narumitw/pi-plan-mode | Extension hook | 3 |
| @janvitos/pi-plan-build | Plan safely, approve explicitly, then implement in-session or clean session. | janvitos — https://pi.dev/packages/@janvitos/pi-plan-build | Package | 3 |
| @mgiles/perk | Session-interior extension for the plan-oriented workflow. | mgiles — https://pi.dev/packages (recently published) | Extension | 2 |
| pi-autoresearch | Autonomous experiment loop (init/run/log_experiment tools, `/autoresearch` modes, widget + fullscreen + browser dashboards, confidence scoring, hooks, backpressure checks). | davebcn87 — https://pi.dev/packages/pi-autoresearch (README: "Inspired by karpathy/autoresearch"). NOTE: https://www.explainx.ai/blog/pi-minimal-agent-harness-mario-zechner-guide-2026 attributes a "pi-autoresearch" to Shopify with 300× test speedups — author mismatch, treat Shopify attribution as (unverified) | Extension + skills | 5 |
| pi-goal-list-loop-audit | Mission control for long runs: interview-drafted goals, audited task queue, metric/audit loops with detached auditor rechecking completions. | DraconDev — https://pi.dev/packages/pi-goal-list-loop-audit | Extension | 3 |
| Piolium | Multi-phase agentic security audits (up to 17 phases) with specialist sub-agents, isolated contexts, resumable state, PoC exploits. | vigolium — https://github.com/vigolium/piolium (cited: https://composio.dev/content/top-pi-extensions) | Extension + subagents | 4 |
| pi-simplify | Reviews recently changed code for clarity/consistency/maintainability. | MattDevy — https://pi.dev/packages/pi-simplify | Extension | 3 |
| /review (Ronacher) | Branch session tree into fresh review context, collect findings, bring fixes back; Codex-modeled UI for commits/diffs/PRs. | Ronacher — https://github.com/mitsuhiko/agent-stuff/blob/main/extensions/review.ts (cited: https://lucumr.pocoo.org/2026/1/31/pi/) | Extension (slash command) | 4 |
| pi-advisor-flow | Configurable Executor/Advisor flow (second model watches every turn). | philipbrembeck — https://pi.dev/packages/pi-advisor-flow | Extension | 3 |
| @langfuse/pi-observability-plugin | Traces prompts, turns, generations, tool calls to Langfuse. | Langfuse — https://pi.dev/packages/@langfuse/pi-observability-plugin (95.4K/mo) | Extension hook (event subscriber) | 4 |
| @langchain/langsmith-pi-extension | LangSmith tracing for Pi sessions. | langchain-ai — https://pi.dev/packages/@langchain/langsmith-pi-extension | Package | 3 |
| @braintrust/pi-extension | Auto-tracing of sessions/turns/LLM calls/tools to Braintrust. | braintrustdata — https://pi.dev/packages/@braintrust/pi-extension | Package | 3 |
| @raindrop-ai/pi-agent | Raindrop observability auto-tracing via subscriber or extension. | raindrop-ai — https://pi.dev/packages/@raindrop-ai/pi-agent | Package | 2 |
| @narumitw/pi-usage | Current-account usage + DeepSeek API balance display. | narumiruna — https://pi.dev/packages/@narumitw/pi-usage (44.5K/mo) | Extension | 3 |
| pi-harness-runtime | Codex-style `/usage` status + autonomous coding harness. | ManotLuijiu — https://pi.dev/packages/pi-harness-runtime | Extension (BETA per listing) | 2 |
| @narumitw/pi-stamp | Transcript timestamps, assistant metadata, tool timing. | narumiruna — https://pi.dev/packages/@narumitw/pi-stamp | Extension | 2 |
| billion-context (+ billion-context-pi) | Context-compression proxy folding consumed conversation into reversible prefix-cache-friendly form; Pi-specific variant is model-driven. | ranxianglei — https://pi.dev/packages/billion-context (151K/mo), https://pi.dev/packages/billion-context-pi | Package (proxy) | 3 |
| pi-cache-optimizer | Stable prompts, OpenAI-compatible cache keys, proxy-compat warnings, footer cache stats for KV-cache hits. | jiangge — https://pi.dev/packages/pi-cache-optimizer | Package | 3 |
| pi-rtk-optimizer | Optimizes RTK command rewriting + tool-output compaction. | MasuRii — https://pi.dev/packages/pi-rtk-optimizer | Extension | 2 |
| auto-model-router | Local cost/complexity-aware model router backed by OpenRouter (for Oh My Pi). | drewappling — https://pi.dev/packages/auto-model-router | Package | 3 |

---

## 4. UI/TUI extensions and themes

| Name | What it does | Who / where | Implementation | Score |
|---|---|---|---|---|
| pi-powerline-footer | Powerline-style status bar. | nicobailon — https://pi.dev/packages/pi-powerline-footer (49.1K/mo) | Extension (footer component) | 4 |
| pi-cc-extensions | Claude-Code-style TUI output + personal utilities. | minuque — https://pi.dev/packages/pi-cc-extensions | Extension (theme/TUI) | 3 |
| pi-open-tui | Polished TUI: animated logo header, Starship-style footer, rounded editor with model metadata, prompt-box messages. | OldSuns — https://pi.dev/packages/pi-open-tui | Extension + theme | 4 |
| @heyhuynhgiabuu/pi-pretty | Pretty terminal output: syntax-highlighted reads, colored bash, tree-view listings. | heyhuynhgiabuu — https://pi.dev/packages/@heyhuynhgiabuu/pi-pretty | Extension | 3 |
| @agimon-ai/doompi-ui | Leader-key menus, themes, TUI components for DoomPi/Pi. | AgiFlow — https://pi.dev/packages/@agimon-ai/doompi-ui | Extension | 2 |
| @agimon-ai/doompi-web-components | shadcn-style web primitives on Radix, Doom palette, runtime theme configs. | AgiFlow — https://pi.dev/packages/@agimon-ai/doompi-web-components | Theme | 2 |
| @goofansu/pi-stuff | Personal extensions + themes bundle. | goofansu — https://pi.dev/packages/@goofansu/pi-stuff | Package (mixed) | 2 |
| /answer (Ronacher) | Extracts questions from last agent response into a clean input box (his alternative to structured question tools). | Ronacher — https://github.com/mitsuhiko/agent-stuff/blob/main/extensions/answer.ts (cited: https://lucumr.pocoo.org/2026/1/31/pi/) | Extension (TUI input box) | 4 |
| /todos (Ronacher) | Surfaces `.pi/todos` markdown task files claimable by sessions. | Ronacher — https://github.com/mitsuhiko/agent-stuff/blob/main/extensions/todos.ts (cited: same) | Extension (command + files) | 3 |
| /files (Ronacher) | Lists session-touched files; reveal in Finder, diff in VS Code, quick-look (`shift+ctrl+r` last file). | Ronacher — https://github.com/mitsuhiko/agent-stuff/blob/main/extensions/files.ts (cited: same) | Extension (TUI + shell) | 3 |
| pi-intercom | Banner-only listing; appears to be a communications/UI package. | nicobailon — https://pi.dev/packages/pi-intercom | (unverified) package | 1 |
| pi-markdown-preview | Rendered Markdown + LaTeX preview with terminal, browser, PDF output. | omaclaren — https://pi.dev/packages/pi-markdown-preview | Package | 3 |
| /workflows TUI | Interactive workflow monitor inside dynamic-workflows. | QuintinShaw — https://pi.dev/packages/@quintinshaw/pi-dynamic-workflows | TUI overlay | 3 |
| /autoresearch dashboards | Always-on results widget, fullscreen scrollable overlay, live browser dashboard with chart + share card. | davebcn87 — https://pi.dev/packages/pi-autoresearch | Extension widgets | 4 |
| /ollama-setup TUI | Account management TUI: quota bars, per-model spend, catalog browser. | prawnbear — https://pi.dev/packages/pi-ollama-cloud-link | Extension TUI | 2 |
| pi-doom | Runs DOOM inside the pi TUI (proof that extensions can render anything). | badlogic — https://github.com/badlogic/pi-doom (cited: https://www.explainx.ai/blog/pi-minimal-agent-harness-mario-zechner-guide-2026) | Extension (TUI demo) | 1 |
| glimpseui | Native micro-UI: cross-platform WebView windows with bidirectional JSON for scripts/agents. | hazat — https://pi.dev/packages/glimpseui | Prompt/package (UI bridge) | 2 |
| pi-prompt-template-model | Model-selector prompt template extension. | nicobailon — https://pi.dev/packages/pi-prompt-template-model | Extension + prompt | 2 |

---

## 5. Integration extensions

| Name | What it does | Who / where | Implementation | Score |
|---|---|---|---|---|
| composio-x-pi (Composio) | Meta-tools + managed OAuth + triggers across 1000–1500+ apps (Slack, GitHub, Notion, Gmail); CLI-first via `composio` shell calls; remote sandbox for big data. | Composio — https://composio.dev/content/top-pi-extensions | External CLI used as shell tool | 4 |
| @llblab/pi-telegram | Telegram runtime adapter for Pi. | llblab — https://pi.dev/packages/@llblab/pi-telegram | Extension (chat adapter) | 3 |
| pi-mom (upstream) | Slack bot managing its own sandbox (see §1). | pi-mono — https://hoangyell.com/pi-mono-explained/ | Official package | 4 |
| confluence-cli | CLI for Atlassian Confluence page create/edit (agent-drivable). | pchuri — https://pi.dev/packages/confluence-cli | Package (CLI) | 2 |
| ACP → Zed (omp) | Drive the agent from inside Zed with buffer-aware reads and gated writes. | oh-my-pi — https://github.com/can1357/oh-my-pi; https://explainx.ai/blog/oh-my-pi-terminal-coding-agent-omp-mario-zechner-2026 | Core protocol (ACP) | 3 |
| tmux pattern | Stock answer to "no background bash": run Pi under tmux for full observability. | Documented at https://www.explainx.ai/blog/pi-minimal-agent-harness-mario-zechner-guide-2026 | Terminal multiplexer (no code) | 3 |
| pi-web-ui | Browser cockpit: chat, code, files, terminal, Git in one tab. | xing-shuyin — https://pi.dev/packages/pi-web-ui | Package (web UI) | 3 |
| Plannotator browser UI | Visual plan/diff/spec review with highlight + comment → structured agent feedback. | backnotprop — https://composio.dev/content/top-pi-extensions | Extension + web UI | 4 |
| @agentskit/doc-bridge | Human↔agent docs bridge: deterministic handoffs, doc-site links, memory→docs, optional RAG/chat. | AgentsKit-io — https://pi.dev/packages/@agentskit/doc-bridge | Package | 2 |
| pi-pods (upstream) | Deploy/manage LLMs on remote GPU pods with auto vLLM config for agentic workloads. | pi-mono — https://hoangyell.com/pi-mono-explained/ | Official package (infra) | 3 |
| pi-provider-litellm | LiteLLM proxy provider extension. | balcsida — https://pi.dev/packages/pi-provider-litellm (37.4K/mo) | Extension (provider) | 4 |
| pi-nvidia-nim (+ pi-extension-nvidia-nim) | NVIDIA NIM provider: 100+ models via build.nvidia.com; reasoning-compat variant. | xryul / Tibbee — https://pi.dev/packages/pi-nvidia-nim | Extension (provider) | 2 |
| pi-ollama-cloud-link | Ollama Cloud account: live model discovery + pricing metadata, cached web tools, `/ollama-setup` TUI. | prawnbear — https://pi.dev/packages/pi-ollama-cloud-link | Extension (provider) | 3 |
| @estebanforge/pi-antigravity-bridge | Gemini provider via Antigravity ACP server/`agy` CLI; antigravity/* in `/model` picker + no-patch MCP bridge. | estebanforge — https://pi.dev/packages (recently published) | Extension (provider) | 2 |
| pi-claude-bridge | Uses Claude Code (Agent SDK) as a model provider + `AskClaude` tool. | elidickinson — https://pi.dev/packages/pi-claude-bridge (42.1K/mo) | Extension (provider) | 3 |
| pi-freeflow | Thin provider relay: model list + dumb proxy + log; host pi-ai owns thinking. | trefeon — https://pi.dev/packages/pi-freeflow | Extension (provider) | 2 |
| @howaboua/pi-codex-conversion | Codex-oriented tool + prompt adapter. | howaboua — https://pi.dev/packages/@howaboua/pi-codex-conversion | Extension (compat) | 2 |

---

## 6. Skills and prompt-template packs

| Name | What it does | Who / where | Implementation | Score |
|---|---|---|---|---|
| bigpowers | 73 skills synthesizing 17 years of SE discipline into a prescriptive solo-dev methodology. | danielvm-git — https://pi.dev/packages/bigpowers (89.6K/mo) | Skill pack | 4 |
| @dietrichgebert/ponytail | "Lazy senior dev mode": the best code is the code you never wrote. | DietrichGebert — https://pi.dev/packages/@dietrichgebert/ponytail | Skill | 3 |
| pi-tandem | Shared agent system prompt + skills bundle. | tandem-skills — https://pi.dev/packages/pi-tandem | Skill pack | 3 |
| @7n/rules (+ @nitra/cursor) | Reference rules + skills syncable into repos (n- prefix convention). | nitra — https://pi.dev/packages/@7n/rules | Package (rules/skills) | 2 |
| agent-stuff skills (Ronacher) | Hand-crafted, throwaway-able skills: CDP web-browser, Pi-session reading for code review, commit-message/changelog behavior, uv-over-pip redirect (+ extension intercepting `pip`/`python`). | Ronacher — https://github.com/mitsuhiko/agent-stuff/tree/main/skills (cited: https://lucumr.pocoo.org/2026/1/31/pi/) | Skills (+ one tool_call-intercept extension) | 5 |
| autoresearch-create / -finalize / -hooks | Interview-to-loop setup, noisy-branch→clean-branches finalizer, ten reference hook scripts (notifications, learnings journal, anti-thrash…). | davebcn87 — https://pi.dev/packages/pi-autoresearch | Skills (bundled with extension) | 4 |
| @akagilnc/pi-workflow-roles | Soul-bound workflow roles for Pi. | akagilnc — https://pi.dev/packages/@akagilnc/pi-workflow-roles (44.4K/mo) | Package (roles) | 2 |
| @mutmutco/pi-plugin | MMI workflow skills + org-gates delivery. | mutmutco — https://pi.dev/packages/@mutmutco/pi-plugin | Package (skills) | 1 |
| @d3ara1n/pi-context-include | `@path` includes for AGENTS.md with recursive resolution. | d3ara1n — https://pi.dev/packages/@d3ara1n/pi-context-include | Extension (context compiler) | 4 |
| @narumitw/pi-btw (+ pi-btw by dbachelder) | `/btw` side-question/parallel side-conversation command. | narumiruna / dbachelder — https://pi.dev/packages/@narumitw/pi-btw, https://pi.dev/packages/pi-btw | Extension (command) | 3 |
| DoomPi bundles (@agimon-ai/doompi-*) | Typed extension contracts, telemetry/OTel controls, hashline anchors, config loader for DoomPi sessions. | AgiFlow — https://pi.dev/packages (pp.1–2: doompi-extension-contracts, doompi-telemetry, doompi-hashline, doompi-config) | Extension framework pieces | 2 |

---

## 7. What people complain is MISSING from pi (gaps)

Each gap is cited to the source that states it. "→" notes the community fill (if any).

1. **No MCP in core** — deliberate omission; MCP tools would bloat system context and break hot-reload/cache story (cited: https://lucumr.pocoo.org/2026/1/31/pi/, https://www.explainx.ai/blog/pi-minimal-agent-harness-mario-zechner-guide-2026). → pi-mcp-adapter, pi-mcp-extension, mcporter.
2. **No sub-agents in core** (cited: https://composio.dev/content/top-pi-extensions, explainx "didn't build" table). → §3 (pi-subagents et al.; built into omp).
3. **No plan mode in core** (cited: same; Ronacher: "I don't use plan mode", prefers Q&A back-and-forth — https://lucumr.pocoo.org/2026/1/31/pi/). → Plannotator, pi-plan-mode, pi-plan-build.
4. **No permission/approval system in core** — runs with user permissions; sandboxing is the user's job via Gondolin/Docker/OpenShell (cited: https://github.com/earendil-works/pi README "Permissions & Containerization"; explainx guide). → pi-permission-system, cc-safety-net, bwrap guard.
5. **No built-in todos** (cited: explainx "didn't build" table). → rpiv-todo, pi-goal-x, Ronacher /todos.
6. **No background bash** — tmux recommended instead (cited: explainx table). → pi-background-tasks.
7. **No verification layer** — harness guide mapping: Pi implements task/context/tools/loop/failure-handling but "done" (tests, CI gates) is intentionally yours (cited: explainx pi guide). → autoresearch checks.sh, pi-task verify gates, audit loops.
8. **Fragile string-replacement edits upstream** — whitespace/line-ending/stale-context failures; incomplete renames; print-debugging instead of real debugging; slow fork-exec search (cited: explainx omp article "The problem"). → fixed in omp (hashline, LSP, DAP, in-process grep); pi-hashline-edit-pro and pi-lens backport pieces.
9. **Single-provider billing fragility** — one API quota/429 kills the session (cited: explainx omp article). → omp roles + fallback chains; pi-provider-litellm; auto-model-router.
10. **Structured question-tools are disliked by at least one power user** — Ronacher rejects typed question dialogs, prefers natural prose (cited: https://lucumr.pocoo.org/2026/1/31/pi/). Counter-signal: rpiv-ask-user-question has 203.7K/mo downloads — the community disagrees with him.
11. **Supply-chain risk of the catalogue itself** — extensions run with full-system access; some may be vibe-coded; pin versions and read source (cited: https://composio.dev/content/top-pi-extensions "Wrap Up"; pi.dev package pages carry the same "Security note"). 5,681 packages with download-count skew = discovery/quality problem (observation from https://pi.dev/packages).
12. **Session portability across providers is limited** — underlying reality constraining cross-model handoffs (cited: Ronacher, "Agents Built for Agents Building Agents").
13. **Observed absences in top-100 catalogue (unverified, no dedicated package spotted on https://pi.dev/packages pp.1–2):** push-notification channels (email/Slack ping on loop finish — only autoresearch hook *examples* mention native notifications), voice/STT input (omp has TTS *output* only), Discord adapter (Slack mom + Telegram exist), and non-Zed IDE wiring.
14. **No awesome-list consensus found** — GitHub search for `awesome-pi` / `topic:pi-extension` returned nothing usable during this research (rate-limited search + JS-rendered pages); pi.dev catalogue + npm keyword `pi-package` is the de-facto index. Treat any "awesome-pi" link as (unverified).

---

## Takeaways for a personal pi fork (top-10 install order)

1. pi-mcp-adapter · 2. pi-web-access · 3. pi-subagents · 4. rpiv-todo ·
5. pi-lens · 6. @plannotator/pi-extension · 7. pi-autoresearch ·
8. @gotgenes/pi-permission-system or cc-safety-net · 9. pi-memory or pi-hermes-memory ·
10. pi-powerline-footer + Ronacher's /answer + /files (copy, don't install — they're single files meant for remixing).
Consider omp instead of stock pi if you want hashline+LSP+DAP without assembling extensions.
