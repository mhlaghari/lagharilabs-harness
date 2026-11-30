# STATUS — Laghari Labs Harness

## Board
| Item | State |
|---|---|
| Research (Pi ecosystem, feature list) | done — `research/00-LAGHARI-LABS-HARNESS-FEATURE-LIST.md` |
| Package scaffold (package.json, tsconfig, load-test, docs/pi-reference) | done |
| roles.ts (roles + /cloud) | built by worker; startup-policy fix applied by the orchestrator after the worker stalled |
| delegate.ts (native Stuntman) | built by worker, e2e passed against OpenCode, review fix (feedback cap) |
| guards.ts / checkpoint.ts | built, reviewed |
| handoff.ts / vault.ts | built, reviewed, e2e passed |
| verify.ts / notify.ts | built, e2e passed, retry-reset bug fixed |
| brand.ts (LLH banner, title) + `llh` on PATH | done; v0.2.0 redesign 24 Nov: pixel Vexel tile, pixel wordmark, brand chips, ink/cream themes |
| Pi 1.6.0 upgrade | done 24 Nov (vault.ts, delegate.ts fixes; pi-reference re-vendored) |
| DGX DeepSeek as first worker | done 24 Nov (reachability fallback in roles.ts) |
| v0.3.0: companion, names, left-off card | done 25 Nov |
| prune.ts (old images out of requests; fixes DGX 408) | done 25 Nov, verified live on the DGX |
| v0.4.0: modules and profiles (`llh <profile>`), lib/config.ts layers | done 25 Nov, load-test 14 + 5 profiles |
| meter.ts, warm.ts, DGX image cap | done 25 Nov, live on the DGX (first reply 9–11 s → 3 s) |
| pi-lens, ask-user tool | installed 25 Nov; context-mode and pi-deltabox rejected |
| Community packages (btw, goal-x, plannotator, context-view) | installed 24 Nov, pinned |
| Next bets: local guard, /duel, voice loop, phone | built 27 Nov (classifier on the DGX, `/duel`, `/voice`, `/phone`); live phone/voice/duel tests pending |
| v0.5 (27 Nov): guards v2, shadow-git rewind, spill, titles, agent-browser, delegate contract + work copies, sessions search, /learn, video + security personas, trust, edit hints, /consult, /probe, skillbook, verify digest, harness-eval | built and merged; 173 tests, load 36/36, eval 4/4 |
| Claude via Claude Code (`pi-claude-bridge@0.13.1`, bundle `cloud`) | done 30 Nov, live on Haiku and Opus; not committed |
| ChatGPT via Pi `/login openai` | done 30 Nov, live on `gpt-6.2-astra` |
| `roles.ts`: cloud model can stay active with cloud off | open bug, found 30 Nov (see HANDOFF) |
| Local worker fallback `qwen3.6:35b-a3b-nvfp4` | broken: not in Ollama (found 30 Nov, not fixed) |
| Installed into Pi (`pi install ./`, `~/.pi/agent/harness.json`, `models.json`) | done |
| Tier 0 community packages | not installed — run `bin/install-tier0.sh` after reading it |
| Codex as Stuntman worker | works again 27 Nov (Stuntman 0.14.0, codex 0.172) |
| Antigravity worker | works again 27 Nov (READY with Bright Data still enabled) |

## Next
Owner to-do and a short summary of v0.5: `TODO.md` (local only, not in git).

1. Fix `roles.ts` so cloud-off blocks every cloud request; skip vault auto-recall on cloud models. Owner decides on the Ollama fallback and on committing the 30 Nov edits.
2. Use it for a day (`llh`), note friction. Live-test `/duel`, `/phone` (after `tailscale serve`), `/voice`, `llh video`, `llh security` (pull images first).
3. Install Tier 0 packages selectively.
4. Tier 2: Floor integration, council, hybrid memory.
