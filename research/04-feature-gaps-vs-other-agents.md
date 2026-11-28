# Feature gaps: Pi vs Claude Code, Codex CLI, OpenCode, Antigravity

Date: 2026-09-23. Scope: what is worth porting into a personal Pi-based harness ("harness" = a fork built on Pi).
Pi = the minimal terminal coding agent by Mario Zechner — repo at https://github.com/badlogic/pi-mono
(`packages/coding-agent`; also served under `earendil-works/pi`), homepage https://pi.dev, docs
https://pi.dev/docs/latest (extension API: https://pi.dev/docs/latest/extensions).
Pi core ships four tools (`read`, `write`, `edit`, `bash`; newer builds also expose read-only `grep`/`find`/`ls`
helpers) and a sub-1,000-token system prompt; everything else is an extension/skill/prompt-template/theme/package.

Conventions used below:
- Matrix cells: `yes` / `no` / `partial` / `(unverified)` (= could not confirm from a primary source during this pass).
- Effort: `easy` (one small extension file, 1–2 hooks), `medium` (stateful multi-hook extension and/or custom UI),
  `hard` (external system integration: OS sandboxing, browser CDP, LSP servers).
- Value: 1–5 usefulness score for a solo developer building a personal fork of Pi (5 = highest).
- Every feature entry gives (a) name, (b) one-sentence function, (c) origin URL, (d) Pi implementation route,
  (e) value score. Section 2 adds effort + community package for everything Pi lacks in core.

---

## 1. Feature-gap matrix

| # | Feature | Pi core | Pi via known extension/package | Claude Code | Codex CLI | OpenCode | Antigravity (agy CLI / editor) |
|---|---------|---------|-------------------------------|-------------|-----------|----------|-------------------------------|
| F1 | File read tool | yes | — | yes | yes | yes | yes |
| F2 | File write/edit tools | yes | — | yes | yes | yes | yes |
| F3 | Shell execution tool | yes | — | yes | yes | yes | yes |
| F4 | Read-only search helpers (grep/find/ls) | yes | — | yes | yes | yes | yes |
| F5 | Web fetch (fetch URL content) | no | partial | yes | partial ([browser](https://developers.openai.com/codex/concepts/sandboxing/auto-review)) | yes | yes |
| F6 | Web search | no | partial | yes | yes | yes | yes |
| F7 | Todo / task-list tracking | no | yes | yes | (unverified) | yes | yes |
| F8 | Subagents (isolated-context delegation) | no | yes | yes | yes | yes | yes |
| F9 | Plan mode (read-only planning) | no | yes | yes | no (unverified) | yes | yes |
| F10 | Permission gates / approval policies | no | yes | yes | yes | yes | yes |
| F11 | OS-level sandboxing | no | yes | yes | yes | no (unverified) | partial |
| F12 | MCP integration | no | partial | yes | yes | yes | yes |
| F13 | Skills (Agent Skills standard) | yes | — | yes | yes | yes | yes |
| F14 | Custom slash commands / prompt templates | yes | — | yes | (unverified) | yes | yes |
| F15 | Lifecycle hooks (event → script/tool) | yes (in-process TS events) | — | yes | yes | yes | yes |
| F16 | Project memory files (AGENTS.md/CLAUDE.md) | yes | — | yes | yes | yes | yes |
| F17 | Auto-memory / session-to-rules distillation | no | no | yes | (unverified) | (unverified) | yes |
| F18 | Headless / print / JSON non-interactive mode | yes | — | yes | yes | yes | (unverified) |
| F19 | SDK / programmatic embedding + RPC/server | yes | — | yes | yes | yes | (unverified) |
| F20 | Session resume | yes | — | yes | yes | yes | yes |
| F21 | Session branching / tree navigation | yes | — | partial | (unverified) | partial | partial |
| F22 | Checkpoints / rewind / undo-redo | partial | yes | yes | (unverified) | yes | yes |
| F23 | Context compaction (auto + manual) | yes | — | yes | (unverified) | partial | (unverified) |
| F24 | Background tasks / background agents | no | yes | yes | (unverified) | partial | yes |
| F25 | Scheduled / cron tasks | no | yes | yes | (unverified) | (unverified) | yes |
| F26 | Git-worktree isolation for parallel agents | no | yes | yes | (unverified) | (unverified) | yes |
| F27 | Statusline / footer status | yes | — | yes | partial | (unverified) | yes |
| F28 | Themes | yes | — | yes | (unverified) | yes | (unverified) |
| F29 | Custom keybinds / shortcuts | partial | yes | (unverified) | (unverified) | yes | yes |
| F30 | Output styles / personas | no | partial | yes | (unverified) | partial | (unverified) |
| F31 | Multi-provider models + mid-session switch | yes | — | partial | partial | yes | partial |
| F32 | Named custom agents / presets | no | yes | yes | (unverified) | yes | yes |
| F33 | Browser subagent (real browser control) | no | no | partial | partial | (unverified) | yes |
| F34 | Artifact review UI (approve/comment on diffs) | partial | partial | partial | (unverified) | partial | yes |
| F35 | Structured plan artifacts (plan file + walkthrough) | no | yes | partial | (unverified) | (unverified) | yes |
| F36 | Session share URL | yes | — | (unverified) | (unverified) | yes | partial |
| F37 | LSP / diagnostics integration | no | partial | (unverified) | (unverified) | yes | (unverified) |
| F38 | IDE / editor integration | partial | partial | yes | yes | yes | yes |
| F39 | Steer-while-running / follow-up queue | yes | — | partial | (unverified) | (unverified) | partial |
| F40 | Multi-agent orchestration (teams/council/batch) | no | yes | yes | yes | partial | yes |
| F41 | Verification loops / adversarial review | no | yes | yes | yes | (unverified) | partial |
| F42 | Declarative custom tools (no TypeScript) | no | no | partial | (unverified) | yes | partial |
| F43 | Glob-scoped rules / policy files | partial | yes | yes | yes | yes | yes |
| F44 | Reasoning-effort / model-tier control | partial | yes | yes | (unverified) | yes | yes |
| F45 | Package/marketplace distribution | yes | — | yes | (unverified) | yes | yes |
| F46 | Stuck-loop detection (doom-loop guard) | no | no | (unverified) | (unverified) | yes | (unverified) |

Non-obvious cell notes: Codex F5/F33 "partial" because Codex has gated Browser/Computer Use surfaces
(per https://developers.openai.com/codex/concepts/sandboxing/auto-review and
https://developers.openai.com/codex/permissions), not a general webfetch tool. Claude F21 "partial": `/fork`,
`/branch`, `/rewind` exist (https://code.claude.com/docs/en/commands) but there is no persistent navigable
session tree. OpenCode F21 "partial": fork exists as `POST /session/:id/fork` and `--fork`
(https://opencode.ai/docs/server/, https://opencode.ai/docs/cli/) but no tree UI. Claude F39 "partial": commands
sent mid-response queue until the turn finishes (https://code.claude.com/docs/en/commands), unlike Pi's
interrupt/follow-up semantics. Pi F22 "partial": `/tree` navigation + `/new` covers conversation restore; code
restore needs an extension. Pi F34 "partial": streamed diffs render inline and `/export` emits HTML
(per https://www.xda-developers.com/replaced-claude-code-and-opencode-with-pi/ and https://pi.dev), but there is
no approve/reject-per-file gate in core.

---

## 2. Feature catalog (with Pi porting notes)

For Pi-core `yes` rows, only (a)–(e) are given. For everything else: effort + the Pi hook + community package
(or "none found").

### F1. File read tool
- (b) Reads file ranges into context. (c) Pi core, https://pi.dev. (d) Core — nothing to port.
  (e) Value 5 (already have it).

### F2. File write/edit tools
- (b) Creates and patches files. (c) Pi core, https://pi.dev. (d) Core. (e) Value 5.

### F3. Shell execution tool
- (b) Runs commands, returns output. (c) Pi core, https://pi.dev. (d) Core. (e) Value 5.

### F4. Read-only search helpers (grep/find/ls)
- (b) Cheap codebase search without burning bash calls. (c) Pi core bundle (listed as built-ins at
  https://badlogic-pi-mono.mintlify.app/concepts/packages; canonical four tools at https://pi.dev).
  (d) Core. (e) Value 4.

### F5. Web fetch
- (b) Fetches a URL's content into context. (c) Claude Code `WebFetch`, OpenCode `webfetch` permission
  (https://opencode.ai/docs/permissions/), Antigravity `read_url_content`
  (https://github.com/iamrknain/reverse-engineering-antigravity). (d) Pi route: `pi.registerTool()` extension
  (~30 lines, wrapping curl + readability). (e) Value 4.
- Effort: **easy**. Hook: `pi.registerTool()`. Package: `pi-web-access` is referenced as a dependency by
  `pi-subagents` researcher/evidence-auditor agents (https://pi.dev/packages/pi-subagents) — install that; standalone
  fetch extensions also appear on https://pi.dev/packages (search "web"/"fetch").

### F6. Web search
- (b) Search-engine results into context. (c) Claude Code `WebSearch`, OpenCode `websearch`/`EXA`
  (https://opencode.ai/docs/cli/), Antigravity browser/web research
  (https://antigravity.google/docs/slash-commands/). (d) Pi route: `registerTool` extension calling Brave/Tavily/Exa
  API, or a Skill wrapping their CLIs. (e) Value 4.
- Effort: **easy** (skill) / **easy-medium** (tool with key handling). Package: none canonical found on
  https://pi.dev/packages at review time — write a Skill first (cheapest), promote to tool later.

### F7. Todo / task-list tracking
- (b) Persistent plan checklist shared by user and agent. (c) Claude Code `TodoWrite`
  (https://code.claude.com/docs/en/sub-agents), OpenCode `todowrite`/`todoread`
  (https://opencode.ai/docs/agents/), Antigravity `task.md` brain + task-boundary UI
  (https://github.com/iamrknain/reverse-engineering-antigravity). (d) Pi route: `registerTool` + command +
  session-persisted state. (e) Value 5.
- Effort: **easy-medium**. Hooks: `pi.registerTool()`, `pi.registerCommand()`, `session_start` (restore).
  Packages: official example `todo.ts`
  (https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/README.md),
  `pi-todo-rail` — "persistent, branch-aware Todo list… pinned above the editor" (`pi install npm:pi-todo-rail`,
  https://pi.dev/packages/pi-todo-rail), `@juicesharp/rpiv-todo` (https://pi.dev/packages).

### F8. Subagents (isolated-context delegation)
- (b) Spawns a child agent with its own context; parent gets a summary. (c) Claude Code `Agent` tool + subagent
  frontmatter (https://code.claude.com/docs/en/sub-agents), Codex `spawn_agent`/`send_input`/`wait_agent`
  (`features.multi_agent`, https://developers.openai.com/codex/config-reference), OpenCode `task` tool
  (https://opencode.ai/docs/agents/), Antigravity `invoke_subagent`
  (https://antigravity.google/docs/subagents/). (d) Pi route: extension spawning child Pi sessions via SDK
  (`createAgentSession`) — official `subagent/` example exists. (e) Value 5.
- Effort: **medium** (foreground) / **medium-hard** (background runner + fleet UI). Hooks: `registerTool`,
  `registerCommand`, `before_agent_start` (role prompts).
  Packages: `pi-subagents` — scout/researcher/worker/reviewer/oracle/delegate agents, background children,
  workflows, watchdog (`pi install npm:pi-subagents`, https://pi.dev/packages/pi-subagents);
  `@tintinweb/pi-subagents` — "sub-agents, mid-run steering, dynamic workflows" (https://pi.dev/packages);
  official `subagent/` example
  (https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/README.md).

### F9. Plan mode (read-only planning)
- (b) Locks the agent to research + written plan, no edits, explicit approval to build. (c) Claude Code `/plan` +
  `plan` permission mode (https://code.claude.com/docs/en/commands), OpenCode `plan` primary agent
  (https://opencode.ai/docs/agents/), Antigravity `/plan` → implementation-plan artifact
  (https://antigravity.google/docs/slash-commands/). (d) Pi route: extension hiding/disabling write tools +
  system-prompt addition + approval command. (e) Value 5.
- Effort: **easy-medium**. Hooks: `before_agent_start` (inject planning instructions), `tool_call` (block
  write/edit), `registerCommand` (`/plan`), active-tools allowlist ("hideTools" pattern per
  https://pi.dev/packages/pi-permission-modes).
  Packages: official `plan-mode/` example (Claude-Code-style plan mode,
  https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/README.md);
  `pi-permission-modes` (Default → Plan → Build → YOLO modes, https://pi.dev/packages/pi-permission-modes);
  `pi-permission-suite` (Act/Auto/Ask/Plan, https://pi.dev/packages/pi-permission-suite);
  `@narumitw/pi-plan-mode` ("Codex-like read-only /plan", https://pi.dev/packages).

### F10. Permission gates / approval policies
- (b) allow/ask/deny rules per tool, path, or command pattern. (c) Claude Code `/permissions` + allowlists + auto
  mode (https://code.claude.com/docs/en/best-practices), Codex `approval_policy` + named permission profiles
  (https://developers.openai.com/codex/permissions, https://developers.openai.com/codex/config-advanced),
  OpenCode `permission` config with glob patterns (https://opencode.ai/docs/permissions/),
  Antigravity `/permissions` autonomy levels (https://antigravity.google/docs/cli/features/). (d) Pi route:
  `tool_call` interceptor + `ctx.ui.confirm/select`. (e) Value 5.
- Effort: **easy** (static gate) / **medium** (pattern engine + modes). Hook: `pi.on("tool_call")` (block/mutate).
  Packages: official `permission-gate.ts`, `protected-paths.ts`, `confirm-destructive.ts`, `dirty-repo-guard.ts`
  examples (https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/README.md);
  `pi-permission-modes` (tree-sitter bash-AST gating, https://pi.dev/packages/pi-permission-modes);
  `pi-permission-suite` (rule engine + subagent auto-approver, https://pi.dev/packages/pi-permission-suite);
  `@gotgenes/pi-permission-system` (https://pi.dev/packages).

### F11. OS-level sandboxing
- (b) Kernel-enforced filesystem/network confinement of shell commands. (c) Claude Code `/sandbox`
  (https://code.claude.com/docs/en/best-practices), Codex Seatbelt/bubblewrap/seccomp
  (https://github.com/openai/codex/blob/main/docs/sandbox.md), Antigravity `sandbox` commandExecutionPolicy +
  sandbox containment (https://antigravity.google/docs/subagents/,
  https://antigravity.google/blog/google-io-2026-feature-deep-dive). (d) Pi route: wrap bash execution via
  `tool_call` mutation (prefix sandbox-exec/bwrap) or route tools into a micro-VM. (e) Value 4 (solo dev on one
  machine; containers/VM also acceptable per https://pi.dev).
- Effort: **medium-hard** (platform matrix macOS/Linux, network filtering). Hooks: `tool_call` (rewrite bash
  input), `before_provider_request` (advertise boundaries in prompt).
  Packages: official `sandbox/` example (uses `@anthropic-ai/sandbox-runtime`) and `gondolin/` micro-VM example
  (https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/README.md);
  `pi-permission-modes` bundles sandbox-exec/bwrap profiles (https://pi.dev/packages/pi-permission-modes);
  `@trim21/personal-pi-extensions` — "bwrap sandbox, workspace guard" (https://pi.dev/packages).

### F12. MCP integration
- (b) Plug external tools/data sources via Model Context Protocol. (c) Claude Code MCP
  (https://docs.anthropic.com/en/docs/claude-code), Codex `mcp_servers` + `/mcp`
  (https://developers.openai.com/codex/config-reference, https://developers.openai.com/codex/cli/reference.md),
  OpenCode MCP servers + custom tools (https://opencode.ai/docs/config/ implied via docs nav "MCP servers"),
  Antigravity `mcp_config.json` per plugin + Chrome DevTools MCP
  (https://antigravity.google/docs/cli/features/, https://antigravity.google/docs/features/). (d) Pi route: Pi
  core deliberately has "No MCP" (https://pi.dev) — Zechner argues CLI-tools-with-READMEs beat MCP
  (https://mariozechner.at/posts/2025-11-02-what-if-you-dont-need-mcp/); bridge via extension registering one Pi
  tool per MCP tool. (e) Value 2 (solo harness; prefer Skills + CLIs — see §4).
- Effort: **medium** (MCP client + tool registration + elicitation mapping). Hooks: `registerTool` (dynamic),
  `session_start` (connect servers). Package: none canonical found — listed as "build it yourself" on
  https://pi.dev ("MCP integration" under "Primitives, not features").

### F13. Skills (Agent Skills standard)
- (b) On-demand markdown capability packages (SKILL.md + scripts). (c) Pi core implements the standard
  (https://badlogic-pi-mono.mintlify.app/coding-agent/skills); also Claude Code skills, Codex skills dirs
  (`skills` config + `skill_approval`, https://developers.openai.com/codex/config-reference), OpenCode skills
  (https://opencode.ai/docs/skills/), Antigravity skills in plugins
  (https://antigravity.google/docs/cli/features/). (d) Core — plus Pi can consume `~/.claude/skills` and
  `~/.codex/skills` via settings paths. (e) Value 5.

### F14. Custom slash commands / prompt templates
- (b) Reusable parameterized prompts (`/name args`). (c) Pi prompt templates core
  (https://badlogic-pi-mono.mintlify.app/coding-agent/skills …/prompt-templates), Claude Code custom slash
  commands, OpenCode `command` config + `commands/` markdown (https://opencode.ai/docs/commands/),
  Antigravity slash-command workflows (https://antigravity.google/docs/slash-commands/). (d) Core
  (`~/.pi/agent/prompts/`, `$1/$@/${N:-default}` substitution). (e) Value 5.

### F15. Lifecycle hooks
- (b) Deterministic scripts/tools fired at agent lifecycle points. (c) Pi `pi.on(...)` in-process events
  (session/agent/turn/message/tool/context/input/model/resource — https://pi.dev/docs/latest/extensions);
  Claude Code ~30 shell-hook events (https://code.claude.com/docs/en/hooks,
  https://code.claude.com/docs/en/hooks-guide.md); Codex managed hooks
  (https://developers.openai.com/codex/enterprise/managed-configuration); OpenCode plugin hooks/transforms;
  Antigravity global + workspace `hooks.json` (https://antigravity.google/docs/features/,
  https://antigravity.google/blog/google-io-2026-feature-deep-dive). (d) Core — Pi's version is strictly more
  powerful (typed, in-process, can block/mutate). (e) Value 5.

### F16. Project memory files
- (b) Convention-based project instructions auto-loaded into context. (c) Pi `AGENTS.md` (+ `CLAUDE.md`
  compat, `SYSTEM.md`) (https://pi.dev); Claude Code `CLAUDE.md` + auto memory
  (https://docs.anthropic.com/en/docs/claude-code); Codex `AGENTS.md`
  (https://developers.openai.com/codex); OpenCode `AGENTS.md` via `/init`; Antigravity `GEMINI.md` + rules.
  (d) Core. (e) Value 5.

### F17. Auto-memory / session-to-rules distillation
- (b) Distills corrections/feedback into persistent rules without manual editing. (c) Claude Code auto memory
  (https://docs.anthropic.com/en/docs/claude-code), Antigravity `/learn` → Rules/Skills
  (https://antigravity.google/docs/slash-commands/). (d) Pi route: `agent_end`/`tool_result` observer extension
  that appends learnings to a MEMORY.md, injected via `before_agent_start`. (e) Value 3.
- Effort: **medium** (judgment call on what to persist is the hard part, not the hook). Hooks: `agent_end`,
  `before_agent_start`, `context`. Package: none found.

### F18. Headless / print / JSON mode
- (b) Non-interactive runs for scripts/CI with machine-readable output. (c) Pi `-p`/`--mode json`/RPC
  (https://pi.dev); Claude Code `-p` + `--output-format json|stream-json` + `--json-schema`
  (https://code.claude.com/docs/en/headless); Codex `exec` + `--json` + `resume`
  (https://developers.openai.com/codex/cli/reference.md); OpenCode `run` + `--format json`, `serve`
  (https://opencode.ai/docs/cli/). (d) Core. (e) Value 4.

### F19. SDK / programmatic embedding + server
- (b) Embed the agent loop in your own apps/services. (c) Pi TS SDK (`createAgentSession`, `steer`, `abort`,
  `subscribe`) + RPC (https://pi.dev; https://www.reinforcementcoding.com/blog/from-claude-code-to-pi-building-ai-agent-harness);
  Claude Code Agent SDK; Codex `sdk/`; OpenCode server + OpenAPI + generated SDK
  (https://opencode.ai/docs/server/). (d) Core. (e) Value 4.

### F20. Session resume
- (b) Continue a previous session by ID/picker. (c) Pi session files + switch/resume
  (https://pi.dev/docs/latest/extensions lifecycle); Claude Code `--continue/--resume`; Codex `resume`
  (https://developers.openai.com/codex/cli/reference.md); OpenCode `--continue/--session`
  (https://opencode.ai/docs/cli/); Antigravity `/resume` (https://antigravity.google/docs/cli/features/).
  (d) Core. (e) Value 4.

### F21. Session branching / tree navigation
- (b) Fork conversation at any point; navigate branches. (c) Pi `/tree` over JSONL tree store (https://pi.dev);
  Claude Code `/fork`/`/branch` (https://code.claude.com/docs/en/commands); OpenCode fork API
  (https://opencode.ai/docs/server/); Antigravity agent-switch forks
  (https://www.antigravity.google/docs/cli/commands/agents/). (d) Core. (e) Value 4.

### F22. Checkpoints / rewind / undo-redo
- (b) Restore code and/or conversation to a pre-change snapshot. (c) Claude Code checkpoints + `/rewind`
  (https://code.claude.com/docs/en/best-practices, https://code.claude.com/docs/en/commands); OpenCode
  `/undo`/`/redo` (https://opencode.ai/docs/); Antigravity `/rewind`/`/undo`
  (https://antigravity.google/docs/cli/features/). (d) Pi route: conversation side is core (`/tree`); code side
  via `turn_end` extension snapshotting `git stash`/diff + restore command. (e) Value 4.
- Effort: **easy-medium**. Hooks: `turn_end`/`tool_result` (snapshot), `registerCommand` (`/rewind`).
  Package: official `git-checkpoint.ts` + `auto-commit-on-exit.ts` examples
  (https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/README.md —
  listed via the extensions-mirror index at https://hochej.github.io/pi-mono/coding-agent/extensions/).

### F23. Context compaction
- (b) Summarize history to reclaim context (auto + manual). (c) Pi auto-compaction + fully custom compaction
  extensions (https://pi.dev); Claude Code `/compact` + auto + Pre/PostCompact hooks
  (https://code.claude.com/docs/en/commands, https://code.claude.com/docs/en/hooks); OpenCode session summarize
  API (https://opencode.ai/docs/server/). (d) Core + `session_before_compact` customization. (e) Value 4.

### F24. Background tasks / background agents
- (b) Run work while the user keeps chatting; get notified on completion. (c) Claude Code `/background`,
  `claude agents` view, background subagents by default (https://code.claude.com/docs/en/commands,
  https://code.claude.com/docs/en/sub-agents); OpenCode experimental background subagents
  (https://opencode.ai/docs/cli/ env flags); Antigravity `/tasks` + async subagents
  (https://antigravity.google/docs/cli/subagents/). (d) Pi route: extension with detached runner, or tmux
  convention (https://pi.dev: "Use tmux. Full observability, direct interaction."). (e) Value 4.
- Effort: **medium-hard** (process supervision + result re-injection). Hooks: `registerTool`/`registerCommand`,
  `message_update` (progress), `before_agent_start` (result injection).
  Package: `pi-subagents` background children + fleet view + missions/schedules
  (https://pi.dev/packages/pi-subagents).

### F25. Scheduled / cron tasks
- (b) Run prompts on a timer without manual invocation. (c) Claude Code Routines + `/schedule` + `/loop`
  (https://docs.anthropic.com/en/docs/claude-code); Antigravity `/schedule`
  (https://antigravity.google/docs/slash-commands/,
  https://antigravity.google/blog/google-io-2026-feature-deep-dive). (d) Pi route: `pi-subagents` missions and
  schedules, or OS cron + `pi -p`. (e) Value 3.
- Effort: **easy** (cron + print mode) / **medium** (in-harness scheduler with approvals). Hooks: none core-side
  needed; print/JSON mode suffices. Package: `pi-subagents` "Missions and schedules"
  (https://pi.dev/packages/pi-subagents).

### F26. Git-worktree isolation for parallel agents
- (b) Each parallel agent gets its own checkout; no file collisions. (c) Claude Code worktrees + `/batch`
  (https://code.claude.com/docs/en/agents, https://code.claude.com/docs/en/commands); Antigravity native worktree
  support incl. auto worktrees for subagents
  (https://antigravity.google/blog/google-io-2026-feature-deep-dive). (d) Pi route: subagent extension creating
  `git worktree` per child. (e) Value 4.
- Effort: **medium**. Hooks: `tool_call`/`registerTool` (wrap child spawn with worktree setup/teardown).
  Package: `pi-subagents` documents "worktree isolation" in Workflows (https://pi.dev/packages/pi-subagents).

### F27. Statusline / footer status
- (b) Live model/cost/context indicators. (c) Pi footer with tokens/cost/context + `setStatus`
  (https://www.adamrobinson.tech/blog/why-i-switched-to-pi, https://pi.dev/docs/latest/extensions); Claude Code
  `/statusline` (https://code.claude.com/docs/en/commands); Codex `/status`
  (https://developers.openai.com/codex/cli/reference.md); Antigravity `/statusline`
  (https://antigravity.google/docs/cli/features/). (d) Core (`ctx.ui.setStatus`, `model-status.ts` example).
  (e) Value 3.

### F28. Themes
- (b) Restyle the TUI. (c) Pi JSON themes with hot-reload (https://pi.dev); OpenCode themes
  (https://opencode.ai/docs/); Claude Code theme via `/config`. (d) Core. (e) Value 2.

### F29. Custom keybinds / shortcuts
- (b) Remap keys, add leader-key chords. (c) OpenCode `keybinds` in `tui.json` (https://opencode.ai/docs/config/,
  https://opencode.ai/docs/tui/); Antigravity `/keybindings`
  (https://antigravity.google/docs/cli/features/); Pi `pi.registerShortcut()` (extension-side;
  e.g. Ctrl+Q mode-cycle in https://pi.dev/packages/pi-permission-suite). (d) Pi route: extension
  `registerShortcut` — core reserves only app keys. (e) Value 3.
- Effort: **easy**. Hook: `pi.registerShortcut()`. Package: whichever package you install brings its own
  (e.g. `pi-permission-suite` Ctrl+Q, `pi-todo-rail` Ctrl+N/R).

### F30. Output styles / personas
- (b) Named response-style presets (terse, explanatory, …). (c) Claude Code output styles (task brief +
  `/config` "output style", https://code.claude.com/docs/en/commands). (d) Pi route: `SYSTEM.md` variants +
  `--system-prompt` flag or `preset.ts`-style switcher. (e) Value 2.
- Effort: **easy**. Hooks: `before_agent_start` (swap system prompt), `registerCommand`. Package: official
  `preset.ts` example ("model, thinking level, tools, instructions via `--preset`",
  https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/README.md).

### F31. Multi-provider models + mid-session switch
- (b) Use any vendor; switch without restarting. (c) Pi 15+ providers, `/model`, Ctrl+L, Ctrl+P favorites
  (https://pi.dev); OpenCode 75+ providers (https://www.xda-developers.com/replaced-claude-code-and-opencode-with-pi/,
  https://opencode.ai/docs/); Claude Code/Codex/Antigravity are each vendor-anchored (Claude mostly-Anthropic,
  Codex OpenAI, Antigravity Google). (d) Core — a Pi advantage, nothing to port. (e) Value 5.

### F32. Named custom agents / presets
- (b) Saved role definitions (model + tools + prompt). (c) Claude Code `.claude/agents/`
  (https://code.claude.com/docs/en/sub-agents); OpenCode agents config + markdown
  (https://opencode.ai/docs/agents/); Antigravity `agent.md` + `/agents` panel
  (https://www.antigravity.google/docs/cli/commands/agents/). (d) Pi route: extension preset/role switcher.
  (e) Value 4.
- Effort: **easy-medium**. Hooks: `registerCommand` (`/preset`, `/agents`-like picker via `ctx.ui.select`),
  `before_agent_start`/`before_provider_request` (apply model + tool allowlist).
  Packages: official `preset.ts` example; `pi-subagents` builtin agents + custom-agent frontmatter reference
  (https://pi.dev/packages/pi-subagents).

### F33. Browser subagent
- (b) Drives a real (sandboxed) browser for research + UI verification. (c) Antigravity `/browser` + video
  recordings (https://antigravity.google/docs/slash-commands/, https://antigravity.google/docs/features/);
  Claude Code Chrome integration (https://docs.anthropic.com/en/docs/claude-code surfaces table); Codex
  Computer/Browser Use (gated surfaces, https://developers.openai.com/codex/permissions). (d) Pi route: CDP-based
  custom tools — genuinely heavy, no shortcut. (e) Value 2 (solo dev; Playwright CLI + screenshots cover 80%).
- Effort: **hard**. Hooks: `registerTool` (goto/click/screenshot), `tool_result` (attach images). Package: none
  found.

### F34. Artifact review UI
- (b) Keyboard-driven approve/reject/comment on each proposed file before it lands. (c) Antigravity artifact
  picker + detail viewer with line comments (https://antigravity.google/docs/cli/artifacts/); OpenCode diff via
  server API + `diff_style` (https://opencode.ai/docs/server/, https://opencode.ai/docs/tui/). (d) Pi route:
  extension rendering proposed diffs with `ctx.ui.select` approve/reject; pair with plan-mode gating. (e) Value 3.
- Effort: **medium-hard** (custom TUI components). Hooks: `tool_call` (intercept write/edit → stage for review),
  `registerCommand`, custom renderers (`renderResult` pattern per extension docs). Package: none full-featured
  found; `show_plan` tool in `pi-permission-modes` covers plan rendering only.

### F35. Structured plan artifacts (plan file + verification walkthrough)
- (b) Written implementation plan + post-work proof-of-testing doc. (c) Antigravity `implementation_plan.md` +
  `walkthrough.md` in brain dir (https://github.com/iamrknain/reverse-engineering-antigravity). (d) Pi route:
  convention (`.scratch/` plans per https://blog.esc.sh/claude-code-to-pi/) + prompt template enforcing
  plan-then-walkthrough. (e) Value 4.
- Effort: **easy** (convention + template; no code). Hooks: none (prompt template + Skill). Package: none needed —
  copy the esc.sh `.scratch` + `n2c` annotation loop as a Skill.

### F36. Session share URL
- (b) Publish a session for others to read. (c) Pi `/share` (gist) + `/export` HTML (https://pi.dev); OpenCode
  `/share` (https://opencode.ai/docs/); Antigravity conversation export to editor
  (https://antigravity.google/docs/cli/overview/). (d) Core. (e) Value 2.

### F37. LSP / diagnostics integration
- (b) Language-server diagnostics fed back into the agent loop. (c) OpenCode LSP servers
  (https://opencode.ai/docs/lsp/) — with the explicit caveat that CLI lint/typecheck often beats LSP. (d) Pi
  route: extension running the project LSP or shelling to `tsc`/lint and injecting output via `tool_result` or
  `context`. Prefer the CLI route (matches OpenCode's own guidance). (e) Value 3.
- Effort: **medium** (LSP client) / **easy** (lint-command hook). Hooks: `tool_result` (append diagnostics),
  `before_agent_start` (project commands). Package: `pi-subagents` watchdog advertises "LSP checks"
  (https://pi.dev/packages/pi-subagents); `@trim21/personal-pi-extensions` mentions "opencode edit"
  (https://pi.dev/packages).

### F38. IDE / editor integration
- (b) Drive the agent from VS Code/JetBrains/desktop. (c) Claude Code IDE extensions, Codex IDE extension
  (https://github.com/openai/codex), OpenCode IDE/ACP + web (https://opencode.ai/docs/), Antigravity editor 2.0
  (https://antigravity.google/docs/cli/overview/). Pi has `pi-web-ui` components + RPC
  (https://badlogic-pi-mono.mintlify.app/concepts/packages) but no IDE plugin. (d) Pi route: RPC client in an
  editor extension — out of scope for a personal harness. (e) Value 1.
- Effort: **hard**. Package: none found (OpenClaw embeds Pi as SDK instead —
  https://github.com/OpenClaw/OpenClaw per https://pi.dev).

### F39. Steer-while-running / follow-up queue
- (b) Interrupt or queue messages mid-turn. (c) Pi Enter-steer / Alt+Enter-follow-up + SDK `steer()`/`abort()`
  (https://pi.dev, https://www.reinforcementcoding.com/blog/from-claude-code-to-pi-building-ai-agent-harness);
  Claude Code queues commands post-turn (https://code.claude.com/docs/en/commands); Antigravity interrupt
  controls (prompting docs per https://www.antigravity.google/docs/cli/tutorial/ context). (d) Core — Pi
  advantage. (e) Value 4.

### F40. Multi-agent orchestration (teams / council / batch)
- (b) Coordinate many agents: teams, debate councils, worktree-sharded batch jobs. (c) Claude Code agent teams +
  dynamic workflows + `/batch` (https://code.claude.com/docs/en/agents, https://code.claude.com/docs/en/commands);
  Codex `spawn_agent`/`send_input`/`resume_agent`/`wait_agent`/`close_agent`
  (https://developers.openai.com/codex/config-reference); Antigravity `/boost` + `/teamwork-preview`
  (https://antigravity.google/docs/slash-commands/); OpenCode parallel `task` subagents
  (https://opencode.ai/docs/agents/). (d) Pi route: scripted workflows atop F8. (e) Value 3 (solo dev rarely
  needs swarms; review-loop + council cover it).
- Effort: **medium** (given F8). Hooks: same as F8 + `agent_end` aggregation. Packages: `pi-subagents`
  workflows + `/council` + review-loop (`clarify → scout → worker → reviewers → worker`,
  https://pi.dev/packages/pi-subagents); `@tintinweb/pi-subagents` dynamic workflows (https://pi.dev/packages).

### F41. Verification loops / adversarial review
- (b) Fresh-context reviewer must refute or approve the diff before done. (c) Claude Code verification subagent
  + `/code-review` skill + Stop-hook gates (https://code.claude.com/docs/en/best-practices); Codex auto-review
  reviewer agent (https://developers.openai.com/codex/concepts/sandboxing/auto-review); Antigravity VERIFICATION
  phase + `walkthrough.md` (https://github.com/iamrknain/reverse-engineering-antigravity). (d) Pi route:
  `agent_end`/Stop-equivalent gate running reviewer subagent + test commands; block turn end until green.
  (e) Value 5.
- Effort: **medium**. Hooks: `agent_end` (+ `tool_call` for test gate), F8 child for the reviewer.
  Packages: `pi-subagents` reviewer + evidence-auditor + watchdog
  (https://pi.dev/packages/pi-subagents); pattern reference:
  https://www.reinforcementcoding.com/blog/from-claude-code-to-pi-building-ai-agent-harness (verify→iterate
  loop, budget/stuck guards).

### F42. Declarative custom tools (no TypeScript)
- (b) Define a tool in config JSON/markdown instead of code. (c) OpenCode custom tools
  (https://opencode.ai/docs/ nav "Custom Tools"); Antigravity MCP-as-tool via JSON config
  (https://antigravity.google/docs/cli/features/). Pi requires TS (`registerTool`). (d) Pi route: not worth
  emulating — a Skill (markdown + scripts) already covers the non-TS path. (e) Value 1.
- Effort: **medium** (config loader generating tools) — not recommended. Package: none; use Skills.

### F43. Glob-scoped rules / policy files
- (b) Rules that activate per file-pattern or are always on. (c) Claude Code `.claude/rules/` +
  `InstructionsLoaded` (https://code.claude.com/docs/en/hooks); Codex execpolicy + `.rules` files
  (https://developers.openai.com/codex/cli/reference.md,
  https://developers.openai.com/codex/enterprise/managed-configuration); OpenCode rules + policies docs;
  Antigravity rules with Always-On/Model-Decision/Glob modes
  (https://github.com/sewox/Antigravity-Workflows,
  https://antigravity.google/blog/google-io-2026-feature-deep-dive). Pi core loads AGENTS.md predictably
  (global → parents → cwd); per-glob activation needs an extension. (d) Pi route: `before_agent_start` selecting
  rule files by glob + `context` injection. (e) Value 3.
- Effort: **easy-medium**. Hooks: `before_agent_start`, `context`. Package: official `claude-rules.ts` example
  (loads rules files); protected-paths pattern for the deny side.

### F44. Reasoning-effort / model-tier control
- (b) Dial thinking depth per task/agent. (c) Claude Code `/effort` + effort levels
  (https://code.claude.com/docs/en/hooks `$CLAUDE_EFFORT`/effort field); OpenCode model variants
  (https://opencode.ai/docs/cli/ `--variant`); Antigravity flash/pro tiers
  (https://antigravity.google/docs/subagents/). Pi: `preset.ts` thinking levels + per-role model overrides in
  `pi-subagents`. (d) Pi route: presets extension + `before_provider_request` model params. (e) Value 4.
- Effort: **easy-medium**. Hooks: `registerCommand` (`/preset`, `/effort`), `before_provider_request`.
  Packages: official `preset.ts` example; `pi-subagents` Models doc (per-role overrides, tiering,
  https://pi.dev/packages/pi-subagents).

### F45. Package / marketplace distribution
- (b) Share extensions/skills/prompts/themes as installable units. (c) Pi packages via npm/git + `pi install`
  + catalog at https://pi.dev/packages; Claude Code plugins; OpenCode plugins
  (https://opencode.ai/v2/docs/build/plugins); Antigravity plugins (namespaced bundles: skills/agents/rules/MCP/hooks,
  https://antigravity.google/docs/cli/features/). (d) Core (`pi` manifest in package.json). (e) Value 3 (publish
  your harness as a package for your other machines).

### F46. Stuck-loop detection (doom-loop guard)
- (b) Detect repeated identical tool calls; force a different strategy. (c) OpenCode `doom_loop` permission —
  fires when the same call repeats 3× (https://opencode.ai/docs/permissions/, https://opencode.ai/docs/agents/).
  (d) Pi route: `tool_call` history extension → steer/block + inject "try a different approach". (e) Value 4.
- Effort: **easy-medium**. Hooks: `tool_call` (track + block), `tool_result` (inject budget/state per the
  reinforcementcoding.org findings). Package: none found — write it (pattern:
  https://www.reinforcementcoding.com/blog/from-claude-code-to-pi-building-ai-agent-harness).

---

## 3. Top 15 recommendations (ranked by value/effort for a solo Pi harness)

1. **Permission gate + protected paths (F10).** Unrestricted bash is Pi's sharpest edge — the author runs it in a
   dedicated VM (https://blog.esc.sh/claude-code-to-pi/). A `tool_call` gate with `confirm` for destructive
   commands plus deny-rules for `.env`/`~/.ssh` is ~50 lines from the official `permission-gate.ts` /
   `protected-paths.ts` examples, or install `pi-permission-modes` for AST-level bash gating plus sandboxing in
   one shot. Highest safety-per-line ratio in the whole list; do this first.

2. **Plan mode (F9).** The single most-missed Claude feature among Pi switchers, and the official `plan-mode/`
   example plus `pi-permission-modes`' Plan mode already implement the read-only + approve-to-build loop. It pairs
   with F35's `.scratch` plan convention (https://blog.esc.sh/claude-code-to-pi/) to replace Claude's
   Explore-then-plan flow at near-zero token overhead. Easy-medium effort, daily payoff.

3. **Todo rail (F7).** Pi core deliberately omits todos ("they confuse models", https://pi.dev), but a session-bound
   shared checklist is what makes long tasks governable. `pi-todo-rail` (`pi install npm:pi-todo-rail`) is
   branch-aware, survives `/reload` and compaction, and needs no code on your part. If you dislike overlays, the
   `todo.ts` example is the 30-minute DIY version.

4. **Verification gate: reviewer subagent + test hook (F41).** The reinforcementcoding.org post demonstrates that
   prompt-only phase gates decay after ~15 turns and only mechanical checks (tool wrapping, verify→iterate loops)
   hold. Implement: on `agent_end`, run tests + a fresh-context reviewer (via F8), feed failures back as context,
   retry. This is the closest thing to "senior engineer looking over the agent's shoulder" and directly prevents
   the self-assessed-confidence PRs the post warns about.

5. **Subagents core: scout → worker → reviewer loop (F8).** Install `pi-subagents` and wire the
   `clarify → scout → worker → fresh reviewers → worker` loop as your default for non-trivial work. Research stays
   out of your main context (the same win Claude's Explore/Plan agents provide), and the package's builtin agents
   (oracle for second opinions, evidence-auditor for research claims) encode habits you'd otherwise have to
   remember. Medium setup, permanent context savings.

6. **Stuck-loop + budget guard (F46).** OpenCode's `doom_loop` permission and the budget-blindness post agree:
   agents loop on empty searches and ignore prompt budgets. A small `tool_call` extension tracking repeat calls
   (block after 3 identical, inject "stop and replan") plus optional budget-state injection into `tool_result`
   costs an evening and saves real money and wall-clock on every long session.

7. **Checkpoint/rewind for code (F22).** Pi's `/tree` restores conversation; code restore is the gap versus
   Claude's checkpoints and OpenCode's `/undo`. The `git-checkpoint.ts` example (stash-on-turn) plus
   `auto-commit-on-exit.ts` gives you "try risky things, rewind freely" for almost no code — the exact workflow
   Claude's docs recommend ("tell Claude to try something risky; if it doesn't work, rewind").

8. **Worktree isolation for parallel work (F26).** Once F8 exists, giving each child its own `git worktree`
   (documented in `pi-subagents` Workflows) removes the whole class of "two agents edited the same file"
   failures and mirrors Claude's `/batch` and Antigravity's auto-worktrees. Medium effort, needed the moment you
   run two workers at once.

9. **Web fetch + web search tools (F5/F6).** Research agents (F8's researcher, F41's evidence-auditor) are
   toothless without them, and both are one `registerTool` each (or a Skill wrapping existing CLIs — the
   Zechner-endorsed pattern per https://mariozechner.at/posts/2025-11-02-what-if-you-dont-need-mcp/). Do fetch
   first (needed for docs), search second (needs an API key).

10. **Background runners (F24).** "Use tmux" (https://pi.dev) covers interactive parallelism today, but
    fire-and-forget builds/tests with notification on completion is the Antigravity `/tasks` / Claude
    `/background` convenience worth automating. `pi-subagents` background children + fleet view is the packaged
    route; a cron + `pi -p` fallback (F25) covers the unattended half.

11. **Per-role model presets + effort control (F44/F32).** Pi's killer advantage over Claude/Codex is 15+
    providers with mid-session switching (https://pi.dev). Encode it: scout on cheap/fast, worker on strong,
    reviewer on a *different* strong model, via the `preset.ts` pattern and `pi-subagents` per-role overrides.
    This is the token-tiering Antigravity users beg for (flash for subtasks, pro for planning) — in Pi you just
    build it.

12. **`.scratch` plan-artifact convention (F35).** Zero code: a Skill + prompt template enforcing
    discuss → `plan/<date>.md` → annotate (`n2c:`) → agree → execute → `walkthrough.md`, per
    https://blog.esc.sh/claude-code-to-pi/. It replaces Antigravity's `implementation_plan.md`/brain-dir
    machinery and Claude's plan mode artifacts with files you own, versioned (or gitignored) per repo.

13. **Glob-scoped rules loader (F43).** Core AGENTS.md loading is global; the missing piece versus Claude's
    `.claude/rules/` and Codex execpolicy is activating the right rules per path (e.g. `*.test.*` → testing
    policy). A `before_agent_start` extension selecting rule files by glob is easy-medium and keeps the base
    prompt lean — the exact "context engineering" Pi advertises.

14. **Lint/typecheck feedback hook instead of LSP (F37).** OpenCode's own docs warn LSP "is not always a net
    positive" and recommend CLI diagnostics (https://opencode.ai/docs/lsp/). Same verdict for Pi: a `tool_result`
    hook appending `tsc`/lint output after edits beats running language servers, at easy effort. Full LSP client
    only if a specific language demands it.

15. **Publish your harness as a Pi package (F45).** Bundle extensions + skills + prompts + theme with a `pi`
    manifest and `pi install` it on every machine (https://pi.dev/packages). This turns the previous fourteen
    items from snowflake dotfiles into a versioned, shareable artifact — and is the step that makes the harness,
    not any single model, your durable asset (the core thesis of https://a007.ai/series/2026-05-24-the-substrate-question/).

Deliberately ranked low / excluded: MCP bridge (F12 — Skills + CLIs cover a solo dev; revisit only for a
must-have server), browser subagent (F33 — hard; Playwright CLI suffices), IDE integration (F38 — hard, out of
scope; RPC exists if ever needed), declarative no-TS tools (F42 — Skills already fill that niche), themes/output
styles (F28/F30 — cosmetic; SYSTEM.md variants suffice).

---

## 4. Anti-features: what Pi users explicitly do NOT want ported

1. **Bloated default system prompts.** Pi's prompt is ~500–1,000 tokens; rivals' prompts run 7,000–10,000 tokens
   before you type anything, re-sent (and re-billed) every turn, eating context and attention
   (https://blog.esc.sh/claude-code-to-pi/; https://www.contextstudios.ai/blog/pi-agent-vs-claude-code-when-minimal-beats-maximal
   citing byteiota.com; https://www.xda-developers.com/claude-code-codex-cursor-all-overkill-lightweight-alternative-i-use/).
   Verdict: keep core lean; every ported feature must be opt-in so its prompt cost is visible.

2. **Permission-popup fatigue.** Claude's own docs admit "after the tenth approval you're not really reviewing
   anymore, you're just clicking through" (https://code.claude.com/docs/en/best-practices). Pi users prefer
   running in a container/VM, or a self-built gate matching their environment, over deny-first popups
   (https://pi.dev "No permission popups"; https://www.xda-developers.com/replaced-claude-code-and-opencode-with-pi/
   safety table: Pi = "YOLO, you're in charge").

3. **MCP as default plumbing.** Zechner's "What if you don't need MCP?"
   (https://mariozechner.at/posts/2025-11-02-what-if-you-dont-need-mcp/, via https://pi.dev "No MCP") argues CLI
   tools with READMEs (i.e. Skills) beat MCP servers for most integrations. Pi users echo this — do not bulk-add
   MCP servers where a Skill + script works.

4. **Yes-man behavior / eager coding.** "Instead of pushing back… it would be so eager to jump in and code with
   my weak assumptions" (https://blog.esc.sh/claude-code-to-pi/). The fix is harness-level (supervised-autonomy
   system prompt: discuss first, no code until asked), not a feature to port — and a warning that any planning
   extension must default to *challenge*, not *comply*.

5. **Silent context loading / hidden harness behavior.** "It loads context files silently… When something goes
   wrong, you're reverse-engineering the agent's reasoning" (https://www.adamrobinson.tech/blog/why-i-switched-to-pi).
   Pi's startup header (every context file, extension, skill listed) and fully visible tool stream are cited as
   the fix — any ported feature must preserve that observability.

6. **One-implementation-fits-all baked-ins (subagents, plan mode, permissions).** "Each feature comes with one
   implementation… You can't [change it]. Not without forking"
   (https://www.adamrobinson.tech/blog/why-i-switched-to-pi). Port the *capability* as a replaceable extension,
   never as a hardcoded workflow.

7. **Single-vendor model lock-in.** "Claude Code locks you to Anthropic. Codex locks you to OpenAI"
   (https://www.adamrobinson.tech/blog/why-i-switched-to-pi); Pi's 15+ providers + mid-session switch is a
   must-keep differentiator, not a gap.

8. **Hooks as sidecar processes.** "Hooks just spawn a separate process. I want a proper extension layer… to go
   directly into the code and modify the harness itself" (https://www.youtube.com/watch?v=Sphk79piiqM, "Why I
   Quit Claude Code for Pi"). Prefer Pi's in-process `pi.on` events over shell-out hook emulations.

9. **Built-in background bash.** "Use tmux. Full observability, direct interaction." (https://pi.dev "No
   background bash"). Background *agents* (F24) are wanted; hidden background shells are not.

10. **Built-in todos that pollute the prompt.** Core omits them because "they confuse models" (https://pi.dev
    "No built-in to-dos"); the esc.sh setup likewise keeps plans in `.scratch/` files, and compaction is handled
    by a manual `/continue`-to-file flow rather than auto-summarize-and-hope
    (https://blog.esc.sh/claude-code-to-pi/). Session-external, branch-aware state (F7) yes; always-on todo
    scaffolding in the system prompt no.

11. **Sealed-product workflow opinions generally.** "Claude Code is a sealed product with opinionated defaults…
    Pi inverts the bet. If I want it to behave a certain way, I write the extension"
    (https://a007.ai/series/2026-05-24-the-substrate-question/); "adapt the agent to your workflow" beats
    "adopt one agent for everything"
    (https://www.contextstudios.ai/blog/pi-agent-vs-claude-code-when-minimal-beats-maximal). The harness stays a
    thin, auditable, model-agnostic loop you own.

---

## Sources (primary, in order of consultation)

- Pi: https://pi.dev, https://pi.dev/docs/latest, https://pi.dev/docs/latest/extensions, https://pi.dev/packages,
  https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent,
  https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/README.md,
  https://mariozechner.at/posts/2025-11-30-pi-coding-agent/,
  https://mariozechner.at/posts/2025-11-02-what-if-you-dont-need-mcp/
- Pi packages: https://pi.dev/packages/pi-subagents, https://pi.dev/packages/pi-todo-rail,
  https://pi.dev/packages/pi-permission-modes, https://pi.dev/packages/pi-permission-suite
- Claude Code: https://docs.anthropic.com/en/docs/claude-code (→ https://code.claude.com/docs/),
  https://code.claude.com/docs/en/commands, https://code.claude.com/docs/en/hooks,
  https://code.claude.com/docs/en/hooks-guide.md, https://code.claude.com/docs/en/sub-agents,
  https://code.claude.com/docs/en/agents, https://code.claude.com/docs/en/headless,
  https://code.claude.com/docs/en/best-practices
- Codex CLI: https://github.com/openai/codex, https://developers.openai.com/codex,
  https://developers.openai.com/codex/cli/reference.md, https://developers.openai.com/codex/config-advanced,
  https://developers.openai.com/codex/config-reference, https://developers.openai.com/codex/permissions,
  https://developers.openai.com/codex/concepts/sandboxing/auto-review,
  https://developers.openai.com/codex/enterprise/managed-configuration
- OpenCode: https://opencode.ai/docs, https://opencode.ai/docs/agents/, https://opencode.ai/docs/permissions/,
  https://opencode.ai/docs/commands/, https://opencode.ai/docs/skills/, https://opencode.ai/docs/lsp/,
  https://opencode.ai/docs/tui/, https://opencode.ai/docs/cli/, https://opencode.ai/docs/server/,
  https://opencode.ai/docs/config/, https://opencode.ai/v2/docs/build/plugins
- Antigravity: https://antigravity.google/docs/cli/overview/, https://antigravity.google/docs/cli/features/,
  https://antigravity.google/docs/cli/subagents/, https://antigravity.google/docs/cli/artifacts/,
  https://antigravity.google/docs/slash-commands/, https://antigravity.google/docs/subagents/,
  https://antigravity.google/docs/artifacts/, https://antigravity.google/docs/features/,
  https://antigravity.google/blog/google-io-2026-feature-deep-dive,
  https://www.antigravity.google/docs/cli/commands/agents/,
  https://github.com/iamrknain/reverse-engineering-antigravity,
  https://github.com/sewox/Antigravity-Workflows
- Comparisons: https://blog.esc.sh/claude-code-to-pi/,
  https://www.adamrobinson.tech/blog/why-i-switched-to-pi,
  https://www.xda-developers.com/replaced-claude-code-and-opencode-with-pi/,
  https://www.xda-developers.com/claude-code-codex-cursor-all-overkill-lightweight-alternative-i-use/,
  https://www.contextstudios.ai/blog/pi-agent-vs-claude-code-when-minimal-beats-maximal,
  https://a007.ai/series/2026-05-24-the-substrate-question/,
  https://www.reinforcementcoding.com/blog/from-claude-code-to-pi-building-ai-agent-harness,
  https://www.youtube.com/watch?v=Sphk79piiqM
