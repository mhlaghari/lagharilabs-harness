# U7 — Skill learning with an approval gate

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
After a hard task, LLH can turn the lesson into a reusable skill. Nothing is saved without the owner's approval. Skills nobody uses get archived.

## Read
- `extensions/vault.ts` (its do-not-capture rules: reuse them), `extensions/persona.ts` (pattern: extract fenced blocks from the last reply at `agent_before_settle`), `lib/voice-check.ts` (`extractDrafts`), `lib/names.ts`.
- Pi skills docs: `docs/pi-reference/docs/skills.md` (frontmatter, where skills are discovered). Check in the installed Pi source whether `<agentDir>/skills/` is still discovered when LLH starts Pi with `-ne` (no extension discovery); report what you find. If it is not discovered, say so; the lead will add a `--skill` path in the launcher.
- `docs/pi-reference/types.d.ts`: `pi.sendUserMessage`, `agent_before_settle`, `agent_settled`, `message_end`, `tool_result`, `ctx.ui.select`, `ctx.ui.editor`.
- Background: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/reports/hermes.md` item 6.

## You own
- `extensions/learn.ts`, `lib/learn.ts`, `test/learn.test.ts`

## Design (decided)
- **`/learn [hint]`** (TUI only): sends one user message (fixed text in `lib/learn.ts`) asking the model to write ONE skill from this session's hard-won lesson, in a fenced block that opens with ```skill, with YAML frontmatter `name` (kebab-case, at most 40 chars) and `description` (at most 200 chars, starts with "Use when"), then a body of at most 120 lines: when it applies, the steps, the gotcha, how to verify. If there is no lesson worth keeping, the model replies `NO_SKILL`. The hint, if given, is appended.
- **Gate** at `agent_before_settle` after a `/learn` prompt: extract the block, validate (frontmatter, lengths, name not already used by an approved skill unless the owner chooses "Replace"), and run the safety checks:
  - no secrets: API-key shapes (`sk-`, `ghp_`, `xox`, AWS keys, long hex/base64 tokens), private keys, passwords in URLs;
  - no e-mail addresses, phone numbers or IP addresses other than loopback and `100.x` tailnet examples written as placeholders;
  - names from `learn.privateNames` (config, default `[]`) and the vault's do-not-capture rules;
  - no absolute paths under the owner's home (write `~/…` instead).
  On failure: send the issues back once (like persona.ts: one retry per `/learn`), then give up with a notice.
- **Stage** a valid skill to `<agentDir>/llh-skills-staging/<name>/SKILL.md`, then show it (`ctx.ui.editor` with the text, so the owner can edit) and `ctx.ui.select`: `Approve` / `Discard`. Approve moves it to `<agentDir>/skills/llh-learned/<name>/SKILL.md` and records `{name, created, source session id}` in `<agentDir>/llh-skill-usage.json`. Discard deletes the staging dir.
- **Suggest, do not nag:** at `agent_settled` in the TUI, if the run had at least 8 tool calls and at least one failed tool result followed by later success, set one status chip `💡 /learn` that clears on the next `input`. No notification, no automatic `/learn`.
- **Usage:** in `tool_result`, a successful `read` of a file under `skills/llh-learned/` increments that skill's `uses` and `lastUsed`.
- **`/learn stale [days]`** (default 30): lists learned skills not used in that many days (or never), then `ctx.ui.select` to archive one or all to `<agentDir>/llh-skills-archive/`. `/learn list` shows all learned skills with uses and last use.
- Never commit, never write outside `<agentDir>` paths above.

## Acceptance (tests in `test/learn.test.ts`, temp agent dir, fake UI)
1. Extraction and validation: valid block passes; bad name, long description, description not starting with "Use when", body over 120 lines fail with specific reasons; `NO_SKILL` handled.
2. Safety: each secret shape, an e-mail, a home path and a private name are caught; tailnet placeholder text is not.
3. Stage → approve moves the file and records usage metadata; discard deletes.
4. Usage counting from a fake `read` result path; stale listing by date; archive moves files.
5. Suggestion rule: fires on 8+ calls with fail-then-success, not otherwise.

## Lead will add
`learn` module in `modules.json` (bundle `memory`), README row, and the launcher `--skill` path if discovery is off under `-ne`.
