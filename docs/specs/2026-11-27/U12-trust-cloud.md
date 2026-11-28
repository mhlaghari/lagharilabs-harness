# U12 — Project trust for config, and a session-only /cloud

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
1. A checked-out project can no longer give itself powers through `.pi/harness.json` unless the owner trusts that project in Pi.
2. `/cloud on` lasts for the current session only, unless the owner asks for it to stick.

Source: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/astra/ideas-out.md` item 1 and simplification 4.

## Read
- `lib/config.ts` (layers: profile patch → global `~/.pi/agent/harness.json` → project `<cwd>/.pi/harness.json` → `LLH_PATCH`), every caller of `section()`/`topValue()` (grep `extensions/`), `extensions/roles.ts` (`cloud`, `localProviders`, the `/cloud` command and where it writes), `extensions/verify.ts` (runs `verify.commands` from config: a project file can make it run any shell command), `extensions/delegate.ts` (`stuntman.worker`).
- `docs/pi-reference/types.d.ts`: `ctx.isProjectTrusted()` and how Pi defines trust (read Pi's docs for "trust" under `/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/docs/`).

## You own
- `lib/config.ts`, `extensions/roles.ts`, and the minimal call-site changes in other extensions that are needed to pass trust into `section()`/`topValue()` (only the call lines; list each in your reply)
- `test/config.test.ts`, `test/roles.test.ts` (move any pure roles logic you test into `lib/roles.ts`, which you also own)

## Design (decided)
- `section(cwd, key, opts?)` and `topValue(cwd, key, opts?)` take an optional `{ trusted?: boolean }`. When `trusted` is false, the project layer is skipped. When it is undefined (callers without a ctx), keep today's behaviour but ALSO skip the project layer for the sensitive keys below. Prefer passing `ctx.isProjectTrusted()` from every call site that has a ctx.
- **Sensitive keys are never taken from the project layer, trusted or not:** `cloud`, `localProviders`, `roles` (which models and providers exist), `guards` (the safety floor), `phone`, `stuntman.worker`. A project may still set `verify.commands`, but only when trusted; untrusted → ignored with one notice per session ("Project .pi/harness.json ignored: project not trusted in Pi").
- `layers(cwd)` output (used by `llh --explain`) marks the project layer as `used`, `ignored (untrusted)` or `partly ignored (sensitive keys)`.
- **/cloud:** `/cloud on` and `/cloud off` change the session only (in memory) and show the chip as today. `/cloud on --save` and `/cloud off --save` also write the global `~/.pi/agent/harness.json` as today. The `--cloud` startup flag stays session-only. `/cloud status` says whether the current state is saved or session-only.

## Acceptance
1. Untrusted: project `verify.commands` ignored; trusted: used.
2. `cloud: true`, `localProviders`, `roles` and `guards` in a project file never apply, trusted or not.
3. Profile patch and `LLH_PATCH` still apply in order; global still applies.
4. `layers()` labels.
5. `/cloud on` does not touch the global file (temp agent dir); `--save` does; a new session starts with the saved value.

## Lead will add
README notes. Nothing new in `modules.json`.
