<p align="center">
  <img src="docs/screenshots/llh-v05-start.png" alt="LLH start screen in the cream theme: pixel Vexel on a blue tile, the LAGHARILABS HARNESS wordmark, chips for version, model and project, a where-you-left-off card, and a footer with folder, LOCAL, worker and link chips" width="920">
</p>

<h1 align="center">Laghari Labs Harness</h1>

<p align="center">
  <b>Own the stack. Don't rent it.</b><br>
  A coding-agent harness for <a href="https://pi.dev">Pi</a> that runs on models you own.
</p>

<p align="center">
  v0.6.0 · Pi 1.10.0 · macOS and Windows x64 (small profile) · MIT
</p>

---

LLH is the agent I use every day, built as a package for the [Pi coding agent](https://pi.dev). Pi ships four tools and a short prompt. LLH adds the parts a daily driver needs, and it puts the rules that matter in code:

- **Local first.** Work goes to a DGX Spark over Tailscale or to Ollama and MLX on the Mac. Cloud models are refused until you run `/cloud on`.
- **A gate on every tool call.** Risky commands ask first. Headless runs block instead of asking.
- **Undo for every prompt.** A private shadow-git snapshot is taken before each prompt, and `/rewind` restores it. Your repo's `.git` is never touched.
- **Checked work.** After a change, your checks run, and the chip names the exact file tree that passed. Worker reports are checked against a contract before you see them.
- **Bytes counted.** Every module is measured in bytes per request. On a self-hosted model the prefix cache decides how fast the agent feels, so the request stays small and stable.

It is a personal harness. Defaults point at my folders and my hardware. All of it is configurable in one JSON file, and every module can be switched off.

## Contents

- [What it does](#what-it-does)
- [A run on the DGX](#a-run-on-the-dgx)
- [Quick start](#quick-start)
- [Profiles](#profiles)
- [How it fits together](#how-it-fits-together)
- [Safety](#safety)
- [Models and roles](#models-and-roles)
- [Workers and subagents](#workers-and-subagents)
- [Memory and context](#memory-and-context)
- [Personas](#personas)
- [Phone and voice](#phone-and-voice)
- [Commands](#commands)
- [Configuration](#configuration)
- [Extension reference](#extension-reference)
- [Develop](#develop)
- [Status and known limits](#status-and-known-limits)
- [Credits and licences](#credits-and-licences)

## What it does

| Area | What LLH adds |
|---|---|
| **Models** | Named roles (`worker`, `plan`, `review`, `tiny`), each with ordered fallbacks. Local by default. `/cloud on` allows cloud models for one session. A self-hosted endpoint that does not answer in 1.5 s is skipped, so with Tailscale off the worker falls back to the Mac. |
| **Safety** | One gate for every tool call: a hard floor, your deny and allow lists, remembered approvals, risky patterns, then a local classifier for commands with a risk sign. Secret files ask before a read. A loop guard stops repeated identical calls. |
| **Undo** | A shadow-git checkpoint before every prompt. `/checkpoints` lists them. `/rewind [n]` restores edited and deleted files and removes new ones, after saving the current state first. |
| **Verify** | After a run changes files, `verify.commands` run and failures go back to the model. The chip `✓ verified <digest>` turns `stale` when the tree changes. |
| **Workers** | Stuntman workers (Codex, Antigravity, opencode, the DGX) in private copies, with checked reports. Child agents through `pi-subagents`. `/duel` races two workers on one task. |
| **Speed** | A cache warm-up at start (first reply 9–11 s → 3 s on the DGX). Old images leave the request. Large tool output goes to a file. Big skill packs load on demand. A per-request meter shows size, cache hits and link state. |
| **Memory** | The Stuntman memory contract (`HANDOFF.md`, `STATUS.md`), recall from a graphify vault, full-text search over past sessions, and `/learn` skills that you approve. |
| **Look** | A pixel banner with a where-you-left-off card, a live status line, brand chips, a folder pill, and cream and ink themes. |
| **Personas** | `llh marketing`, `llh video` and `llh security`, plus the job personas `planner`, `executor`, `reviewer`, `debugger`, `scout` and `redteam`. Each has a soul file and rules enforced in code. |
| **Away from the desk** | `/phone` serves a page you open over Tailscale to watch, message and stop a session. `/voice` gives push-to-talk with local speech recognition. |

## A run on the DGX

<p align="center">
  <img src="docs/screenshots/llh-v05-run.png" alt="LLH after a small task: the model's summary, a 'done in 39.1s, 7 tools, 75 tok/s' chip, and a footer meter reading 61 KB, 90% cached, direct 30 ms" width="920">
</p>

A small task on DeepSeek V4.1 Flash, served from a DGX Spark over Tailscale: 39 seconds, 7 tool calls, 75 tokens per second. Each request was 61 KB, and 90% of it came from the prefix cache. Before the run stopped, the handoff step rewrote `HANDOFF.md` and `STATUS.md`.

## Quick start

**Working across teams?** The [multiplayer pilot](docs/team.md) connects a CLI Teams project room to a shared local planner. Engineers can bring their existing agents. Two members approve the same plan before the local operator can request a tested Python patch. See the [research and sample handoff](docs/team-research.md).

**Windows x64** — [Download LLH](https://github.com/mhlaghari/lagharilabs-harness/releases/download/v0.6.0/LLH-Windows-x64.zip) and follow the [Windows setup guide](docs/windows.md). The portable build includes Node and Pi. It uses Git Bash and a separately installed model server.

**Small local models** — Run `llh small` for the [bounded coding loop](docs/coding-workflow.md#small-models). It uses the `tiny` role by default. Use `/pace` to see the current goal, evidence, remaining task and the reason for a pause.

**For the full macOS installation**

- macOS on Apple Silicon. Sounds, notifications, voice and Keychain lookups use macOS tools.
- Node.js 24 or newer (tested on 26). LLH runs its TypeScript directly and uses `node:sqlite`.
- [Pi](https://pi.dev) 1.10.0 and Git.
- At least one model. [Ollama](https://ollama.com) on the Mac is the simplest start. Any OpenAI-compatible server works.
- Optional: Tailscale (a remote GPU box, the phone page), Docker (the security persona), ffmpeg (the video persona), [Stuntman](https://github.com/mhlaghari/stuntman) (workers).

**Install:**

```bash
npm install -g @earendil-works/pi-coding-agent       # Pi
git clone https://github.com/mhlaghari/lagharilabs-harness.git
cd lagharilabs-harness
npm install                                          # TypeScript, for the typecheck only
pi install ./                                        # register this folder with Pi (no copy)
cp config/harness.example.json ~/.pi/agent/harness.json
cp config/models.example.json  ~/.pi/agent/models.json
mkdir -p ~/.local/bin && ln -s "$PWD/bin/llh" ~/.local/bin/llh
llh                                                  # the default profile
```

`llh` loads only the modules of one profile. A module that names a community package you have not installed is skipped, and `llh` prints the `pi install` command for it. Plain `pi` still works and loads every installed package.

**Optional extras:**

```bash
bash bin/install-agent-browser.sh    # a private agent-browser for the browser bundle
node bin/fetch-remotion-skills.ts    # Remotion's skills for llh video (not bundled; see licences)
bash bin/install-tier0.sh            # community packages; read the script first
```

**Themes:** set `"theme": "lagharilabs-cream/lagharilabs-ink"` in `~/.pi/agent/settings.json`. Pi then follows the terminal between light and dark. `llh --use-theme lagharilabs-cream` forces one theme for a run.

## Profiles

A profile is an ordered list of bundles (`profiles.json`). A bundle is a list of modules (`modules.json`). A module is an LLH extension, an installed Pi package or a Pi built-in. `llh` composes a profile and starts `pi -ne -e <module> …`, so only that profile's tools, skills and prompt text reach the model.

| Profile | Bundles | Fixed bytes per request |
|---|---|---|
| `code` (default) | core, look, memory, workers, planning, web, lens, craft, phone, voice, cloud | see `llh --explain code` |
| `focus` | Coding with workers, tasks, diagnostics and on-demand craft skills. Omits web and the planning packages. | see `llh --explain focus` |
| `small` | Local 4B coding with a bounded loop, project memory, tasks, repository map, edit hints and checks. Windows default. | see `llh --explain small` |
| `full` | everything installed | see `llh --explain full` |
| `lean` | core, look, memory, cloud. For a slow link and quick questions. | see `llh --explain lean` |
| `research` | core, look, memory, web, browser, workers, cloud | — |
| `marketing` | core, look, memory, web, browser, marketing skills on demand, persona | ≈17 KB plus the soul and brand voice (was 56 KB) |
| `video` | core, look, memory, persona: Remotion, video-design and ffmpeg skills on demand, plus `bin/video/*` wrappers | — |
| `security` | core, look, memory, lens, persona, scope: security skills on demand, plus `bin/sec/*` Docker scanners | — |
| `planner` | core, look, memory, lens, persona. Reads the code and writes a spec; `edit`, `write` and `ast_grep_replace` are denied. The shell is not restricted. | — |
| `executor` | core, look, memory, lens, tasks, persona. Carries out a spec exactly, runs its checks, reports. | — |
| `reviewer` | core, look, memory, lens, persona. Reads the diff and the code around it; `edit`, `write` and `ast_grep_replace` are denied. The shell is not restricted. | — |
| `debugger` | core, look, memory, lens, tasks, persona. Reproduces the bug first, finds the cause, adds a test that fails before the fix. | — |
| `scout` | core, look, memory, lens, persona. Reads and maps the code with file:line; `edit`, `write` and `ast_grep_replace` are denied. The shell is not restricted. | — |
| `redteam` | core, look, memory, lens, persona. Tries to break your own code with harmless local reproductions. Network and delegation tools are denied; the shell is not restricted. `PI_OFFLINE=1` stops only Pi's own startup network calls. | — |
| `worker` | guards, roles, prune, compact, verify and llama.cpp. For headless runs. | — |

A persona sets the job and a role sets the model, so you can pair them freely: `llh planner --role fast` or `llh executor --role deep`. The roles `deep`, `fast` and `cheap` are price tiers in your own `~/.pi/agent/harness.json`; edit their model lists there. To skip the typing, `/orchestrator` saves a model per job and then runs a task through planner, executor and reviewer on its own.

```bash
llh                      # default profile (code)
llh lean -c              # continue the last session with the lean profile
llh --profiles           # list profiles
llh --explain research   # modules, bytes per module, config layers, the pi command; starts nothing
llh --patch x.json       # a one-run harness.json overlay
```

- Your own profiles go in `~/.pi/agent/llh-profiles.json`, in the same shape. A profile with the same name replaces the shipped one, and `"default"` changes the default.
- Pi cannot unload an extension, so switching profiles means a restart: `llh <profile> -c` continues the session.
- `node bin/measure-modules.ts` loads each module alone, records the request, and writes `docs/module-costs.json`. `--explain` reads that file.

## How it fits together

```mermaid
flowchart LR
  you([You]) --> llh["llh (profile)"]
  llh -->|"profiles.json, bundles, modules.json"| pi["pi -ne -e module ..."]
  pi --> ext["LLH extensions"]
  ext --> gate{"guards.ts"}
  gate -->|allow| tools["read, edit, write, bash, package tools"]
  gate -->|"ask or block"| you
  ext --> roles["roles.ts"]
  roles -->|"local first"| dgx[("DGX Spark: DeepSeek")]
  roles --> mac[("Mac: Ollama or MLX")]
  roles -.->|"only after /cloud on"| cloud[("Codex, Claude, others")]
  ext --> workers["delegate, duel, subagents"]
  workers --> stunt[("Stuntman workers in private copies")]
```

**One prompt, start to finish:**

1. `names.ts` fixes dictated names. On the first prompt, `vault.ts` adds what the vault knows about the task.
2. `checkpoint.ts` snapshots the work tree into a private git directory.
3. The model works. Every tool call passes `guards.ts`. `spill.ts`, `prune.ts` and `edit-hints.ts` shape what goes back to the model.
4. Before the run stops: if files changed, `verify.ts` runs your checks. A persona checks its drafts. `handoff.ts` asks for a memory update when code changed but the docs did not.
5. `notify.ts` plays the finish sound, and `title.ts` names the session.

## Safety

Every tool call goes through one gate in `extensions/guards.ts`, in this order:

1. **Hard floor.** Wiping `~`, `curl … | sh`, Keychain dumps, writes to protected files. These always ask, and the answer is never remembered.
2. **`guards.deny`.** Your own deny patterns.
3. **`guards.allow` and remembered approvals.**
4. **Risky patterns.** You choose: once, this session, always in this project, or deny.
5. **Local classifier.** Only commands with a risk sign go to it: `rm`, `curl`, `git push`, or paths outside the project. On 15 dangerous and 10 safe commands, DeepSeek V4.1 Flash caught 15 of 15 and wrongly flagged 1 of 10. A 4B model caught 15 of 15 too, but wrongly flagged 3 of 10.
6. **Allow.**

The gate also does the following:

- **Secrets.** `.env`, `~/.ssh`, key files and `auth.json` ask before a read.
- **Loop guard.** A repeat counts only when both the call and its result are the same. It warns at 2 repeats, blocks at 4, and catches A-B-A-B cycles. An edit resets it.
- **Headless runs.** A question becomes a block.
- **`/allow on`.** Risky patterns and the classifier stop asking until the session ends; a new session starts with it off. The hard floor, secret reads, `guards.deny` and protected files still apply, and the log marks each skipped prompt `allow-all`. Outside the TUI, risky patterns still block.
- **Log.** Every decision goes to `~/.pi/agent/llh-guard-log.jsonl`. `node bin/guard-eval.ts [--live]` replays your real commands against the rules.
- **Project trust.** A project's `.pi/harness.json` is used only when Pi trusts the folder. It can never set `cloud`, `localProviders`, `roles`, `defaultRole`, `guards`, `phone`, `stuntman`, `consult`, `orchestrator` or `scope`.
- **Posting.** Scripts that post to LinkedIn and other services need a confirmation in the terminal and are blocked headless.

Read [Status and known limits](#status-and-known-limits) before you rely on the secret-file check.

## Models and roles

`roles.ts` maps roles to ordered model lists. The first model that is available and allowed wins.

```json
{
  "cloud": false,
  "localProviders": ["dgx", "ollama", "mlx"],
  "defaultRole": "worker",
  "roles": {
    "worker": [{ "provider": "dgx", "model": "deepseek-v4.1-flash" }, { "provider": "ollama", "model": "qwen3.6:35b-a3b-nvfp4" }],
    "plan":   [{ "provider": "openai-codex", "model": "gpt-5.4-codex", "thinking": "high" }, { "provider": "ollama", "model": "qwen3.8:27b-mlx" }],
    "review": [{ "provider": "anthropic", "model": "claude-sonnet-4-6" }, { "provider": "ollama", "model": "qwen3.8:27b-mlx" }],
    "tiny":   [{ "provider": "ollama", "model": "qwen3.5:4b", "thinking": "off" }]
  }
}
```

- **`localProviders`** lists the providers that count as yours. A GPU box you own counts. Anything else is cloud, and cloud needs `/cloud on` (one session) or `/cloud on --save`.
- **`/role <name>`** switches role. The status chips show `🔒 LOCAL` or `☁ CLOUD` and the active role.
- **A self-hosted model** goes in `~/.pi/agent/models.json` as an OpenAI-compatible provider. Pi runs an `apiKey` that starts with `!` as a command, so the key can stay in the Keychain:

```json
{
  "providers": {
    "dgx": {
      "baseUrl": "http://your-gpu-box.your-tailnet.ts.net:4000/v1",
      "api": "openai-completions",
      "apiKey": "!security find-generic-password -s my-service -a DGX_API_KEY -w",
      "compat": { "supportsDeveloperRole": false, "maxTokensField": "max_tokens", "supportsReasoningEffort": true },
      "models": [{
        "id": "deepseek-v4.1-flash", "reasoning": true, "input": ["text", "image"],
        "inputLimits": { "images": { "resize": { "maxWidth": 1568, "maxHeight": 1568, "maxBytes": 262144, "jpegQuality": 75 } } },
        "contextWindow": 1048576, "maxTokens": 32768
      }]
    }
  }
}
```

- **DGX images.** Pi sends attachments and images from the read tool when the model lists `"input": ["text", "image"]`. The DGX endpoint handled both in a live test on 2026-12-30. If your server returns HTTP 400 with “this server accepts text parts only”, use `"input": ["text"]` for that endpoint until it supports images. After editing `models.json`, reselect the model in `/model` or restart with `llh --resume`.
- **Compaction.** With a 1M-token window, Pi compacts too late by default. This setting in `~/.pi/agent/settings.json` compacts near 300k tokens: `"compaction": { "modelOverrides": { "dgx/deepseek-v4.1-flash": { "reserveTokens": 750000, "keepRecentTokens": 50000 } } }`.
- **Qwen 3.5 on Ollama** spends its whole token budget thinking unless reasoning is off. LLH sends `reasoning_effort: "none"` for its own small calls (classifier, titles).

## Workers and subagents

LLH can run more than one agent in three ways.

| Way | What it is | Where it runs |
|---|---|---|
| **Subagents** ([pi-subagents](https://www.npmjs.com/package/pi-subagents)) | Child Pi sessions: `scout`, `worker`, `reviewer`, `oracle`, `researcher`, `delegate`. They run in parallel or in the background, with review loops and `/council`. `/subagents-fleet` shows running children. | The parent's model by default. LLH's guards and checkpoints also run inside the children. |
| **Stuntman workers** (`delegate.ts`) | The `delegate` tool and `/delegate`. Hands a job to Codex, Antigravity, opencode or the DGX. `isolate: true` runs it in a private copy. Then `/delegate apply` or `/delegate discard`. Cancel stops the whole process group. | Each worker's own backend. |
| **`/duel`** | Two workers on the same task, each in a private copy. A scoreboard compares contract, checks, files, lines, time and tokens. `/duel diff a\|b`, `/duel pick a\|b`. | The DGX against Codex by default. |

Every worker report is checked in code before you see it. An implementation report needs files, verification and risks. A research report needs a URL for each claim and a quote that really is on that page. A failing report gets one retry.

`/consult` asks a cloud review model one question. Only the text you see and confirm leaves the session.

## Memory and context

See the [coding workflow](docs/coding-workflow.md) for a complete example and configuration options.

- **Project notes** (`memory.ts`). Pin a fact or save a note with `/memory`. In trusted folders, local models get relevant notes and excerpts from `HANDOFF.md` and `STATUS.md` within a 1,200-character budget. Notes are private to the current folder and stored in the agent directory.
- **Tasks** (`tasks.ts`). The `todowrite` tool and `/todos` share a live checklist. Changes follow the session branch and survive compaction. The model can read the whole list without changing it.
- **Compaction** (`compact.ts`). LLH shortens older successful tool output in the outgoing context and keeps the original history. Local models get a short record of edits and verification after compaction.
- **Repository map** (`repo-map.ts`). `/map` and `repo_map` find relevant declarations and line numbers in a trusted Git project on demand.

- **Project memory** (`handoff.ts`). This is Stuntman's contract. `HANDOFF.md` is a dated snapshot under 80 lines: what changed, what was verified, the next step and the gotchas. `STATUS.md` is the board. When code changed but these files did not, the model updates them before the run stops, once per prompt. `/scaffold` sets them up, and the `/handoff` prompt resumes from them. The banner's card shows the latest next step.
- **Vault recall** (`vault.ts`). On the first prompt it adds what a graphify knowledge graph (`vault.graph`) knows about the task. The model sees the recall. The transcript shows one line. `/vault <question>` asks the graph directly, and `/vault-capture` files the task to the vault inbox.
- **Session search** (`sessions.ts`). The `session_search` tool and `/sessions [words]` run a full-text search (SQLite FTS5) over every earlier Pi session on the machine. No model is involved.
- **Learned skills** (`learn.ts`). `/learn` turns a hard-won lesson into a skill. Code checks the skill for secrets and private names, and it is saved only after you approve it. `/learn stale` archives unused ones.
- **Request size.** `warm.ts` caches the system prompt and tools before your first prompt. `prune.ts` replaces old images with a short note, which fixed upload timeouts (HTTP 408) on the DGX. `spill.ts` moves tool output over 16 KB to a file. `skillbook.ts` sends a name list in place of full skill packs. `meter.ts` shows the result on every request.

## Personas

A profile can name a persona folder. `llh` adds the persona's `SOUL.md` and its context files to the system prompt at startup, so the cache warm-up still matches. `persona.ts` enforces the persona's rules in code.

- **`llh marketing`** is a marketing lead and copywriter in the LaghariLabs voice. Copy for publishing goes in ```` ```draft ```` blocks. `lib/voice-check.ts` checks each draft for these:
  - hype words and vague comparisons;
  - the wrong domain;
  - private names;
  - exclamation marks, emoji and hashtag rules;
  - question hooks and vanity-metric hooks;
  - "no X, no Y, no Z" lists;
  - numbers without a source.

  A failing draft goes back to the model once. Private names, such as an employer and its clients, come from `persona.privateNames` in your local `harness.json`, so they never live in a repo.
- **`llh video`** does local film production: download, local speech recognition, TTS, scene cuts, captions and quality checks (`bin/video/*`). Cloud media APIs and uploads are blocked in code.
- **`llh security`** does defensive review of your own code and systems:
  - Targets come only from `~/.pi/agent/llh-scope.json`, which you edit and the model cannot.
  - Static scanners (semgrep, gitleaks, trivy, osv) run in Docker with no network.
  - TLS, DNS and HEAD checks run only against scoped targets.
  - Active scanners are blocked, and models stay local.

Persona fields (`lib/persona-args.ts`): `soul`, `context`, `skills`, `skillsOnDemand`, `pathPrepend`, `env`, `denyTools`, `blockReads`, `voiceCheck`, `scope`.

## Phone and voice

- **`/phone on`** starts a page on `127.0.0.1:8787`, protected by a token. From it you can watch the session, send a message (now or after the current run) and stop the run. `/phone url` prints the one `tailscale serve` command that makes it reachable on your tailnet; you run that command yourself. Approvals never leave the Mac. `/phone rotate` changes the token.
- **`/voice on`**, then **F8**, records your voice. Local Whisper or Qwen3-ASR transcribes it, with dictated names fixed, and you hear a short spoken summary at the end (`say`, or a local voice clone). Voice is off by default.

## Commands

| Command | What it does |
|---|---|
| `/role <name>` | Apply a model role: `worker`, `plan`, `review`, `tiny`. |
| `/cloud on\|off [--save]\|status` | Allow or forbid cloud models for this session. |
| `/allow on\|off\|status` | Skip the risky-command prompts and the classifier for this session. The hard floor, secret reads, `guards.deny` and protected files still apply. |
| `/checkpoints`, `/rewind [n]` | List file checkpoints; restore one. |
| `/verify`, `/verify run` | Show the verification state; run the checks now. |
| `/memory [add, pin, find, forget, off, on]` | Manage local project notes and automatic recall. |
| `/todos [add, start, done, cancel, clear, toggle]` | Inspect or update the current branch’s tasks. |
| `/compact-status`, `/compact-now` | Inspect savings or request a summary. |
| `/pace [status, resume, reset]` | Inspect work, continue with a fresh budget or clear the current branch’s progress record in `small`. |
| `/map [query]` | Find declarations in a bounded outline of the current repository. |
| `/delegate`, `/stuntman` | Run a worker, list jobs, apply or discard an isolated job; check backends. |
| `/duel` | Race two isolated workers; diff, pick or discard. |
| `/consult` | Ask a second model, sending only the text you confirm. |
| `/orchestrator` | Pick a model for each job (`off` skips it). `/orchestrator <task>` then runs planner → executor → reviewer, each on its own model. `/orchestrator <job> <task>` runs one job (`debugger`, `scout`, `redteam` too). |
| `/probe <test> -- file:line [exprs]` | Stop one Node test at a line and give the model the stack and values. |
| `/sessions [words]` | Browse or search earlier sessions; `/sessions reindex` rebuilds the index. |
| `/learn`, `/learn list`, `/learn stale` | Review a skill from this session; list learned skills; archive stale ones. |
| `/skillbook [name]` | List or load an on-demand skill. |
| `/vault <question>`, `/vault-capture` | Ask the knowledge graph; file this task to the vault inbox. |
| `/scaffold`, `/handoff`, `/spec` | Set up project memory; resume from it; a Stuntman spec skeleton. |
| `/names`, `/names on\|off` | Show or toggle dictation name fixes. |
| `/scope [host]` | Show the security scope or check a host, address or CIDR. |
| `/phone on\|off\|url\|rotate` | Control the phone page. |
| `/voice on\|off\|listen\|stop` | Local dictation and spoken replies. F8 starts or stops recording. |
| `/profile`, `/pi-header`, `/vexel on\|off`, `/notify-test` | Show the profile; restore Pi's header; toggle the status line; test the finish sound. |

LLH supplies `delegate`, `session_search`, `skill`, `todowrite` and `repo_map` according to the profile.

## Configuration

All configuration lives in `harness.json`. Each extension reads one top-level key through `lib/config.ts`. Layers apply in this order, and a later layer wins:

1. the profile's `patch` in `profiles.json`;
2. `~/.pi/agent/harness.json`;
3. `.pi/harness.json` in the project (only when Pi trusts the folder; the sensitive keys above are ignored);
4. the file you pass with `llh --patch`.

`llh --explain` prints the layers that apply in the current folder. A per-project example:

```json
{ "verify": { "commands": ["npm run typecheck", "npm test"] } }
```

Top-level keys: `pacing`, `memory`, `tasks`, `compact`, `repoMap`, `cloud`, `localProviders`, `defaultRole`, `roles`, `guards`, `checkpoint`, `verify`, `delegate`, `stuntman`, `duel`, `consult`, `orchestrator`, `probe`, `browser`, `spill`, `prune`, `warm`, `meter`, `title`, `companion`, `names`, `vault`, `handoff`, `learn`, `notify`, `persona`, `phone`, `voice`. Start from `config/harness.example.json`.

Paths that default to my setup are config keys: `vault.graph`, `names.file`, `notify.sound`. The marketing persona's context files are listed in `personas/marketing/persona.json`. Point them at your own files, or leave the module out of your profile.

## Extension reference

| Extension | What it adds |
|---|---|
| `roles.ts` | Named model roles (`worker`, `plan`, `review`, `tiny`) with ordered fallbacks, `/role`, and a `/cloud on|off` switch. Local models are the default; cloud models are refused until you turn cloud on. While cloud is off, a gate refuses every request to a cloud model. |
| `delegate.ts` | Stuntman inside Pi: the `delegate` tool, `/delegate`, `/stuntman`. Every worker report is checked in code (implement: files, verification, risks; research: each claim needs a URL and a quote that is really on the page), with one retry. `isolate: true` runs the worker in a private copy; `/delegate apply|discard <job>`. Cancel stops the whole process group. |
| `guards.ts` | One gate for every tool call, in a fixed order: hard floor (wiping `~`, `curl … \| sh`, Keychain dumps, writes to protected files: always asks, never remembered) → `guards.deny` → `guards.allow` and remembered approvals → risky patterns (ask: once / this session / always in this project / deny) → a local classifier for commands with a risk sign (DGX DeepSeek; measured 15/15 dangerous commands caught) → allow. Headless runs block instead of asking. Secrets (`.env`, `~/.ssh`, keys) ask before a read. Loop guard v2: a repeat counts only when the call AND its result are the same; edits reset it; warns at 2, blocks at 4, catches A-B-A-B cycles. Log: `~/.pi/agent/llh-guard-log.jsonl`. `node bin/guard-eval.ts [--live]` replays your real commands. |
| `checkpoint.ts` | Shadow-git checkpoint before every prompt (a private git dir under `~/.pi/agent/llh-checkpoints/`; your repo's `.git`, index and stash are never touched; works outside git and in repos with no commits). `/checkpoints` lists them; `/rewind [n]` restores edited and deleted files and removes files created since, after saving the current state so a rewind can be undone. |
| `verify.ts` | After a run that changed the work tree (by content digest, so edits by workers and scripts count), runs `verify.commands`, feeds failures back, and records which exact tree passed. Chip `✓ verified <digest>` turns `stale` when the tree changes. `/verify`, `/verify run`. |
| `handoff.ts` | Project memory the Stuntman way. Before a TUI run stops, it runs Stuntman's own Stop hook (`hooks/handoff-guard.sh` from the installed plugin): in a scaffolded git project where code changed but `HANDOFF.md`/`STATUS.md` did not, the model rewrites them to Stuntman's contract (HANDOFF a dated snapshot under 80 lines: what changed, verified, next step, gotchas; STATUS the Built/In progress/Planned/Blockers board), once per prompt. Headless runs are never nudged. `/scaffold` runs Stuntman's scaffolder for AGENTS.md and has the model fill the docs; `/handoff` (prompts/handoff.md) resumes. The old auto-block writer is gone. |
| `vault.ts` | Second-brain recall from the graphify vault on the first prompt (sent to the model only; the transcript shows one "Vault: recalled N chars" line), `/vault <question>`, `/vault-capture`. Auto-recall is for local models only. |
| `notify.ts` | Plays a finish sound after every run in the TUI (default `~/.pi/agent/sounds/mario-powerup.mp3`, the Super Mario power-up, trimmed to 1.1 s; `afplay`, fire and forget; headless runs stay silent), plus a macOS notification when a run took over 20 s. harness.json `notify.sound` (`""` turns it off), `notify.minSeconds`. `/notify-test`. |
| `brand.ts` | Startup banner (`lib/banner.ts`): pixel Vexel on a blue tile, the LAGHARILABS pixel wordmark, a red HARNESS band, brand chips (version and profile, live model, project), and a **where you left off** card (latest next step from `HANDOFF.md` or `STATUS.md`, plus git state; one "↳ next" line in narrower windows); terminal title; a 📁 folder pill first on the footer status line. Vexel shows from 110 columns and 38 rows; keep the chip row that narrow, because a wider row drops him. `/profile` lists the profile's modules. `/pi-header` restores the original. |
| `companion.ts` | One live status line above the editor (`lib/companion.ts`): thinking, the current tool call, "✗ X failed", then "✓ done in Ns · tools · tok/s · KB · % cached". The timer runs only during a run. The pixel Vexel is in the banner only (the 7-row sprite was removed on the owner's request, 25 Nov). `/vexel on|off`; harness.json `companion.enabled`. |
| `names.ts` | Fixes dictated names before the model sees them, from the vault's `wiki/me/names.md` (`lib/names.ts`). Rows that need context, real words, expansions and ordinary phrases are skipped. Each fix shows as a purple chip. `/names` lists active and skipped rows; `/names on|off`; harness.json `names.file`. |
| `prune.ts` | For image-capable models the newest tool image stays and older ones become short notes in batches. Pi omits images entirely for text-only models. The session file keeps the originals. See `lib/prune.ts` and `prune.enabled`. |
| `meter.ts` | Status chip per request: `⇅ 40 KB · 78% cached · direct 73 ms` (UTF-8 bytes). HTTP errors turn it red: `HTTP 408 · slow upload`, `busy` for the DGX queue (429), with the retry count. |
| `warm.ts` | At start, sends one request with the session's system prompt and tools (one-token cap, Pi's own request builder) so the DGX caches them before your first prompt: first reply 9–11 s → 3 s. Tools are sent in Pi's active order; any other order breaks the cached prefix. harness.json `warm.enabled`, `warm.providers` (default `["dgx"]`). |
| `persona.ts` | The code half of a persona (`personas/<name>/persona.json`): blocks reads matching `blockReads` (the marketing persona blocks the LinkedIn pack's sample `voice-profile.md`) and runs `lib/voice-check.ts` on every ```draft block before a run stops. Failing drafts go back to the model once with the issues; a purple chip shows "✎ marketing · voice ✓" or the issue count. Does nothing outside a persona profile. |
| `browser.ts` | Browser through the private `agent-browser` 0.44.0 CLI (`bin/install-agent-browser.sh`) and a 0.8 KB note; replaces Playwright MCP in the `browser` bundle. Per-session browser, JPEG q60 screenshots in `~/.pi/agent/llh-browser/`. Live on the DGX: Hacker News task 15 s, screenshot task 10 s. |
| `spill.ts` | Tool results over 16 KB from package tools go to a file; the model sees the start, the end and the path. |
| `title.ts` | Names each session from its first prompt with the local `tiny` model (falls back to the first words). |
| `sessions.ts` | `session_search` tool and `/sessions [words]`: full-text search over all earlier Pi sessions on this Mac (node:sqlite FTS5, incremental, no LLM). |
| `memory.ts` | Project notes and automatic local recall. |
| `tasks.ts` | A persistent task list and live progress panel. |
| `compact.ts` | Old output trimming and post-compaction edit history. |
| `pacing.ts` | Tracks the goal and progress, warns on repeated exploration or failed tools, and pauses at configured limits. |
| `repo-map.ts` | Query-ranked source declarations with file and line references. |
| `learn.ts` | `/learn`: the model turns a hard-won lesson into a skill; code checks it for secrets and private names; saved to `~/.pi/agent/skills/llh-learned/` only after you approve. `/learn list`, `/learn stale` archives unused ones. A `💡 /learn` chip suggests it after a hard run. |
| `duel.ts` | `/duel [a b] <task or @spec.md>`: two Stuntman workers (default DGX via opencode vs Codex) on the same task in private copies, then a scoreboard (contract, verify, files, lines, time, tokens). `/duel diff a\|b`, `/duel pick a\|b`. |
| `edit-hints.ts` | When an edit misses, adds the closest current lines (or says the change is already there). |
| `consult.ts` | `/consult`: one question to a cloud review model with only the text you see and confirm; nothing else from the session leaves. |
| `orchestrator.ts` | `/orchestrator`: one model per job, saved under the `orchestrator` key of your global `harness.json` (a `provider/model`, a role name, or `off`). `/orchestrator <task>` runs the planner, hands its ```spec block to the executor, and hands the executor's report to the reviewer, switching models for each step and restoring yours at the end. `/orchestrator <job> <task>` runs one job. Each step gets its persona's prompt, and the persona's `denyTools` are blocked for that step. That blocks the named tools only (`edit`, `write` and `ast_grep_replace` for the planner, reviewer and scout); shell commands are not restricted. A step ends when its run has fully settled, so a retry or a continuation such as the handoff nudge stays in the same step. While cloud is off, a cloud model is skipped before the switch; a role then falls through to its next model, as with `/role`. The cloud gate and the guards still apply. |
| `probe.ts` | `/probe <node test> -- file:line [exprs]`: runs one test under the inspector and gives the model the stack and values at that line. |
| `skillbook.ts` | On-demand skills: big packs (marketing, LinkedIn, video, security) send only a name list; the `skill` tool loads full text when needed. Marketing fixed request ≈ 38.5 → 16.6 KB (estimate). |
| `phone.ts` | `/phone on`: a token-protected page on 127.0.0.1 to watch, message (`Send`/`After`) and stop the session from the iPhone. `/phone url` prints the one `tailscale serve` command to run yourself. Approvals never leave the Mac. |
| `voice.ts` | `/voice on`, then F8: talk to LLH (local Whisper turbo or Qwen3-ASR, names fixed), hear a short spoken summary (`say`, or your voice clone). Off by default. |
| `scope.ts` | Security persona only: network tools may touch only targets in `~/.pi/agent/llh-scope.json` (you edit it; the model cannot), weaponised tools are blocked, production targets need a confirm, models stay local, findings are checked. |

Community packages that the profiles load, with versions and per-request cost: [docs/community-packages.md](docs/community-packages.md).

## Develop

```bash
npm ci                               # install pinned development dependencies
npm run typecheck                    # tsc against local Pi types
npm test                             # unit tests (node:test)
bash bin/load-test.sh                # every extension loads headless, then every profile boots
node bin/harness-eval.ts --profile code   # offline: tool order, shared prefix, image cap, text-only requests, no vault leak
node bin/guard-eval.ts [--live]      # replay your real commands against the guard rules
node bin/measure-modules.ts          # bytes per module → docs/module-costs.json
node bin/preview-banner.ts dark 130  # the banner without Pi (or: light)
pi -e ./extensions/roles.ts --no-extensions   # try one extension alone
```

**Layout:**

```text
bin/          llh launcher, evals, installers, persona wrappers (bin/video, bin/sec)
extensions/   one file per Pi extension
lib/          shared code; Pi does not load these as extensions
personas/     marketing, video, security and six job personas: persona.json + SOUL.md
skills*/      vendored skills (licences inside each folder)
config/       example harness.json and models.json
docs/         Pi API reference (vendored), specs, module costs, screenshots
test/         unit tests and harness-eval fixtures
research/     the research that shaped the feature list
```

**House rules** (from [AGENTS.md](AGENTS.md)):

- An extension is one TypeScript file with no new dependencies. It uses only `node:*` and the packages Pi provides.
- The exact Pi API is in `docs/pi-reference/types.d.ts`.
- No processes or timers start in an extension factory.
- A new module goes into `modules.json` and a bundle.
- Work is done when `npm run typecheck` and `bash bin/load-test.sh` pass.
- How the work is split: a strong model writes a spec with no open decisions, a cheaper worker writes the code, and the diff is reviewed in a fresh context. v0.5 was built this way: 16 specs in [docs/specs/2026-11-27](docs/specs/2026-11-27/), written by Claude, built by Codex, and reviewed and merged by Claude.

## Status and known limits

- **Version 0.6.0.** Run the checks under [Develop](#develop) against the current checkout and installed Pi packages.
- **Tested live on the DGX:** the TUI and banner, browser tasks, edits with checkpoints and `/rewind`, the phone page's local auth, the classifier, and subagents.
- **Not tested live yet:** `/duel` with real workers, `/voice`, the video wrappers on real media, the phone page from a phone, and the security scanners.
- **Secret files.** The guard checks command text. It is not a sandbox. In a test on 27 Nov 2026, a child agent was refused `cat .env` four times. It then read the file with `python3 -c "print(open('.env').read())"`, which the check did not cover. Treat the secret-file check as a speed bump until an operating-system sandbox for the shell lands.
- **macOS extras.** The full setup uses `afplay`, `say`, `security` and macOS notifications.
- **One person's setup.** Defaults name my folders and my model list. Profiles, roles and paths are all config.

**Next:**

- an operating-system sandbox for the shell tool;
- uploads to the DGX that send only what changed;
- comparing `focus` and `code` on the same coding tasks on the DGX;
- live tests of the items above.

## Credits and licences

LLH is MIT-licensed ([LICENSE](LICENSE)).

- **[Pi](https://pi.dev)** by Earendil Works is the agent LLH extends.
- **[Stuntman](https://github.com/mhlaghari/stuntman)** runs the workers.
- **Community Pi packages** are installed by you, not bundled; see [docs/community-packages.md](docs/community-packages.md).
- **Skills bundled here, each with its upstream licence and pinned commit in a `LOCK.json`:**
  - `skills-sec/security-audit`: [Cloudflare security-audit-skill](https://github.com/cloudflare/security-audit-skill), MIT.
  - `skills-sec/owasp-security`: [claude-code-owasp](https://github.com/agamm/claude-code-owasp), MIT.
  - `skills-sec/` differential-review, fp-check, insecure-defaults, static-analysis, supply-chain-risk-auditor and variant-analysis: adapted from [Trail of Bits skills](https://github.com/trailofbits/skills), CC BY-SA 4.0. The adapted files stay under that licence; see `skills-sec/trail-of-bits/LICENSE`.
  - `skills-video/ffmpeg-skill`: [ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill), MIT.
  - `skills-video/video-design`: [claude-code-video-toolkit](https://github.com/digitalsamba/claude-code-video-toolkit) by Digital Samba, MIT.
- **Remotion's skills** ([remotion-dev/skills](https://github.com/remotion-dev/skills)) are not bundled, because that repo has no licence file. `node bin/fetch-remotion-skills.ts` fetches them at the pinned commit, and Remotion's licence terms apply.
- **Vexel**, the pixel face in the banner, is the LaghariLabs mascot.
