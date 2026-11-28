# U13 — Edit-failure hints, /consult, /probe

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

Three small extensions from `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/astra/ideas-out.md` items 5, 6 and 9. Build each as its own extension.

## Read
- `docs/pi-reference/types.d.ts`: `tool_result`, `isEditToolResult`, the edit tool's input shape (find the built-in edit tool definition in the installed Pi under `/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/dist` to see its parameters and its exact error texts for "not found" and "found more than once"), `ctx.ui.editor`, `ctx.ui.select`, `ctx.modelRegistry` (`complete`/`streamSimple`, `find`), `pi.sendUserMessage`, `pi.registerCommand`.
- `extensions/roles.ts` (`roles.review`, `roles.plan`, `cloud`, `localProviders`), `lib/config.ts`.

## You own
- `extensions/edit-hints.ts`, `lib/edit-hints.ts`
- `extensions/consult.ts`, `lib/consult.ts`
- `extensions/probe.ts`, `lib/probe.ts`
- `test/edit-hints.test.ts`, `test/consult.test.ts`, `test/probe.test.ts`

## A. edit-hints — useful edit failures
- In `tool_result`, when a built-in edit fails because the old text was not found: read the file, find the closest matching region (normalise whitespace; then a line-based fuzzy match: the window of lines with the highest similarity to the old text, using a simple ratio like longest common subsequence over tokens), and append at most 1 KB: "Closest current text (lines A–B):" plus those lines with line numbers. If the new text is already present exactly, say "This change already appears at lines A–B; do not apply it again." When the old text occurs more than once, list the line numbers of each occurrence (at most 5).
- If no region scores above 0.5 similarity, add nothing. Never modify the file. Only append to the failing result (cache-safe: new content).
- Tests: whitespace-only drift found; indentation drift found; already-applied detected; multiple occurrences listed; unrelated text adds nothing; 1 KB cap.

## B. /consult — one question to a strong model, with an exact disclosure
- `/consult [question]`: opens `ctx.ui.editor` prefilled with the question and, if the owner selected or pasted code, that text. The editor title names the destination model. Only the text in the editor is sent: no system prompt from the session, no tools, no history, no vault, no AGENTS.md.
- Destination: the first entry of `roles.review` whose provider is NOT local (the point is a second opinion from a strong cloud model); `consult.model` overrides. If the provider has no credentials (`ctx.modelRegistry` cannot resolve it or auth fails), say so and stop.
- Before sending: `ctx.ui.confirm` with "Send N characters to <provider/model>?" (`blockedKind: "permission"`). This works even when `/cloud` is off, because it is a one-off, owner-confirmed request; it never changes the session model or the cloud flag.
- Show the answer in the TUI (a widget or a notify-sized summary plus `ctx.ui.editor` read-only view), then `ctx.ui.select`: `Add to conversation` (sends it as a user message prefixed "A second opinion from <model>:"), or `Discard`.
- Log one line per consult to `<agentDir>/llh-consult-log.jsonl`: time, model, characters sent, characters received. Never log the text.
- Headless: the command refuses.
- Tests (fake registry and UI): disclosure text equals the editor text; local-only review roles → refuses; decline → nothing sent; answer added or discarded.

## C. /probe — one runtime observation from a failing test (Node/TypeScript first)
- `/probe <test command> -- <file>:<line> [expr1, expr2, …]`: run the test command once under Node's inspector (`NODE_OPTIONS=--inspect-brk=127.0.0.1:0` for node-based commands; detect the port from stderr's `Debugger listening on ws://…`), connect with the built-in `WebSocket` (Node 22+ has it) to the Chrome DevTools Protocol, set a breakpoint by URL regex and line, resume, and at the first hit capture: the call stack (at most 8 frames, file:line and function), and the values of the given expressions (or the local scope's own variables when none are given), each JSON-ish and capped, 2 KB total. Then resume to completion or kill after `probe.timeoutMs` (default 60000).
- Send the observation to the model with `pi.sendUserMessage` ("Runtime probe at file:line:" + the capture), or show it only, when `--show` is given.
- The child gets its own process group; kill it on completion, timeout, or `session_shutdown`. Inspector bound to 127.0.0.1 only.
- Non-Node commands: refuse with a short message (Python later).
- Tests: argument parsing; stderr port parsing; CDP message handling with a fake socket (paused event → evaluate calls → formatted capture); caps; timeout kills the group. One integration test may run a real tiny node script under the inspector if the sandbox allows localhost; skip it cleanly if not.

## Lead will add
Modules `edit-hints` (bundle `core`), `consult` (bundle `workers`), `probe` (bundle `lens`), README rows.
