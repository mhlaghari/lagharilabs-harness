# U3 — Tool-output spill, session titles, meter shows HTTP errors

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

Three small, separate features. Build each as its own extension.

## Read
- `extensions/meter.ts`, `extensions/companion.ts`, `extensions/brand.ts` (terminal title), `extensions/roles.ts` (`roles.tiny`, `localProviders`), `extensions/warm.ts` (how to call a model), `lib/config.ts`, `lib/brand-kit.ts`.
- `docs/pi-reference/types.d.ts`: `tool_result` (and its result type), `after_provider_response` (new in Pi 1.6.1: fires for HTTP 4xx/5xx and each retry), `agent_end`, `agent_settled`, `pi.setSessionName`, `ctx.ui.setTitle`, session-name getters on `ctx.sessionManager`.
- Background: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/reports/gap-scan.md` items 4 and 8, `hermes.md` item 1.

## You own
- `extensions/spill.ts`, `lib/spill.ts`
- `extensions/title.ts`, `lib/title.ts`
- `extensions/meter.ts`, `extensions/companion.ts` (only the changes below)
- `test/spill.test.ts`, `test/title.test.ts`, `test/meter.test.ts` (move any pure meter logic you test into `lib/meter.ts`, which you also own)

## A. spill.ts — big tool results go to a file
- In `tool_result`, for tools that are NOT Pi built-ins (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`; Pi already truncates and spills those itself), if the text content is larger than `spill.thresholdBytes` (default 16384, counted as UTF-8 bytes): write the full text to `<agentDir>/llh-spill/<sessionId>/<toolName>-<toolCallId>.txt` (0600), and replace the text with: the first `spill.headChars` (default 6000) characters, a line `[… <N> KB cut. Full output: <path>. Read it with the read tool and offset/limit if you need more.]`, then the last `spill.tailChars` (default 2000) characters.
- Keep image blocks and `isError` as they are. Do it once, at result time. Never rewrite older messages (the DGX cache depends on old bytes staying identical).
- `spill.exempt` (default `[]`): tool names never spilled.
- At `session_start`, delete spill dirs older than `spill.keepDays` (default 7).
- Tests: under/over threshold, multibyte text counted in bytes, images kept, file written with full text, exempt tool untouched, built-in tool untouched.

## B. title.ts — every session gets a short name
- After the first `agent_end` of a session that has no name yet: build a title of 3–6 words from the first user prompt.
- Model: the first entry of `roles.tiny`, only if its provider is in `localProviders` (never send a prompt to a cloud model for this). One call, `maxTokens` 24, `title.timeoutMs` (default 8000). Prompt: "Write a 3 to 6 word title for this coding task. Reply with the title only." plus the first 1500 characters of the prompt.
- Clean the answer: first line, strip quotes, markdown and a trailing period, at most 60 characters. If the model is missing, times out or returns junk: fall back to the first 6 words of the prompt (strip code, paths and URLs).
- Then `pi.setSessionName(title)` and, in the TUI, `ctx.ui.setTitle(...)` using the same format brand.ts uses, with the title added (read brand.ts; do not edit it). Default on in the TUI; `title.headless` (default false) for `-p` runs.
- Tests: cleaning (quotes, long, multi-line, empty), fallback, cloud provider refused.

## C. meter.ts — show HTTP errors, count bytes right, one place for size
- Pi 1.6.1 fires `after_provider_response` for HTTP 4xx/5xx and for each retry. When the status is 400 or higher, the meter chip turns red and shows `HTTP <status>` and the retry number (for example `⇅ HTTP 408 · retry 2`) until the next successful response. 429 shows `busy` (the DGX queue), 408 shows `slow upload`. Emit the status on `llh:meter` too.
- Count request size as UTF-8 bytes (`Buffer.byteLength(JSON.stringify(payload), "utf8")`), not `JSON.stringify(...).length`.
- One place for size and cache-hit: today both the meter chip and the companion's done line show KB and % cached. Keep them in the meter chip only; the companion keeps its states and run facts (time, tools, tok/s) and drops the duplicated KB and %. The owner asked for less text on screen.
- Tests: status mapping, byte count with Arabic and emoji text.

## Lead will add (put exact snippets in your reply)
Modules `spill` and `title` in `modules.json`, both in the `core` bundle; README rows.
