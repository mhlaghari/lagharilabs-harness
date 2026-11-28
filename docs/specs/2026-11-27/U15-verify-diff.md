# U15 — Verification tied to the actual diff

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
"Verified" must name the exact content that passed. Today `extensions/verify.ts` decides whether to verify from tool names and a shell regex; a worker can change files through `delegate` without setting the flag, and an old green result can outlive the code it described. Source: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/astra/ideas-out.md` item 7.

## Read
- `extensions/verify.ts` (config `verify.commands`, `maxRetries`, `timeoutSeconds`, `onlyIfFilesChanged`; feeds failures back and continues), `lib/shadow-git.ts` (the checkpoint shadow repo: it can produce a tree hash of the work tree cheaply; reuse its snapshot plumbing for a content digest instead of writing new git code), `extensions/checkpoint.ts`.
- `docs/pi-reference/types.d.ts`: `agent_start`, `agent_before_settle`, `pi.appendEntry`, `ctx.ui.setStatus`.

## You own
- `extensions/verify.ts`, `lib/verify-digest.ts`, `test/verify.test.ts`
- `lib/shadow-git.ts`: only an additive, exported helper if you need one (for example `treeHash()` that writes a tree without creating a checkpoint). Do not change existing behaviour; the checkpoint tests must still pass.

## Design (decided)
- At `agent_start`: record the digest of the work tree (shadow-git tree hash; if shadow git is unavailable for the project, fall back to sha1 over `git ls-files -co --exclude-standard` contents, capped at 20000 files; above that, fall back to today's tool-based detection).
- At `agent_before_settle`: digest again. Changed = digests differ (this catches edits made by delegates, scripts, or the owner). If changed (or `onlyIfFilesChanged` is false), run the commands as today. After they pass, digest a third time: if it differs from the pre-run digest, the commands themselves changed files (formatters): record that and report "verified after formatting" with the final digest.
- Record each verification: `pi.appendEntry("harness-verify", { digest, commands: [{ command, exitCode, ms }], ok, at })`.
- Status chip: `✓ verified <first 7 of digest>` (mint) or `✗ verify failed` (red). It becomes `· stale` (grey) as soon as the work tree digest no longer matches (check cheaply at `agent_start` and on `/verify`).
- `/verify` shows the last verified digest, the commands and exits, and whether the current tree still matches. `/verify run` runs the commands now.
- Keep the retry loop and its limits as they are.

## Acceptance (temp dirs, fake command runner)
1. A file changed by a fake "delegate" (written directly, no edit tool) triggers verification.
2. No change → no run (with `onlyIfFilesChanged`).
3. A command that rewrites a file → "verified after formatting" with the new digest.
4. Stale detection after a later edit.
5. Entries appended with digest and exits.
6. Checkpoint tests still pass.

## Lead will add
README row update. No new module (verify is in `core`).
