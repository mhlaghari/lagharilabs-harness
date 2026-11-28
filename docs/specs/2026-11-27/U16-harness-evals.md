# U16 — Harness regression tests: catch a profile that boots but behaves worse

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
`bin/load-test.sh` checks that extensions load. Nothing checks what LLH actually sends to the model. Build an offline eval that runs real Pi with an LLH profile against a fake local model endpoint, captures every request, and asserts the properties the DGX depends on. Source: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/astra/ideas-out.md` item 4.

## Read
- `bin/llh.ts`, `bin/load-test.sh`, `bin/measure-modules.ts` (how it starts Pi per module with a logging setup and reads the first request), `lib/modules.ts`, `profiles.json`, `modules.json`, `extensions/warm.ts`, `extensions/prune.ts`, `extensions/vault.ts`.
- `~/.pi/agent/models.json` (read only: how the `dgx` provider is declared, OpenAI-compatible) and Pi's models docs `docs/pi-reference/docs/models.md`.

## You own
- `bin/harness-eval.ts`, `lib/fake-model.ts` (a tiny OpenAI-compatible chat-completions server on 127.0.0.1 with scripted replies, including tool calls and streamed SSE), `test/fixtures/harness-eval/**`, `test/harness-eval.test.ts`

## Design (decided)
- `node bin/harness-eval.ts [--profile code] [--case all|tool-order|prefix|image|privacy]` starts the fake server on a random port, writes a temp agent dir with a `models.json` that declares a provider `evaldgx` (same API style as `dgx`, pointing at the fake server, same model id and limits as the real dgx model), copies the owner's `settings.json` package list only if needed for the profile to load (read the real one; never modify it), then runs `bin/llh <profile> --provider evaldgx --model <id> --no-session -p <prompt>` with `PI_CODING_AGENT_DIR` set to the temp dir. The fake server records every request body.
- **Cases:**
  1. `tool-order`: the tool list in request 1 is identical (names and order) across two fresh runs of the same profile, and equals the order `warm.ts` would send (`pi.getActiveTools()` order).
  2. `prefix`: a scripted tool call (the fake model asks for `read` of a fixture file), then a final answer. Request 2's system prompt and tool block are byte-identical to request 1's, and request 1's messages are a byte-identical prefix of request 2's messages. Report the shared prefix length in bytes and in whole 2,048-token blocks (estimate tokens as bytes/4; say it is an estimate).
  3. `image`: the fake model asks to read a fixture PNG (3 MB) twice; assert the image in the request is at most the cap from models.json (`inputLimits.images.resize.maxBytes`) and that, after `prune.ts`'s keep count, older image blocks are replaced by its note.
  4. `privacy`: put a marker string into a temp vault file that `vault.ts` would recall (read `vault.ts` for how to point it at a temp vault through config) and assert the marker appears only in requests to the local fake provider, never in an outgoing request to a non-local provider (configure a second fake provider marked non-local and switch with `/cloud` off: the request must not happen).
- Output: one line per case, `PASS`/`FAIL` plus the numbers; exit code 1 on any failure. `--json` prints details.
- `test/harness-eval.test.ts` tests the fake server (scripted replies, SSE format, request capture) and the comparison helpers. Running the full eval needs `pi` and localhost; if the sandbox blocks binding localhost, make the test skip cleanly with a message, and say so in your reply.

## Lead will add
An `eval` script line in `package.json` and a README note. The lead runs the full eval.
