# U4 — agent-browser module (replaces Playwright MCP in the browser bundle)

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
LLH browses with the `agent-browser` CLI through bash plus a 0.8 KB note in the system prompt. Measured on the DGX (25 Nov): faster, fewer tool calls and smaller requests than Playwright MCP, and 7/7 tasks passed. The report and note are here:
- `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/reports/agent-browser.md`
- `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/fable-browser/llh-browser-note.md` (copy its text into the repo as `lib/browser-note.md`)

## Read
- `lib/modules.ts`, `bin/llh.ts`, `modules.json` (module kinds: llh, npm, git, builtin), `bin/measure-modules.ts`.
- `extensions/warm.ts`: the warm-up sends the system prompt at session start, so the note must already be in the system prompt then. That is why the note goes in through the launcher's `--append-system-prompt`, not through `before_agent_start`.
- `docs/pi-reference/types.d.ts`: how the built-in bash tool gets its environment (look for a spawn hook or bash operations an extension can set; if there is none, setting `process.env` in `session_start` is acceptable because Pi's bash inherits it — confirm by reading the installed Pi source under `/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/dist`).

## You own
- `extensions/browser.ts`, `lib/browser.ts`, `lib/browser-note.md`
- `lib/modules.ts` (add one optional field, below)
- `bin/install-agent-browser.sh`
- `test/browser.test.ts`

## Design (decided)
- **New optional module field `prompt`** in `lib/modules.ts`: a repo-relative file whose text is appended to the system prompt. `moduleArgs()` returns `--append-system-prompt <abs path>` for it (and reports it missing if the file does not exist). The `agent-browser` module will be `{"llh": "extensions/browser.ts", "prompt": "lib/browser-note.md", "about": "..."}`.
- **Private install**, never the global one. `/opt/homebrew/bin/agent-browser` belongs to another project; do not use, change or call it. Binary path: `<agentDir>/llh/agent-browser/node_modules/.bin/agent-browser`. `bin/install-agent-browser.sh` installs exactly `agent-browser@0.44.0` there with `npm install --prefix "<that dir>" --no-fund --no-audit agent-browser@0.44.0`, then runs `<bin> --version` and prints it. The lead reads the package's `scripts/postinstall.js` before running the script; you only write it. Make the script refuse to run if the target dir is the global npm prefix.
- **extensions/browser.ts** at `session_start`:
  - Resolve the binary. If missing: one notification "agent-browser is not installed: run bin/install-agent-browser.sh", then do nothing else.
  - Prepend its bin dir to `PATH` for the bash tool.
  - Set `AGENT_BROWSER_SESSION=llh-<first 8 chars of the session id>`, `AGENT_BROWSER_NO_VERSION_CHECK=1`, `AGENT_BROWSER_SCREENSHOT_FORMAT=jpeg`, `AGENT_BROWSER_SCREENSHOT_QUALITY=60`, `AGENT_BROWSER_MAX_OUTPUT=20000`, `AGENT_BROWSER_SCREENSHOT_DIR=<agentDir>/llh-browser/<session id>/` (create it). Config key `browser` may override quality, max output and the screenshot dir.
  - At `session_shutdown`: run `agent-browser close` with the same env, 5 s timeout, ignore errors. Delete screenshot dirs older than 7 days at `session_start`.
- Keep the note text exactly as given, except one change: the screenshot line need not repeat the format flags, because the env sets them.

## Acceptance (tests in `test/browser.test.ts`)
1. `moduleArgs` with a `prompt` field returns the `--append-system-prompt` pair, and reports a missing prompt file in `missing`.
2. Env builder: PATH prepended once (not twice on a second call), session name format, overrides from config.
3. Binary resolution: missing → the not-installed result; present (a fake executable in a temp agent dir) → found.
4. The install script contains the exact pinned version and refuses the global prefix (test by reading the script text).

## Lead will do
Read postinstall, run the install, change the `browser` bundle from `["mcp", "codemode"]` to `["agent-browser"]`, re-run `bin/measure-modules.ts`, and run the three browser tasks live on the DGX.
