# U6 — Session search: find what was done in earlier sessions

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
The model and the owner can search all earlier Pi sessions on this Mac by text, list recent sessions, and read one session's prompts and answers. Local only, no LLM in the loop, no new dependency (`node:sqlite` with FTS5).

## Read
- Pi session format: `/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/docs/` (find the session/JSONL docs) and a few real files under `~/.pi/agent/sessions/` (read only, to match the format; do not copy their contents into tests or code).
- `docs/pi-reference/types.d.ts`: `pi.registerTool`, `pi.registerCommand`, `ctx.sessionManager` (current session id and file), `getAgentDir`.
- Background: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/reports/hermes.md` item 5.

## You own
- `extensions/sessions.ts`, `lib/session-index.ts`, `test/sessions.test.ts`

## Design (decided)
- **Index** at `<agentDir>/llh-sessions.sqlite` (0600). Tables: `files(path, size, mtime, offset)`, `sessions(id, path, cwd, name, started, updated)`, and an FTS5 table `msgs(session_id, ts, role, text)` with `tokenize = "unicode61 remove_diacritics 2"`.
- Index user messages, assistant text, and tool-call names with a short argument preview (first 200 chars). Skip tool results, images and thinking. Cap each row at 4000 chars.
- **Incremental:** for each JSONL file, if size and mtime are unchanged, skip; if it only grew, read from the saved byte offset; if it shrank or was rewritten, re-index that file. Never index the current session.
- **When:** lazily, on the first search or command of a session (never in the factory, never at startup). Show nothing on screen while indexing unless it takes over 2 s, then one status chip "indexing sessions…" that clears when done.
- **Tool `session_search`** (one tool; keep its description under 300 characters): params `query?` (FTS5 text; quote it safely: build the MATCH string from words, never pass raw user syntax), `session?` (id or id prefix), `limit?` (default 8, max 25).
  - `query` → matching rows, newest first: session id (8 chars), date, project folder name, role, and a snippet (FTS5 `snippet()`, about 30 words).
  - `session` → that session's user prompts and the final assistant answer of each run (capped to 6000 chars total).
  - neither → the most recent sessions: id, date, project, name or first prompt (80 chars).
  - Output is plain text, at most 8 KB.
- **Command `/sessions [query]`:** same results in the TUI; with results, `ctx.ui.select` to pick one, then show its prompts. `/sessions reindex` rebuilds the index.
- Missing FTS5 support → the tool returns a clear error and the command says so; do not crash.

## Acceptance (tests on a temp agent dir with hand-made JSONL files in Pi's format)
1. Index two sessions; a query finds a word from a user message and one from assistant text; tool results are not indexed.
2. Append lines to one file; the second index run reads only the new bytes (check the offset) and finds the new text.
3. Rewrite a file smaller; it is re-indexed with no duplicate rows.
4. Current session excluded.
5. Query sanitising: input with quotes, `*`, `NEAR`, `-` and unbalanced parentheses does not throw.
6. `session` prefix lookup and the recent list.
7. Output caps hold.

## Lead will add
`sessions` module in `modules.json` (bundle `memory`), README row.
