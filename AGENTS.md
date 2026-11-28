# Laghari Labs Harness — agent instructions

This repo is a Pi package (`extensions/`, `skills/`, `prompts/`, `themes/`). Read `README.md` first.

Rules for any agent working here:
- Extensions are single TypeScript files in `extensions/` (shared brand helpers live in `lib/`, which Pi does not load as extensions), ESM, tabs, double quotes, matching the official Pi examples in `docs/pi-reference/examples/` (vendored copies of the official Pi examples).
- Exact API: `docs/pi-reference/types.d.ts` (vendored from the installed Pi). Grep it; do not guess method names.
- Only `node:*` builtins and the host-provided packages (`@earendil-works/pi-*`, `typebox`). No new dependencies.
- Never start processes or timers in an extension factory; use `session_start`, commands, or tools.
- Config lives in `harness.json` and is read only through `lib/config.ts` (`section(cwd, key)`, `topValue(cwd, key)`). Layers, later wins: llh profile patch → `~/.pi/agent/harness.json` → `.pi/harness.json` → `llh --patch` file. Each extension owns one top-level key.
- A persona lives in `personas/<name>/` (`persona.json` + `SOUL.md`); rules that matter go in `persona.json` and are enforced by `extensions/persona.ts`, not left as instructions in the soul.
- A new extension or package must be added to `modules.json` and to a bundle, or `llh` will not load it. Re-run `node bin/measure-modules.ts` after adding one.
- Verification before claiming done: `npm run typecheck` and `bash bin/load-test.sh` must pass.
- Delegation rule: the strong model writes the spec and reviews the diff; a cheap worker writes the code (`delegate` tool / Stuntman). Review in a fresh context, not the one that implemented.
