---
description: Stuntman handoff — resume this project from HANDOFF.md and STATUS.md
---

Execute the Stuntman handoff: resume this project from its memory docs.

1. Read, in order, only what the next step needs: `HANDOFF.md` (the baton: what changed, the next step, gotchas), `STATUS.md` (the board), `SPEC.md` (the contract; build to it), `STRATEGY.md` (the honest why), `README.md`. Skip what is absent. If `HANDOFF.md` and `STATUS.md` do not exist, say the project is not scaffolded, suggest `/scaffold`, and stop.
2. If `~/Documents/Documents/MyProjects/laghari-vault/wiki/projects/<this folder's name>.md` exists, compare its `updated:` date with `git log -1 --format=%cs`; mention it if it is more than 7 days behind.
3. Give a short read-back: where the project stands and the next step you picked up. Point out anything stale or contradictory between the docs and the code; trust the working tree over the docs.
4. Continue from that next step unless I redirect you.
5. Before you stop, update `HANDOFF.md` (a dated snapshot under 80 lines: what changed, verified, next step, gotchas), `STATUS.md` (Built / In progress / Planned / Blockers, under 120 lines) and `README.md` if the project's surface changed. Never commit without my say-so.

$@
