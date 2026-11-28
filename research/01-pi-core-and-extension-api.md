# Architecture and Extension Surface of the Pi Coding Agent Core

> **Target Audience:** Solo developers, systems architects, and harness engineers building personal forks, embedded runners, or customized autonomous agent workflows on top of Pi.  
> **Source Repository:** [earendil-works/pi (mirrored/upstream: badlogic/pi-mono)](https://github.com/earendil-works/pi)  
> **Official Site:** [https://pi.dev](https://pi.dev)  
> **Author & Design Philosophy:** Mario Zechner ([What I learned building an opinionated and minimal coding agent](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/))  
> **Published Packages:** `@earendil-works/pi-coding-agent` (historically `@mariozechner/pi-coding-agent`), `@earendil-works/pi-ai`, `@earendil-works/pi-agent-core`, `@earendil-works/pi-tui`.

---

## 1. Architecture: The Five Packages

The Pi monorepo is intentionally factored into decoupled packages with strict separation between LLM protocol abstraction, the core agent execution loop, interactive terminal rendering, the full coding agent implementation, and client/web runtimes.

```
┌────────────────────────────────────────────────────────────────────────┐
│                        pi-coding-agent / CLI                           │
│  - 4 Built-in Tools (read, write, edit, bash)                         │
│  - Session Manager (JSONL Tree, Branching, Fork, Clone)               │
│  - Context Compaction & Branch Summaries                              │
│  - Extension Loader (jiti TypeScript), Package Manager, Trust Engine   │
│  - CLI / Headless / Print / JSON / RPC Modes                           │
└──────────────────┬───────────────────────────────┬─────────────────────┘
                   │                               │
┌──────────────────▼──────────────┐ ┌──────────────▼─────────────────────┐
│          pi-agent-core          │ │               pi-tui               │
│  - Turn-based Agent Loop        │ │  - Retained-mode Component Tree    │
│  - Tool Execution & Validation  │ │  - Differential Line Rendering     │
│  - Message Queues (Steer/Follow)│ │  - Native Scrollback & Fullscreen  │
│  - Abort Coordination & Retries │ │  - Kitty Keyboard Protocol         │
└──────────────────┬──────────────┘ └────────────────────────────────────┘
                   │
┌──────────────────▼──────────────┐ ┌────────────────────────────────────┐
│              pi-ai              │ │         pi-web-ui / client         │
│  - 30+ Provider Adapters        │ │  - Browser & Web-based Frontend    │
│  - 4 APIs (Chat, Resp, Messages)│ │  - RPC Client Bridge / Protocol    │
│  - Cross-Model Thinking Handoff │ │  - Headless UI Relay               │
│  - OAuth Flows (Claude, Codex)  │ │                                    │
└─────────────────────────────────┘ └────────────────────────────────────┘
```

### 1. `pi-ai` (`@earendil-works/pi-ai` / `packages/ai`)
* **Role:** Universal LLM abstraction and streaming protocol layer.
* **Core Responsibilities:**
  * Bridges over 30 LLM providers across four fundamental API paradigms: `openai-completions` (Chat Completions), `openai-responses` (Responses API), `anthropic-messages` (Messages API), and `google` (Gemini API).
  * Seamless cross-provider **context handoff**: serializes thinking traces into `<thinking>...</thinking>` XML blocks and replays provider-specific signed blobs/opaque tokens across models mid-session.
  * Native streaming with end-to-end `AbortController` cancellation support down to HTTP sockets and child processes.
  * Structured tool validation using TypeBox schemas and AJV, supporting split tool outputs (one payload for the LLM, structured `details` for UI rendering).
  * Browser and edge compatibility (supports CORS requests directly for Anthropic and xAI).
  * Centralized OAuth implementation supporting subscription login (Anthropic Claude Pro/Max, OpenAI Codex ChatGPT Plus/Pro, GitHub Copilot, Meta Muse, xAI, Kimi, OpenRouter).
* **Source:** [`packages/ai/README.md`](https://github.com/earendil-works/pi/blob/main/packages/ai/README.md), [`packages/ai/src/types.ts`](https://github.com/earendil-works/pi/blob/main/packages/ai/src/types.ts).

### 2. `pi-agent-core` (`@earendil-works/pi-agent-core` / `packages/agent`)
* **Role:** Headless agent execution scaffold and turn coordinator.
* **Core Responsibilities:**
  * Drives the core agent turn-loop: constructing provider requests, dispatching tool calls, receiving results, handling transient retries, and determining turn completion.
  * Implements dual message queues: **steering messages** (injected immediately after the active turn's tool execution finishes, before the next LLM call) and **follow-up messages** (queued until the entire agent settles).
  * Manages actionable lifecycle boundaries (`turn_end`, `agent_before_settle`, `agent_settled`) where extensions can append entries or continue execution.
  * Completely independent of terminal, filesystem, or operating-system interfaces, enabling embedded execution in Node.js, Bun, workers, or browser runtimes.
* **Source:** [`packages/agent/README.md`](https://github.com/earendil-works/pi/blob/main/packages/agent/README.md), [`packages/agent/src/types.ts`](https://github.com/earendil-works/pi/blob/main/packages/agent/src/types.ts).

### 3. `pi-coding-agent` (`@earendil-works/pi-coding-agent` / `packages/coding-agent`)
* **Role:** The primary coding agent runtime, CLI harness, and extension ecosystem.
* **Core Responsibilities:**
  * Ships the minimal 4 core tools: `read`, `write`, `edit`, and `bash` (plus optional disabled-by-default tools: `grep`, `find`, `ls`, and Windows `powershell`).
  * Manages the non-destructive **Session Tree** in JSONL format, tracking conversational branching, forks, clones, labels, and metadata.
  * Implements threshold-based and manual **Context Compaction** with rolling summary entries and branch summarization.
  * Runtime loader powered by `jiti` that loads TypeScript/JavaScript extensions, custom slash commands, tools, themes, prompt templates, and skills directly without a pre-compilation step.
  * Package manager (`pi install`, `pi remove`, `pi update`) resolving npm, git, and local packages.
  * Dispatches multiple operating modes: interactive terminal UI (TUI), one-shot `--print`, line-delimited `--mode json`, and bidirectional `--mode rpc`.
  * Context assembly engine combining base prompt (<1,000 tokens), project `AGENTS.md` context files, discovered skills, and active tools.
* **Source:** [`packages/coding-agent/README.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/README.md), [`packages/coding-agent/docs/index.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/index.md).

### 4. `pi-tui` (`@earendil-works/pi-tui` / `packages/tui`)
* **Role:** High-performance retained-mode terminal UI library.
* **Core Responsibilities:**
  * Implements **differential line rendering**: maintains an internal backbuffer and compares the rendered line tree with previously written lines, redrawing only changed viewport rows. This preserves native terminal scrollback and mouse wheel scrolling without hijacking the whole screen.
  * Provides an optional alternative fullscreen mode (`tuiMode: "fullscreen"`) with sticky editor/footer and independently scrollable, searchable transcript.
  * Component architecture (`Component`, `Container`, `TUI`) with input editors, autocomplete overlays, modal dialogs, status widgets, and theme styling.
  * Advanced keyboard support including Kitty Keyboard Protocol parsing for distinguishing modifier combinations (e.g. `Super`, `Shift+Enter`).
* **Source:** [`packages/tui/README.md`](https://github.com/earendil-works/pi/blob/main/packages/tui/README.md), [Mario Zechner Blog](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/#toc_6).

### 5. `pi-web-ui` / `client` (`packages/client`)
* **Role:** Headless client protocol adapters and web interface.
* **Core Responsibilities:**
  * Houses web-based UI prototypes, client bindings, and RPC protocol consumers.
  * Enables connecting remote web browsers or lightweight IDE frontends to Pi subprocesses running in RPC or server modes.
* **Source:** [`packages/client`](https://github.com/earendil-works/pi/tree/main/packages/client), [`packages/coding-agent/docs/rpc.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md).

---

## 2. Core Features Inventory

Every entry below represents a concrete feature of the Pi core runtime, documented with its source URL, implementation mechanism in Pi terms, and a usefulness score (1–5) for a solo developer building a personal fork/harness.

### 2.1 Non-Destructive Session Tree & In-Place Branching
* **What it does:** Stores conversation history as a JSONL tree using `id` and `parentId` pointers, allowing users to navigate to earlier messages (`/tree`), branch alternatives, fork into new files (`/fork`), or clone paths (`/clone`) without destroying abandoned conversation turns.
* **Where it lives:** [docs/sessions.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sessions.md), [docs/session-format.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md).
* **Implementation:** Core change in `pi-coding-agent` (`SessionManager`, `buildContextEntries`, `session-manager.ts`).
* **Usefulness Score:** **5/5** — Essential for personal harnesses; allows non-destructive trial-and-error exploration and tree search without data loss.

### 2.2 Rolling Context Compaction & Split-Turn Spans
* **What it does:** Automatically summarizes older turns into a `CompactionEntry` when context exceeds `contextWindow - reserveTokens` (default 16k reserve), retaining recent turns (`keepRecentTokens`, default 20k) and replaying accumulated file operations without rewriting history files.
* **Where it lives:** [docs/compaction.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/compaction.md).
* **Implementation:** Core change in `pi-coding-agent` (`packages/coding-agent/src/core/compaction/`).
* **Usefulness Score:** **5/5** — Mandatory for long-running workflows to avoid context exhaustion while maintaining prompt-cache affinity.

### 2.3 Branch Summarization
* **What it does:** When jumping branches via `/tree`, generates a concise summary of the abandoned branch and injects it as a `BranchSummaryEntry` at the new leaf so insights from dead ends are carried over.
* **Where it lives:** [docs/compaction.md#branch-summaries](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/compaction.md), [docs/sessions.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sessions.md).
* **Implementation:** Core change in `pi-coding-agent` (`BranchSummaryEntry`, `/tree` command handler).
* **Usefulness Score:** **4/5** — High leverage when switching between architectural approaches.

### 2.4 Dynamic Model Switching & Scoped Cycling
* **What it does:** Allows hot-swapping the active LLM mid-session via `/model`, `Ctrl+L`, or cycling with `Ctrl+P`, with an interactive scoped model picker (`/scoped-models`) and automatic cross-model thinking tag normalization.
* **Where it lives:** [docs/models.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md), [docs/settings.md#model-and-thinking](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md#model-and-thinking).
* **Implementation:** Core change across `pi-ai` and `pi-coding-agent` (`ModelRegistry`, `model_change` entry).
* **Usefulness Score:** **5/5** — Critical for cost optimization (e.g. fast cheap models for exploration, frontier models for refactoring).

### 2.5 Multi-Tier Thinking Levels
* **What it does:** Regulates model reasoning effort across 7 normalized levels (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`), automatically mapped to provider-specific parameters (e.g. Anthropic `budget_tokens`, OpenAI `reasoning_effort`).
* **Where it lives:** [docs/models.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md), [docs/keybindings.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/keybindings.md).
* **Implementation:** Core change in `pi-ai` and `pi-coding-agent` (`ThinkingLevelChangeEntry`, `/thinking`, `Shift+Tab`).
* **Usefulness Score:** **5/5** — Prevents token waste on trivial tasks while unlocking maximum reasoning depth for hard architectural bugs.

### 2.6 Dual Message Queues: Steering vs. Follow-Up
* **What it does:** Accepts user input while the agent is running; pressing `Enter` queues a **steering** message (injected immediately after current tool batch finishes), while `Alt+Enter` queues a **follow-up** message (injected only after the agent completely settles). `Alt+Up` dequeues back to the editor.
* **Where it lives:** [docs/usage.md#change-direction](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/usage.md#change-direction), [docs/rpc-commands.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md).
* **Implementation:** Core change in `pi-agent-core` (`queue_update`, `steer`, `follow_up`).
* **Usefulness Score:** **5/5** — Superior UX compared to agents that lock the terminal during streaming.

### 2.7 Headless RPC Mode
* **What it does:** Runs Pi as a long-lived subprocess over stdio, processing strict JSONL command records (33 typed commands like `prompt`, `steer`, `fork`, `compact`) and streaming session events back.
* **Where it lives:** [docs/rpc.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md), [docs/rpc-commands.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md).
* **Implementation:** Core change in `pi-coding-agent` (`src/modes/rpc/`).
* **Usefulness Score:** **5/5** — Fundamental building block for custom wrappers, IDE extensions, or multi-agent orchestrators.

### 2.8 Print Mode & CLI Pipelines
* **What it does:** Executes one-shot prompts non-interactively (`pi -p "query"`), accepts piped stdin (`git diff | pi -p "review"`), writes raw assistant response to stdout, and exits with standard exit codes.
* **Where it lives:** [docs/cli.md#invocation-and-output](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md#invocation-and-output).
* **Implementation:** Core change in `pi-coding-agent` (`src/modes/print/`).
* **Usefulness Score:** **5/5** — Cleanest way to use Pi inside shell scripts, git hooks, or CI/CD pipelines.

### 2.9 Structured JSON Event Stream Mode
* **What it does:** Executes one-shot tasks with `--mode json`, outputting a stream of JSONL lifecycle events (`agent_start`, `message_update`, `tool_execution_start`, `agent_settled`) for headless consumption.
* **Where it lives:** [docs/json.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/json.md).
* **Implementation:** Core change in `pi-coding-agent` (`src/modes/json-event.ts`).
* **Usefulness Score:** **4/5** — Excellent for logging, metrics, and external process supervision.

### 2.10 Comprehensive TypeScript SDK
* **What it does:** Exposes `createAgentSession()` to initialize, configure, prompt, stream, fork, and dispose agent sessions directly in-process within Node.js/Bun applications.
* **Where it lives:** [docs/sdk.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md).
* **Implementation:** Core change in `pi-coding-agent` (`packages/coding-agent/src/core/sdk.ts`).
* **Usefulness Score:** **5/5** — The primary path for embedding Pi directly into a custom server or harness without subprocess overhead.

### 2.11 Settings Subsystem (`settings.json`)
* **What it does:** Cascading user (`~/.pi/agent/settings.json`) and project (`.pi/settings.json`) configuration controlling tools (`defaultTools`), models, compaction limits, retries, shell paths, themes, and resource paths.
* **Where it lives:** [docs/settings.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md).
* **Implementation:** Core change in `pi-coding-agent` (`SettingsManager`).
* **Usefulness Score:** **4/5** — Clean, predictable configuration schema with project-level overrides.

### 2.12 Configurable Keybinding Engine
* **What it does:** Maps arbitrary physical keys and terminal sequences to named actions (`app.interrupt`, `app.session.tree`, `app.model.cycleForward`, `tui.altScreen.search`) in `keybindings.json`, supporting the Kitty Keyboard Protocol.
* **Where it lives:** [docs/keybindings.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/keybindings.md).
* **Implementation:** Core change in `pi-coding-agent` and `pi-tui` (`KeybindingsManager`).
* **Usefulness Score:** **3/5** — Crucial for personal ergonomic customization in the terminal.

### 2.13 Built-in Slash Commands Subsystem
* **What it does:** Searchable command palette triggered by `/` in the editor (`/model`, `/thinking`, `/tree`, `/fork`, `/compact`, `/export`, `/trust`, `/reload`, etc.) that seamlessly aggregates built-in, extension, skill, and prompt-template commands.
* **Where it lives:** [docs/slash-commands.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/slash-commands.md).
* **Implementation:** Core change in `pi-coding-agent` (`SlashCommandsRegistry`).
* **Usefulness Score:** **4/5** — Unified command registry makes extensions discoverable to users.

### 2.14 `@file` References & Interactive Autocomplete
* **What it does:** Inlines text files or attached images into the prompt by typing `@path` with interactive fuzzy tab-completion, resolving paths relative to the current workspace.
* **Where it lives:** [docs/usage.md#enter-a-prompt](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/usage.md#enter-a-prompt), [docs/cli.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md).
* **Implementation:** Core change in `pi-coding-agent` (`src/core/resource-loader.ts` & editor autocomplete).
* **Usefulness Score:** **5/5** — Drastically speeds up prompt composition by embedding files inline.

### 2.15 Bash `!` and `!!` Passthrough
* **What it does:** Executes local terminal commands directly from the editor prompt: `!command` runs the command and appends stdout/stderr to the conversation for the LLM; `!!command` runs it locally without sending output to the model.
* **Where it lives:** [docs/usage.md#run-a-terminal-command](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/usage.md#run-a-terminal-command).
* **Implementation:** Core change in `pi-coding-agent` (`src/core/bash-executor.ts` & editor input parser).
* **Usefulness Score:** **5/5** — Essential for checking git status or running tests without leaving the prompt loop.

### 2.16 Terminal Image Ingestion & Inline Rendering
* **What it does:** Supports reading images from disk (`read`), pasting images from clipboard (`Ctrl+V`), and rendering them inline in compatible terminals (Kitty, iTerm2 protocols) with automatic resizing (default 2000x2000 JPEG quality 80) to conserve tokens.
* **Where it lives:** [docs/usage.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/usage.md), [docs/settings.md#terminal-and-display](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md#terminal-and-display).
* **Implementation:** Core change across `pi-ai` (image blocks), `pi-tui` (inline escape protocols), and `pi-coding-agent`.
* **Usefulness Score:** **4/5** — Invaluable for UI/frontend debugging and reviewing visual artifacts.

### 2.17 Project Trust Isolation Model
* **What it does:** Distinguishes between trusted and untrusted repositories; prompts before loading project-level extensions, prompt templates, skills, or settings to prevent untrusted repos from running malicious code on launch.
* **Where it lives:** [docs/security.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md), [docs/settings.md#interaction](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md#interaction).
* **Implementation:** Core change in `pi-coding-agent` (`TrustManager`, `ProjectTrustEvent`).
* **Usefulness Score:** **4/5** — Necessary guardrail when cloning unfamiliar third-party repositories.

### 2.18 Prompt Cache Lifetimes & Idle Cache Warming
* **What it does:** Tracks provider cache TTLs and proactively keeps prompt caches warm during streaming or idle periods (`cacheWarming: "streaming" | "idle"`) if estimated avoided cache-miss costs exceed $0.05.
* **Where it lives:** [docs/models.md#prompt-cache-lifetimes](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md#prompt-cache-lifetimes), [docs/settings.md#model-and-thinking](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md#model-and-thinking).
* **Implementation:** Core change in `pi-coding-agent` (`CacheWarmer`, `UsageEntry`).
* **Usefulness Score:** **4/5** — Saves significant money and reduces latency when working with massive context windows on Anthropic.

---

## 3. The Extension API: Events, Hooks, and UI Surface

Pi provides an extensive, type-safe extension surface. An extension is a TypeScript file exporting a default factory function:

```typescript
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  // Register tools, commands, shortcuts, flags, renderers, and event hooks
}
```

Extensions are executed in-process via `jiti` without needing pre-compilation.

### 3.1 Exhaustive Event / Hook Registry (`pi.on(event, handler)`)

The following is the complete, verified list of events defined in [`src/core/extensions/types.ts`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/extensions/types.ts):

| Event Name | Parameter Type | Can Mutate / Return? | Description |
|---|---|---|---|
| `project_trust` | `ProjectTrustEvent` | Returns `decision: "yes" \| "no"` | Invoked before project-level resources load to decide trust. |
| `resources_discover` | `ResourcesDiscoverEvent` | Returns additional resource paths | Discovers extensions, skills, prompts, themes dynamically. |
| `session_start` | `SessionStartEvent` | Notification | Fired when a session begins or is resumed. |
| `session_info_changed` | `SessionInfoChangedEvent` | Notification | Fired when the session display name is changed or cleared. |
| `session_before_switch`| `SessionBeforeSwitchEvent`| Can cancel switch | Fired before switching to another session file. |
| `session_before_fork` | `SessionBeforeForkEvent` | Can cancel fork | Fired before creating a session fork from a historic entry. |
| `session_before_compact`| `SessionBeforeCompactEvent`| Can cancel or provide custom summary | Pre-compaction hook; can customize summary or cancel. |
| `session_compact` | `SessionCompactEvent` | Notification | Fired after compaction successfully writes a `CompactionEntry`. |
| `session_compact_failed`| `SessionCompactFailedEvent`| Notification | Fired when LLM summarization fails during compaction. |
| `session_shutdown` | `SessionShutdownEvent` | Cleanup (async) | Final cleanup hook before process exit or session teardown. |
| `session_before_tree` | `SessionBeforeTreeEvent` | Can cancel navigation | Fired before jumping to another node in the session tree. |
| `session_tree` | `SessionTreeEvent` | Notification | Fired after tree navigation completes. |
| `context` | `ContextEvent` | Returns transformed messages | Transforms active conversation messages before LLM call (excluding system prompt & tools). |
| `context_with_system` | `ContextWithSystemEvent` | Returns transformed full transcript | Advanced hook to transform the entire transcript, including system messages at index 0. |
| `cache_warming_decision`| `CacheWarmingDecisionEvent`| Returns `{ action: "warm" \| "stop" }` | Overrides idle prompt-cache warming decisions. |
| `before_provider_request`| `BeforeProviderRequestEvent`| Returns payload override | Inspects or alters the raw payload sent to the model API. |
| `before_provider_headers`| `BeforeProviderHeadersEvent`| Returns header overrides | Appends or modifies HTTP headers sent to the provider. |
| `after_provider_response`| `AfterProviderResponseEvent`| Notification | Inspects raw HTTP response metadata before body parsing. |
| `provider_stream_event`| `ProviderStreamEvent` | Notification | Fires for each raw SSE/chunk parsed before Pi normalizes it. |
| `before_agent_start` | `BeforeAgentStartEvent` | Returns system prompt / tools overrides | Pre-run hook: can alter system prompt, prompt options, or tool loadout. |
| `agent_start` | `AgentStartEvent` | Notification | Fired when an agent run begins. |
| `agent_end` | `AgentEndEvent` | Notification | Fired when a low-level agent run ends (before retries/recovery). |
| `agent_before_settle` | `AgentBeforeSettleEvent` | Returns `{ entries, continue: true }` | **Actionable boundary:** append custom entries and trigger an extra turn. |
| `agent_settled` | `AgentSettledEvent` | Notification (idle) | Fired when Pi has completely finished all turns and queues. |
| `ui_prompt_start` | `UIPromptStartEvent` | Notification | Fired when user submits a prompt in the interactive UI. |
| `ui_prompt_end` | `UIPromptEndEvent` | Notification | Fired when the prompt cycle completes in the interactive UI. |
| `turn_start` | `TurnStartEvent` | Notification | Fired before a single assistant turn begins. |
| `turn_end` | `TurnEndEvent` | Returns `{ entries, continue: true }` | **Actionable boundary:** inspect turn results and optionally continue run. |
| `message_start` | `MessageStartEvent` | Notification | Fired when an assistant or user message starts. |
| `message_update` | `MessageUpdateEvent` | Notification | Emitted during streaming (deltas for text, thinking, tool calls). |
| `message_end` | `MessageEndEvent` | Returns replacement message | Intercepts and replaces finalized messages. |
| `tool_execution_start` | `ToolExecutionStartEvent` | Notification | Fired when a tool starts executing. |
| `tool_execution_update`| `ToolExecutionUpdateEvent`| Notification | Partial progress updates emitted by a long-running tool. |
| `tool_execution_end` | `ToolExecutionEndEvent` | Notification | Fired when a tool finishes execution. |
| `model_select` | `ModelSelectEvent` | Notification | Fired when user or extension changes the active model. |
| `thinking_level_select`| `ThinkingLevelSelectEvent`| Notification | Fired when the thinking level is altered. |
| `tool_call` | `ToolCallEvent` | Can mutate arguments or block | Pre-tool guard: inspects args, blocks execution, or modifies parameters. |
| `tool_result` | `ToolResultEvent` | Can mutate result | Post-tool hook: mutates tool results or details before LLM sees them. |
| `user_bash` | `UserBashEvent` | Returns `{ operations \| result }` | Intercepts interactive `!` bash commands before execution. |
| `input` | `InputEvent` | Returns transformed input / handles | Intercepts raw terminal input before command or template expansion. |

### 3.2 Registration Surface on `ExtensionAPI` (`pi.*`)

The `pi` object passed to the extension factory provides the following methods:

* **Custom Tools:**
  * `pi.registerTool(definition)`: Registers an LLM-callable tool with TypeBox parameter schema, markdown description, prompt guidelines, and an `execute(args, ctx)` function returning `{ content, details }`.
  * `pi.getActiveTools()` / `pi.setActiveTools(names)` / `pi.getAllTools()`: Dynamically toggles active tools without restarting the session.
* **Custom Commands, Shortcuts, and CLI Flags:**
  * `pi.registerCommand(name, options)`: Registers a `/command` with autocompletion and command handler receiving `(args, ctx: ExtensionCommandContext)`.
  * `pi.registerShortcut(keyId, options)`: Binds a keyboard shortcut (e.g. `ctrl+shift+b`) to a handler.
  * `pi.registerFlag(name, options)` / `pi.getFlag(name)`: Adds custom CLI flags (e.g. `pi --my-flag`) accessible to extensions.
* **Message & Entry Injection:**
  * `pi.sendUserMessage(content, options)`: Injects a user message, triggering an agent turn with optional `deliverAs: "steer" | "followUp"`.
  * `pi.sendMessage(message, options)`: Injects a `CustomMessage` that participates in LLM context.
  * `pi.appendEntry(customType, data)`: Persists arbitrary state into the session tree without polluting LLM context.
* **Renderers & Transformers:**
  * `pi.registerMessageRenderer(customType, renderer)`: Custom TUI rendering component for injected custom messages.
  * `pi.registerEntryRenderer(customType, renderer)`: Custom TUI rendering component for custom session entries.
  * `pi.registerMarkdownTransformer(transformer)`: Transforms markdown text before Pi renders it in the transcript.
* **Model & Provider Registration:**
  * `pi.registerProvider(name, config)` / `pi.registerNativeProvider(provider)`: Registers a custom model provider, custom API streaming handler, or OAuth login handler.
  * `pi.unregisterProvider(name)`: Removes a registered provider.
  * `pi.setModel(model)` / `pi.getThinkingLevel()` / `pi.setThinkingLevel(level)`: Dynamically configures model and reasoning effort.
* **Session Metadata & Execution:**
  * `pi.setSessionName(name)` / `pi.getSessionName()`: Manages session display name.
  * `pi.setLabel(entryId, label)`: Sets bookmark labels on specific entries in the tree.
  * `pi.exec(command, args, options)`: Safely executes a child process.
  * `pi.events`: Shared `EventBus` allowing inter-extension communication.

### 3.3 Terminal UI Control (`ctx.ui`)

In interactive mode, handlers receive `ctx.ui` (`ExtensionUIContext`), exposing:
* **Interactive Dialogs:** `ctx.ui.select(title, options)`, `ctx.ui.confirm(title, message)`, `ctx.ui.input(title, placeholder)`, `ctx.ui.editor(title, prefill)` (multi-line modal text editor).
* **Notifications & Status:** `ctx.ui.notify(message, type)`, `ctx.ui.setStatus(key, text)` (footer status line), `ctx.ui.setTitle(title)` (terminal tab title).
* **Working Loader Customization:** `ctx.ui.setWorkingMessage(msg)`, `ctx.ui.setWorkingVisible(bool)`, `ctx.ui.setWorkingIndicator({ frames, intervalMs })`, `ctx.ui.setHiddenThinkingLabel(label)`.
* **Component Injection:**
  * `ctx.ui.setWidget(key, lines | factory)`: Renders custom widgets above or below the input editor.
  * `ctx.ui.setHeader(factory)`: Replaces or augments the startup header.
  * `ctx.ui.setFooter(factory)`: Replaces the status bar footer with custom metrics.
  * `ctx.ui.custom(factory, options)`: Renders a completely custom focusable interactive component or popup overlay.
* **Editor Integration:** `ctx.ui.setEditorComponent(factory)` (allows replacing the entire input editor, e.g. for Vim mode via `CustomEditor`), `ctx.ui.setEditorText(text)`, `ctx.ui.getEditorText()`, `ctx.ui.pasteToEditor(text)`, `ctx.ui.addAutocompleteProvider(factory)`.
* **Theme Management:** `ctx.ui.theme`, `ctx.ui.getAllThemes()`, `ctx.ui.getTheme(name)`, `ctx.ui.setTheme(name)`.

### 3.4 Command Context (`ExtensionCommandContext`)

Inside slash command handlers (`pi.registerCommand`), `ctx` adds operations prohibited during lifecycle events to prevent deadlocks:
* `await ctx.waitForIdle()`: Waits for any active streaming run to settle.
* `await ctx.newSession(options)`: Spawns a clean session.
* `await ctx.fork(entryId, options)`: Forks the session from a historic node.
* `await ctx.navigateTree(targetId, options)`: Navigates to another branch, optionally generating branch summaries.
* `await ctx.switchSession(path, options)`: Switches active session file.
* `await ctx.reload()`: Hot-reloads all extensions, skills, templates, and keybindings.

---

## 4. Formats, Manifests, and Package Distribution

### 4.1 Skills Format (`SKILL.md`)
Pi implements the portable [Agent Skills specification](https://agentskills.io/specification). Skills are directories containing a `SKILL.md` file:
```text
my-skill/
├── SKILL.md
├── scripts/
├── references/
└── assets/
```
**`SKILL.md` Structure:**
```markdown
---
name: my-skill
description: Comprehensive explanation of what the skill does and when the agent should invoke it.
license: MIT
compatibility: optional environment requirements
allowed-tools: ["read", "bash"]
disable-model-invocation: false
---

# Instructions for the model
Detailed guidance, workflows, and references to bundled scripts.
```
* **Routing:** At startup, only `name` and `description` are placed in the model's system prompt (progressive disclosure). The model reads `SKILL.md` via `read` on demand when a matching user request arrives.
* **Manual Invocation:** Skills can be explicitly triggered by users via `/skill:name [arguments]`.

### 4.2 Prompt Template Format
Prompt templates are individual Markdown files located in prompt directories (`~/.pi/agent/prompts/` or `.pi/prompts/`). The filename defines the slash command (e.g. `review.md` becomes `/review`).
```markdown
---
description: Review staged git changes
argument-hint: "[focus]"
---
Review the following git changes. Focus especially on ${1:-correctness and security}.
Context arguments: $@
```
* **Substitutions:** Positional `$1`, `$2`, all arguments `$@` or `$ARGUMENTS`, and defaults `${1:-default}`.
* Templates expand directly in the editor before turning into a user message.

### 4.3 Theme Format (`theme.json`)
Themes control ANSI colors in the TUI and HTML exports:
```json
{
  "$schema": "https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/src/modes/interactive/theme/theme-schema.json",
  "name": "my-theme",
  "vars": {
    "primary": "#38bdf8",
    "bg": "#0f172a"
  },
  "colors": {
    "accent": "primary",
    "text": "#f8fafc",
    "muted": "#64748b",
    "userMessageBg": "bg",
    "toolTitle": "#fbbf24"
  },
  "export": {
    "pageBg": "#0f172a"
  }
}
```
* Supports RGB hex (`#00aaff`), 256 ANSI indices (`39`), variable references (`primary`), or empty string `""` for terminal default.
* Supports dual themes (`"theme": "light/dark"`) which automatically switch based on terminal appearance.

### 4.4 Pi Package Format (`package.json` "pi" Manifest)
A Pi Package distributes extensions, skills, prompt templates, and themes in a single bundle.
```json
{
  "name": "@example/pi-awesome-pack",
  "version": "1.0.0",
  "keywords": ["pi-package"],
  "pi": {
    "extensions": ["./src/index.ts"],
    "skills": ["./skills/*"],
    "prompts": ["./prompts/*.md"],
    "themes": ["./themes/*.json"],
    "image": "./preview.png"
  },
  "peerDependencies": {
    "@earendil-works/pi-ai": "*",
    "@earendil-works/pi-agent-core": "*",
    "@earendil-works/pi-coding-agent": "*",
    "@earendil-works/pi-tui": "*",
    "typebox": "*"
  },
  "dependencies": {
    "chalk": "^5.0.0"
  }
}
```
* **Critical Rule:** Host-provided core packages must **always** be listed under `peerDependencies` with `*` and never under `dependencies` to avoid class duplication and broken instanceof checks.

### 4.5 Package Installation (`pi install`)
* **Sources:**
  * npm: `pi install npm:@example/pi-tools@1.0.0` (pinned, downloaded to Pi's managed npm store).
  * git: `pi install git:github.com/example/pi-tools@v1` (cloned and checked out to pinned ref).
  * URL: `pi install https://github.com/example/pi-tools` (treated as git repo).
  * Local: `pi install ./local-dir` (linked by path without copying).
* **Scope:** Installs to user settings by default; `--local` or `-l` writes to project `.pi/settings.json`.
* **Management:** `pi list` inspects installed packages; `pi remove <source>` uninstalls; `pi update --extensions` reconciles installations.

---

## 5. Provider & Model Support in `pi-ai`

Pi includes native zero-dependency drivers for over 30 providers and endpoints in [`packages/ai/src/providers`](https://github.com/earendil-works/pi/tree/main/packages/ai/src/providers).

### 5.1 Supported Providers Matrix

| Provider Identifier | Primary Auth Method | Env Variable | Capabilities / Features |
|---|---|---|---|
| `anthropic` | OAuth / API Key | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_OAUTH_TOKEN` | Claude 3.5/3.7/4/5, adaptive thinking, prompt caching, bearer tokens. |
| `openai` | API Key | `OPENAI_API_KEY` | GPT-4o, GPT-5, o1/o3 reasoning, structured outputs, prompt caching. |
| `openai-codex` | OAuth (Subscription) | Stored OAuth Token | ChatGPT Plus/Pro subscription login, Codex Responses API. |
| `google` | API Key | `GEMINI_API_KEY` | Gemini 1.5, 2.0, 2.5 Flash/Pro, multimodal inputs, thinking models. |
| `google-vertex` | Cloud ADC / API Key | `GOOGLE_CLOUD_API_KEY`, ADC | Vertex AI Claude & Gemini models via Google Cloud infrastructure. |
| `amazon-bedrock` | AWS Ambient / Bearer | `AWS_ACCESS_KEY_ID`, `AWS_BEARER_TOKEN_BEDROCK` | Anthropic Claude & Llama on Bedrock, cross-region inference profiles. |
| `azure-openai-responses` | API Key + Resource | `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_BASE_URL` | Azure-hosted OpenAI endpoints with private networking. |
| `github-copilot` | OAuth (Device Code) | `COPILOT_GITHUB_TOKEN` | Claude & GPT models routed via GitHub Copilot subscription. |
| `openrouter` | OAuth / API Key | `OPENROUTER_API_KEY` | Aggregator gateway across all open and closed models. |
| `meta` | OAuth / API Key | `META_API_KEY` | Llama and Muse Spark models via Meta Muse subscription. |
| `xai` | OAuth / API Key | `XAI_API_KEY` | Grok 2, Grok 3, Grok 4.5/4.7, native thinking traces. |
| `deepseek` | API Key | `DEEPSEEK_API_KEY` | DeepSeek-V3, DeepSeek-R1 reasoning models. |
| `groq` | API Key | `GROQ_API_KEY` | Ultra-fast Llama & Mixtral inference via LPU hardware. |
| `cerebras` | API Key | `CEREBRAS_API_KEY` | High-speed wafer-scale Llama 3 models. |
| `mistral` | API Key | `MISTRAL_API_KEY` | Mistral Large, Codestral, Pixtral models. |
| `cloudflare-workers-ai` | Cloudflare Token | `CLOUDFLARE_API_KEY`, `CLOUDFLARE_ACCOUNT_ID` | Serverless AI models on Cloudflare edge. |
| `cloudflare-ai-gateway` | Gateway Token | `CLOUDFLARE_GATEWAY_ID` | Unified proxy gateway for observability and caching. |
| `fireworks` | API Key | `FIREWORKS_API_KEY` | Fast open-weights model inference. |
| `together` | API Key | `TOGETHER_API_KEY` | Open-source model cloud. |
| `baseten` | API Key | `BASETEN_API_KEY` | Dedicated model deployment platform with session routing. |
| `nvidia` | API Key | `NVIDIA_API_KEY` | NVIDIA NIM microservices. |
| `kimi-coding` | OAuth / API Key | `KIMI_API_KEY` | Moonshot Kimi K3 coding models with native thinking. |
| `moonshotai` / `-cn` | API Key | `MOONSHOT_API_KEY` | Moonshot platform endpoints (Global & China). |
| `minimax` / `-cn` | API Key | `MINIMAX_API_KEY`, `MINIMAX_CN_API_KEY` | MiniMax Hailuo models (Global & China). |
| `qwen-token-plan` / `-cn` | Token Plan Key | `QWEN_TOKEN_PLAN_API_KEY` | Alibaba Qwen subscription plan endpoints. |
| `zai` / `zai-coding-cn` | API Key | `ZAI_API_KEY`, `ZAI_CODING_CN_API_KEY` | ZAI Coding Plan models. |
| `xiaomi` / `xiaomi-token-plan` | API Key | `XIAOMI_API_KEY`, regional keys | Xiaomi MiMo models across Amsterdam/Singapore/China. |
| `radius` | OAuth / API Key | `RADIUS_API_KEY` | Official Pi hosted gateway with automatic model discovery. |
| `local / ollama / vllm` | Custom Endpoint | Configured in `models.json` | Compatible with any OpenAI-compatible server. |
| `llama.cpp` | Native Router | Managed via `/llama` | Direct GGUF loading and execution with live progress. |

### 5.2 OAuth and Subscription Authentication Architecture
Pi's `packages/ai/src/auth/oauth` provides first-class subscription sign-in via `/login`:
1. **Anthropic Claude Subscription:** Uses browser PKCE authorization with a local loopback server (`http://localhost:53692/callback`) targeting `https://claude.ai/oauth/authorize`. Acquires credentials enabling Claude Pro/Max subscription usage with `org:create_api_key` and inference scopes.
2. **OpenAI Codex Subscription:** Supports dual login flows: local browser callback (`http://localhost:1455/auth/callback`) or headless OAuth Device Code flow (`https://auth.openai.com/codex/device`) targeting `auth.openai.com` with `openid profile email offline_access` scopes. Allows using ChatGPT Plus/Pro subscriptions.
3. **GitHub Copilot Device Flow:** Initiates GitHub Copilot's OAuth device flow, polling GitHub's device token endpoint and impersonating VS Code Copilot Chat client headers (`Editor-Version: vscode/1.107.0`, `Copilot-Integration-Id: vscode-chat`).
4. **Meta Muse Subscription:** Implements `/login meta` with automatic OAuth credential exchange and automated token refresh.
5. **Headless & Remote Fallbacks:** For remote SSH sessions where local loopback callback servers cannot be reached, Pi detects the timeout and prompts the user to paste the redirect URL or authorization code directly into the terminal.

---

## 6. 2026 Core Additions and Advancements

Between mid-2025 and late 2026 (culminating in releases 0.80.0 through 0.87.1 in September 2026), Pi received major architectural enhancements documented in [`packages/coding-agent/CHANGELOG.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md):

### 6.1 Canonical Session Context & `ContextEditEntry` (v0.87.0)
* **What it is:** A non-destructive way to edit future model context without altering historical JSONL entries, transcript UI, or cost accounting.
* **Mechanism:** Appending a `ContextEditEntry` with `targetId` and `replacement: null` omits an earlier turn from the LLM prompt, while `replacement: "..."` replaces its text. `SessionManager` is now canonical for context generation.
* **Cite:** [docs/session-format.md#contexteditentry](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md#contexteditentry).

### 6.2 Actionable Extension Boundaries (`agent_before_settle`, `turn_end`) (v0.87.0)
* **What it is:** Transformative lifecycle hooks that allow extensions to intercept turn completion, persist structural entries, and request execution continuation.
* **Mechanism:** Handlers receive `BoundaryState` and can return `{ entries: [...event.entries, draft], continue: true }` to guarantee an immediate subsequent provider request.
* **Cite:** [docs/extensions.md#agent_before_settle](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md).

### 6.3 Full-Transcript System Extensions (`context_with_system`) (v0.87.0)
* **What it is:** An extension event providing access to the entire prompt transcript including the system message at index 0.
* **Mechanism:** Unlike standard `context` handlers which only see conversation turns, `context_with_system` allows request-local modifications to the system prompt and tool definitions.
* **Cite:** [docs/extensions.md#context_with_system](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md#context_with_system).

### 6.4 Per-Model Image Input Limits & Cache-Safe Resizing (v0.87.0)
* **What it is:** Granular image encoding controls configured per model under `inputLimits.images.resize` in `models.json`.
* **Mechanism:** Specifies `maxWidth`, `maxHeight`, `maxBytes`, and `jpegQuality` to enforce image dimensions before saving to history, protecting prompt-cache prefixes.
* **Cite:** [docs/models.md#describe-model-input-and-caching](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md#describe-model-input-and-caching).

### 6.5 Dynamic Per-Model Compaction Overrides (v0.84.0–0.87.0)
* **What it is:** Per-model configuration of compaction thresholds keyed by exact `provider/modelId` under `compaction.modelOverrides` in `settings.json`.
* **Mechanism:** Allows configuring distinct `reserveTokens` and `keepRecentTokens` for models with 1M context windows (e.g. Claude Opus 5) vs 128k models (e.g. Llama 3).
* **Cite:** [docs/settings.md#per-model-compaction-overrides](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md#per-model-compaction-overrides).

### 6.6 Fullscreen TUI Mode with Transcript Search (v0.84.0)
* **What it is:** An alternative terminal UI mode (`tuiMode: "fullscreen"`) featuring a sticky input editor/footer, draggable scrollbars, 5x mouse wheel acceleration (Alt+scroll), and built-in transcript search (`Ctrl+Shift+F`).
* **Mechanism:** Implemented in `pi-tui` using altScreen buffers while preserving regular streaming differential rendering.
* **Cite:** [docs/settings.md#terminal-and-display](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md#terminal-and-display).

### 6.7 Local `llama.cpp` Model Router Integration (v0.81.0)
* **What it is:** Direct in-terminal management of local llama.cpp GGUF models.
* **Mechanism:** The `/llama` slash command manages the router, searches/downloads models from Hugging Face, and monitors live load/unload memory progress.
* **Cite:** [docs/llama-cpp.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/llama-cpp.md).

### 6.8 Constrained Sampling for Tools (v0.82.0)
* **What it is:** Forces strict JSON Schema validation or Lark/regex grammars during tool generation for supported models.
* **Mechanism:** Added to `pi-ai` to eliminate tool call syntax hallucination on frontier models.
* **Cite:** [`packages/ai/README.md#constrained-sampling-for-tools`](https://github.com/earendil-works/pi/blob/main/packages/ai/README.md).

### 6.9 Restorable In-Memory Sessions (v0.85.0)
* **What it is:** Ability to run full `AgentSession` instances backed entirely by memory without writing session JSONL files to disk.
* **Mechanism:** `SessionManager.inMemory(cwd, { id }, entries)` restores pre-existing entries from memory, ideal for ephemeral serverless invocations.
* **Cite:** [docs/sdk.md#sessionmanager-api](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md#sessionmanager-api).

---

## 7. Blueprint & Recommendations for Personal Forks

For a developer building a personal harness or custom fork on top of Pi:

1. **Do Not Touch Core Agent Loop:** Consume `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai` as upstream packages. All custom behavior (safety checks, git auto-commit, custom tools, specialized prompts) can be cleanly implemented via the TypeScript Extension API (`ExtensionAPI`).
2. **Embrace Progressive Disclosure over MCP:** Follow Mario Zechner's proven approach: build standalone CLI utilities with readable markdown documentation or Agent Skills (`SKILL.md`) instead of loading giant MCP schemas that consume 10–20% of your context window on startup.
3. **Use `ContextEditEntry` for Token Pruning:** Take advantage of the 2026 `ContextEditEntry` API to dynamically purge massive tool outputs (such as huge build logs or compiler traces) from model context once the model has acted on them, keeping the session lean and fast.
4. **Leverage RPC or SDK for GUI Wrappers:** If building an electron, web, or native macOS frontend, use `pi --mode rpc` over stdio or embed `createAgentSession()` directly in Node.js/Bun.
5. **Enforce `peerDependencies`:** When creating personal Pi packages, always specify `@earendil-works/*` packages as `peerDependencies` to ensure seamless compatibility with upstream updates.
