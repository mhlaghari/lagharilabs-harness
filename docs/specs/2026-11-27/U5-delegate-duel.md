# U5 — Delegate v2: output contract, isolated worker copies, cancellation, and /duel

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
1. **Output contract:** every delegation ends with a machine-checked report. Bad reports get one retry.
2. **Isolation:** a delegation can run in a private copy of the project, so two workers never write the same files and the owner's git is never touched. The result is applied back only on request.
3. **Cancellation that reaches children:** cancelling or timing out a delegate stops the worker's whole process group, and LLH checks that it stopped.
4. **`/duel`:** one task, two workers (default: the DGX through opencode vs Codex), each in its own copy, then a scoreboard and `/duel pick a|b`.

## Read
- `extensions/delegate.ts` (runStunt/spawnStunt, job tracking, `/delegate`, `/stuntman`, the delegate tool), `extensions/verify.ts` (`verify.commands` config), `lib/brand-kit.ts`.
- Stuntman: `docs/pi-reference/stuntman/delegate-SKILL.md`, `docs/pi-reference/stuntman/stunt.sh`, and the installed current version `~/.claude/plugins/cache/stuntman/stuntman/0.14.0/bin/stunt` (read only; backends `STUNTMAN_WORKER=claude|opencode|codex|agy|muse`; find how the opencode backend picks the DGX model and how the result JSON looks).
- `docs/pi-reference/types.d.ts`: tool `execute` signature and its `AbortSignal`, `session_shutdown`, `ctx.ui.setWidget`/`notify`/`select`.
- Background: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/reports/hermes.md` items 7 and 8, `docs/next-bets.md` section 2, and `scratchpad/astra/ideas-out.md` item 8 (same folder as the reports, one level up: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/astra/ideas-out.md`).

## You own
- `extensions/delegate.ts`, `extensions/duel.ts`
- `lib/stunt.ts` (move the stunt resolve/spawn/parse code here so both extensions share it; add an env override `LLH_STUNT_BIN` so tests can use a fake)
- `lib/delegate-contract.ts`, `lib/workcopy.ts`
- `test/delegate.test.ts`, `test/workcopy.test.ts`, `test/duel.test.ts`

## Design (decided)

### 1. Output contract
- Delegate tool gains `kind: "implement" | "research"` (default `implement`). Keep the tool description short; the tool schema is in every request.
- LLH appends a contract to the worker spec. `implement`: the final reply must end with a fenced `json` block `{"summary": str, "files_changed": [str], "verification": [{"command": str, "exit_code": int}], "open_risks": [str]}`. `research`: `{"summary": str, "claims": [{"text": str, "url": str, "quote": str}]}`.
- `lib/delegate-contract.ts`: parse the LAST fenced json block, validate the shape (types, non-empty summary, at least one claim for research). For research, check each claim with an injected fetcher: http(s) only, 8 s timeout, follow redirects, the quote must appear in the page text (case and whitespace insensitive, HTML tags stripped). `delegate.checkUrls` (default true).
- On failure: one retry through the existing stunt resume path, with a message listing the exact problems. If it still fails, return the result with a first line `Contract failed: <reasons>`, so the lead model sees it.
- For `implement`, cross-check `files_changed` against the real changes (from the work copy, or `git status --porcelain` when not isolated). List differences; do not fail on them.

### 2. Isolated work copies (`isolate: true` on the tool; `/duel` always isolates)
- Never use `git worktree` or any command on the owner's repo: it may have no commits, uncommitted work, or hooks.
- Copy = `<agentDir>/llh-workcopies/<project hash>/<job id>/`. Files = `git ls-files -co --exclude-standard` when the project is a git work tree (read-only git calls only), else a walk with default excludes (`.git/`, `node_modules/`, `.venv/`, `dist/`, `build/`, `target/`, `.next/`). Symlink `node_modules` (and `.venv`) back to the original when present, so builds and tests work. Record a manifest: path → sha1 of the original content.
- Inside the copy, init a private git repo with a baseline commit (`-c user.name=llh -c user.email=llh@localhost`); that repo is LLH's, inside the copy only.
- Changes = `git status --porcelain` + `git diff --stat` in the copy against the baseline.
- **Apply** (`/delegate apply <job>`, `/duel pick`): for each changed path, check that the original file still has its manifest hash (or is still absent). Any mismatch = conflict: apply nothing, list the conflicts. Otherwise copy changed and new files over, delete deleted ones. Then remove the copy.
- **Discard** (`/delegate discard <job>`) removes the copy. A copy with no changes is removed when the job ends. `/delegate jobs` lists jobs and their copies. At `session_start`, copies older than 7 days are deleted (with a notice listing them).

### 3. Cancellation
- Spawn stunt with `detached: true` so it leads its own process group. On the tool's AbortSignal, a timeout, or `session_shutdown`: `process.kill(-pid, "SIGTERM")`, wait up to 5 s, then `SIGKILL` the group, then confirm with `process.kill(-pid, 0)` that it is gone. Report "stopped" or "could not confirm stop (pid N)".

### 4. `/duel`
- `/duel [workerA workerB] <task text | @path/to/spec.md>`. Default pair `opencode` (the DGX) vs `codex`; config `duel.pair`. Both run in parallel, isolated, `kind: implement`.
- When both finish (or fail): in each copy run `verify.commands` (from config; none → skip), with a per-command timeout from verify config. Scoreboard per side: worker, contract ok, verify pass/fail per command, files changed, lines added/removed, wall time, tokens and cost from stunt's result JSON when present. Show it as one widget (`ctx.ui.setWidget`) with brand chips, and append it to the session (`pi.appendEntry("llh-duel", …)`).
- `/duel pick a|b` applies that side (same apply as above) and discards the other. `/duel diff a|b` shows the diff stat and the first 200 lines of the diff. `/duel discard` removes both.
- The lead model is not asked to judge; the owner picks.

## Acceptance (fake stunt = a small script in a temp dir, set through `LLH_STUNT_BIN`)
1. Contract parse: valid implement and research reports pass; missing block, wrong types, empty summary fail with specific reasons.
2. URL check with a fake fetcher: quote found, quote missing, non-http URL, timeout.
3. One retry happens on failure, then `Contract failed:` is reported.
4. Work copy: create from a temp git repo with an uncommitted edit and an untracked file (both present in the copy), the owner's `.git` untouched (index mtime, HEAD, stash), node_modules symlinked; changes detected; apply copies new and changed files and deletes deleted ones; a conflict (original edited after the copy was made) blocks the apply.
5. Work copy from a non-git dir works.
6. Cancellation: a fake stunt that spawns a sleeping child; abort kills both (check the child pid is gone).
7. Duel with two fake workers: scoreboard data has both sides; pick applies one and removes both copies.

## Lead will add
`duel` module in `modules.json` (bundle `workers`), README rows.
