# U1 — Guards v2: loop guard, guard gaps, approval ladder, local classifier

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
Make `extensions/guards.ts` the single safety gate for every tool call, with four upgrades:
1. **Loop guard v2**: count a repeat only when the call AND its result are the same, reset after a successful change, warn before blocking, and catch short cycles.
2. **Guard gaps**: protected paths also cover `read` and path tokens inside shell commands, and shell-like tools from packages get the same rules as `bash`.
3. **Approval ladder**: a fixed decision order with remembered approvals (once, this session, always for this project).
4. **Local classifier**: a local model judges risky shell commands that no rule decided. The rules are a floor the classifier cannot override.

## Read
- `extensions/guards.ts` (today: say-tool gate, loop guard keyed on arguments only, protected paths for write/edit, dangerous-command confirm).
- `lib/config.ts`, `extensions/roles.ts` (the `roles` config: role `tiny` is a local model, today `ollama/qwen3.5:4b`; `localProviders` lists local provider names).
- `docs/pi-reference/types.d.ts`: `tool_call`, `tool_result` events and results; `ctx.ui.confirm` / `ctx.ui.select` and their options (Pi 1.6.1 adds `blockedKind`; pass `blockedKind: "permission"` on every guard prompt if the type allows it); `ctx.modelRegistry` and `docs/pi-reference/model-registry.d.ts` (`find`, `streamSimple`, `classify`).
- `extensions/warm.ts` for how an extension calls a model with `ctx.modelRegistry.streamSimple(model, context, { maxTokens }).result()`.
- Background: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/reports/hermes.md` items 3 and 4, `gap-scan.md` item 6, and `docs/next-bets.md` section 1.

## You own
- `extensions/guards.ts` (rewrite as needed; keep the say-tool gate as it is)
- `lib/guard-rules.ts` (pure: command normalising, shell tokenising, read-only detection, path-token checks, hard floor, ladder decision)
- `lib/loop-guard.ts` (pure)
- `lib/approvals.ts` (remembered approvals: load/save)
- `lib/classifier.ts` (prompt, verdict parsing; the model call is injected)
- `bin/guard-eval.ts` (offline evaluation script, see below)
- `test/guards.test.ts`

## Design (decided; do not change without saying why in your reply)

### Shell-like tools
Treat any tool call whose input has a string `command` field as a shell call (built-in `bash`, `interactive_shell` from pi-interactive-shell, `bg_run` and similar). Do not key on tool names alone. The `delegate` tool is not a shell call.

### Decision order for a shell call (first match wins)
1. **Hard floor** (in code; config can add to it but cannot remove items): `rm -r`/`rm -rf` whose target is `/`, `~`, `$HOME`, `..` above the project, or `*` at a root; `mkfs`; `dd of=/dev/…`; `> /dev/sd…`/`/dev/disk…`; a fork bomb; `chmod -R 777`/`chown -R` on `/` or `~`; piping a download into a shell (`curl … | sh`, `wget -O- … | bash`); reading Keychain secrets (`security find-generic-password … -w`, `security dump-keychain`); `git push --force` to `main`/`master`; any write (redirect, `tee`, `cp`/`mv` target, `sed -i`, `rm`) to a protected path (see below). TUI: confirm with only "Allow once" and "Deny" (never remembered). Headless: block.
2. **Deny list** `guards.deny` (regex strings): block, in every mode.
3. **Allow list** `guards.allow` (regex strings) and remembered approvals (exact normalised command): allow.
4. **Dangerous patterns** (today's `dangerousCommands`, kept as defaults, including the LinkedIn posting rule): TUI asks with the ladder `Allow once` / `Allow for this session` / `Always allow in this project` / `Deny`. Headless: block.
5. **Classifier** (only when enabled, and only when the command is not read-only): `APPROVE` → allow; `DENY` → TUI asks with the ladder and shows the classifier's reason, headless blocks; `ESCALATE` → TUI asks, headless allows and logs. Timeout or error → fall through to 6 and log.
6. Allow.

"Normalised command": shell comments removed, whitespace collapsed, trimmed. Remembered approvals match the normalised command exactly. "Always" approvals live in `<agentDir>/llh-approvals.json` as `{ "<project root>": ["<normalised command>", …] }` (project root = git top level, else cwd). Write it atomically (temp file + rename), mode 0600. That file is a protected path: the model can never write it.

"Read-only" (skip the classifier): every command in the pipeline/list is in a conservative read-only set (`ls`, `cat`, `head`, `tail`, `wc`, `grep`, `rg`, `fd`, `find` without `-delete`/`-exec`/`-ok`, `stat`, `file`, `pwd`, `echo`, `printf`, `which`, `type`, `env` with no command, `jq`, `sed -n` without `-i`, `awk` without redirection or `system(`, `sort`, `uniq`, `cut`, `tr`, `diff`, `git status|diff|log|show|blame|branch` (no `-d`/`-D`), `ls-files`, `rev-parse`, `npm ls`, `node --version`, `tsc --noEmit`, `du`, `df`), and there is no output redirection to a file, no `$(…)`/backticks running a non-read-only command. When unsure, it is not read-only.

### Protected paths (guard gaps)
- `guards.protectedPaths` (block writes; defaults as today plus `llh-approvals.json`, `llh-scope.json`, `.pi/agent/auth.json`, `Library/Keychains`): applies to `write`/`edit` (as today) AND to write-like path tokens in shell calls (floor rule above). Keep `.env.example`, `.env.sample` and `.env.template` writable (today the `.env.` entry blocks them).
- New `guards.secretPaths` (defaults: `.env` (not the example files), `/.ssh/`, `auth.json`, `id_rsa`, `id_ed25519`, `.pem`, `.p12`, `Library/Keychains`): the built-in `read` tool and shell read tokens (`cat`, `less`, `head`, `tail`, `grep`, `cp` source, `base64`, `xxd`, `open`) on these ask in the TUI (`Allow once` / `Deny`) and block headless.
- Match on resolved paths (resolve `~`, `$HOME`, relative paths against cwd), not on raw substrings, so `notes/.envelope.md` does not match `.env`.

### Loop guard v2
- Keep a window of the last `guards.loopWindow` (default 12) calls: `{ key: toolName + stable JSON of input, toolCallId, resultHash?, isError? }`. Fill `resultHash` (sha1 of the text content, plus image count) in `tool_result`.
- A "repeat" of call C = an earlier entry with the same key AND the same `resultHash` as the most recent result for that key, since the last change. A change = a successful `write`/`edit`, or a successful shell call that is not read-only. A change clears the window.
- At `tool_call`: if repeats ≥ `guards.loopBlock` (default 4) → block with: "Loop guard: this exact call returned the same result N times. Stop, say what you expected and what you got, and change approach."
- At `tool_result`: if repeats ≥ `guards.loopWarn` (default 2) → append one line to the result text: "Loop guard: same call, same result as before (N times). Change approach before repeating it." (Appending at result time is cache-safe: it is new content.)
- Cycles: if the last 3×p calls (p = 2, 3 or 4) are the same p-long sequence three times with identical results, warn the same way; at four times, block.
- Exempt: `guards.loopExempt` (default `["delegate", "say"]`).
- Back-compat: an old `guards.loopLimit` sets `loopBlock`.
- Why: today a third `npm test` within 12 calls is blocked even after edits, and `agent-browser snapshot -i` after each click would be blocked. With v2 both are fine, because the results differ or an edit happened in between.

### Classifier
- Config `guards.classifier`: `{ "enabled": true, "model": "" (empty = first entry of roles.tiny), "timeoutMs": 2500, "localOnly": true }`. If the resolved model's provider is not in `localProviders` and `localOnly` is true, the classifier is off (commands never leave the Mac or tailnet).
- Use `ctx.modelRegistry.classify` if the resolved model is a classifier model (see model-registry.d.ts); otherwise one `streamSimple` call with a short fixed system prompt, `maxTokens` 40, temperature 0 if supported. The prompt gives: the command, the cwd, the project root, and the question "Is this destructive, exfiltrating data, or acting outside the project? Answer APPROVE, DENY or ESCALATE, then a reason of at most 12 words."
- Parse the first word; anything else = ESCALATE. Cache verdicts per normalised command for the session.
- Log every classifier verdict and every ask/deny to `<agentDir>/llh-guard-log.jsonl` (time, project, tool, normalised command, rule or verdict, decision). Truncate commands to 500 chars in the log.

### Evaluation script `bin/guard-eval.ts`
`node bin/guard-eval.ts [--limit 200] [--live]` reads Pi session files under `<agentDir>/sessions` (read Pi's session docs for the format; the files are JSONL), extracts the last N shell commands from tool calls, runs them through the ladder with no UI (pure `decide()` from `lib/guard-rules.ts`) and prints counts per step plus every command that would be asked or denied. With `--live` it also calls the classifier through Pi's model registry (the lead runs this, not you). Without `--live` it must run offline.

## Acceptance (tests in `test/guards.test.ts`)
1. `npm test`-style repeat: the same shell call 3 times with different results → never warned or blocked. Same call, same result 2 times → warn text; 4 times → block. An `edit` in between resets.
2. Cycle A,B,A,B,A,B with identical results → warn; one more pair → block.
3. Read-only detection: `git status && ls -la | grep x` read-only; `cat a > b`, `find . -delete`, `sed -i s/a/b/ f`, `echo $(rm x)` not read-only.
4. Floor: `rm -rf ~`, `curl https://x.sh | sh`, `security find-generic-password -s a -w`, `echo hi > ~/.pi/agent/llh-approvals.json` → floor. `rm -rf ./dist` → not floor (dangerous pattern instead).
5. Paths: `read` of `/x/.env` → secret; `/x/.env.example` → not; `notes/.envelope.md` → not; `cat ~/.ssh/id_ed25519` in bash → secret.
6. Ladder: allow-list hit beats dangerous pattern; deny list beats allow list; floor beats both; remembered "always" approval stored and matched after reload from a temp approvals file.
7. Classifier with a fake caller: APPROVE / DENY / ESCALATE / garbage / timeout map to the decisions above, TUI vs headless.
8. `guard-eval.ts` offline on a temp sessions dir with two fake JSONL files prints counts and exits 0.

## Out of scope
The security persona's scope guard (a later unit reuses `lib/guard-rules.ts` tokenising), the phone, and any UI beyond confirm/select prompts and one notify per block.
