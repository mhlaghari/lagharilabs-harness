# U2 — Shadow-git checkpoints: a /rewind that always works

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
`/rewind` must restore the project's files exactly as they were before a chosen prompt: edited files back, deleted files back, and files created since then removed. It must work in a clean git tree, in a dirty one, in a repo with no commits, and outside git. It must never touch the project's own `.git` (index, stash, refs, HEAD, config).

## Why (verified on 25 Nov)
Today `extensions/checkpoint.ts` uses `git stash create`. On a clean tree that returns nothing, so no checkpoint exists. `git stash apply` fails when later edits touched the same file. New untracked files are never removed. Outside git there is nothing.

## Read
- `extensions/checkpoint.ts` (today's `/checkpoints`, `/rewind`, `session_before_fork` restore, entries per turn).
- `docs/pi-reference/examples/git-checkpoint.ts`, `docs/pi-reference/types.d.ts` (`before_agent_start`, `session_before_fork`, `pi.exec`, `pi.appendEntry`, `ctx.sessionManager`).
- Background: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/reports/hermes.md` item 2 and `gap-scan.md` item 1.

## You own
- `extensions/checkpoint.ts`
- `lib/shadow-git.ts` (all git plumbing; pure apart from running git through an injected exec function)
- `test/checkpoint.test.ts`

## Design (decided)
- **Shadow repo per project.** Project root = `git rev-parse --show-toplevel` if inside a work tree, else cwd. Shadow dir = `<agentDir>/llh-checkpoints/<first 16 hex of sha1(realpath(root))>/`, created with `git init --bare` the first time. Every shadow git call runs with env `GIT_DIR=<shadow>`, `GIT_WORK_TREE=<root>`, `GIT_INDEX_FILE=<shadow>/llh-index`, plus `-c core.autocrlf=false -c core.quotepath=off`. Never run a git command without those three variables set, so the project's `.git` cannot be hit by mistake. Write `<shadow>/info/exclude` with default excludes: `node_modules/`, `.venv/`, `venv/`, `__pycache__/`, `dist/`, `build/`, `.next/`, `target/`, `.DS_Store`, `*.log`. The project's own `.gitignore` files still apply, because git reads them from the work tree.
- **Snapshot** = `git add -A` (into the shadow index), `git write-tree`, then `git commit-tree <tree>` with parent = the previous checkpoint commit (fixed identity via `-c user.name=llh -c user.email=llh@localhost`), then `git update-ref refs/llh/<sessionId> <commit>`. If the tree equals the previous checkpoint's tree, reuse the previous commit (no new entry).
- **When:** at `before_agent_start` (once per prompt you send), before the model can change anything. Record a session entry (`pi.appendEntry("harness-checkpoint", { commit, tree, at, prompt: first 80 chars })`) so `/checkpoints` and `/rewind` survive a resume. Keep the `session_before_fork` restore, on the new mechanism.
- **Limits:** before the first snapshot in a session, count files (`git ls-files -co --exclude-standard` in the shadow env). If above `checkpoint.maxFiles` (default 20000), or if a snapshot takes longer than `checkpoint.timeoutMs` (default 10000), turn checkpoints off for the session with one notification saying why. Skip files larger than `checkpoint.maxFileBytes` (default 20 MB) by adding them to a per-snapshot exclude, and say so in `/checkpoints`.
- **Restore** to checkpoint T:
  1. Snapshot the current state first (checkpoint "before rewind"), so a rewind can itself be undone with `/rewind`.
  2. Files to delete = paths in the current snapshot that are not in T (`git diff --name-only --diff-filter=A T current`). Delete only those, then remove empty directories they leave.
  3. `git read-tree T` into the shadow index, then `git checkout-index -a -f` (shadow env) to write T's files into the work tree.
  4. Never delete ignored or excluded files (they were never in a snapshot).
- **Commands:** `/checkpoints` lists this session's checkpoints (newest first: number, time, prompt). `/rewind` with no argument opens `ctx.ui.select` over them, then a confirm that shows counts ("3 files restored, 2 files deleted"); `/rewind <n>` skips the select. Headless: commands still work without prompts only with an explicit `<n>`.
- **Cleanup:** at `session_start`, delete shadow refs (and run `git gc --prune=now --quiet` in the shadow repo) for sessions older than `checkpoint.keepDays` (default 14). Never delete a shadow repo of another project while it is in use.

## Acceptance (tests in `test/checkpoint.test.ts`, temp dirs only)
1. Non-git dir: files a, b, dir/c. Snapshot. Edit a, delete b, create d and dir2/e. Restore → a, b, dir/c exactly as before, d and dir2 gone.
2. Clean git repo with one commit: snapshot works (today it does not), restore works. The project's `git status --porcelain`, `git stash list`, `git rev-parse HEAD` and the `.git/index` mtime are unchanged by snapshot and restore.
3. Repo with no commits and untracked files: works.
4. Ignored file (`.gitignore` has `secret.txt`) and an excluded `node_modules/x`: never snapshotted, never deleted by a restore.
5. Undo: restore to T, then restore to the "before rewind" checkpoint → back to the later state.
6. Unchanged tree → no duplicate checkpoint.
7. A file over `maxFileBytes` is skipped and reported.
8. `maxFiles` exceeded → snapshot refuses with a clear reason.

## Out of scope
Conversation rewind (Pi's own `/tree` and fork handle the messages). The shadow repo is never pushed anywhere.
