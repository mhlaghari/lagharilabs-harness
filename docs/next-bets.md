# Next bets (scoped 2026-11-25, not built)

Four features Hamza picked after the Pi community scan (24 Nov 2026). Each reuses something already built. Effort: S < 1 day, M 1–3 days, L > 3 days.

## 1. Local guard on the DGX or Mac (M)

**Goal:** a local model judges risky tool calls in milliseconds: allow, ask or deny. Nobody in the Pi community has done this well.

- **Model:** a llama.cpp "decision model" (Julia-1 144M at about 3 ms, Kev-4B at about 12 ms). Pi lists them as classifiers, and extensions call them through `ctx.modelRegistry.classify()`. The 144M model can run on the Mac with no heat. The DGX is an option for Kev-4B.
- **Where:** extend `guards.ts`. Today it has static rules: protected paths, a loop guard and confirmation for destructive shell commands. Add a `tool_call` gate that asks the classifier "is this command destructive, exfiltrating, or outside the project?".
- **Reuse:** the allow/deny/ask gate in Lagents (`gate.py`), and the dalal-desk rule that agents cannot write the policy file (risk-as-code).
- **Open:** pick the model (test on 50 real commands from the session logs); decide where "ask" shows (inline confirm or a chip plus a key).
- **Risk:** false "allow" on a destructive command. Keep the static rules as a floor the classifier cannot override.

## 2. `/duel` DGX vs Codex (M)

**Goal:** one task runs on two workers in separate git worktrees, then a scoreboard shows the results and you pick the winner. This turns the 19 Nov "opencode-dgx in parallel with Codex" comparison into a command.

- **Flow:** `/duel <spec>` → `git worktree add` ×2 → `stunt exec` with `STUNTMAN_WORKER=opencode` (DGX) and `codex` in parallel → for each worker: verify commands pass or fail, diff size, files, time and tokens → a scoreboard card (brand chips) → `/duel pick a|b` merges the winner and removes both worktrees.
- **Reuse:** `delegate.ts` (runStunt, job tracking), `verify.ts` commands, and the Stuntman Floor for live status.
- **Open:** which pairs to offer (DGX vs Codex by default; any two Stuntman workers); whether the review model scores the diffs or only you do.
- **Risk:** cost of two runs. Show tokens per side; the DGX side is free.

## 3. Phone control (M–L)

**Goal:** hand a running session to the phone and back, and approve or steer while away.

- **Options:** TelePi (`/handoff` to Telegram, local voice-note transcription; messages pass through Telegram's servers) or remote-pi (QR pairing, relay you can host yourself). A better fit for the house rules: reuse the **Lagents phone app**, which is already the remote for bots on this Mac over a private link (Tailscale).
- **Pieces:** an RPC bridge (`pi --mode rpc`), a small Lagents "Pi session" screen (last message, the Vexel state, approve, reply), and push on "needs you" (reuse `notify.ts` events).
- **Open:** Telegram vs Lagents app (privacy against effort); what may be approved from the phone.
- **Risk:** remote approval of destructive steps. Phone gets ask/reply only; destructive steps still need the Mac.

## 4. Hands-free voice loop (L)

**Goal:** talk to the agent, hear replies, interrupt it. Hamza dictates already, so this closes the loop.

- **Pieces:** push-to-talk or a wake word → local Whisper → `names.ts` fixes → prompt; replies → local TTS. The companion shows listening and speaking states; speaking stops on a key or on new speech.
- **Reuse:** the voice server in `laghari-vexel` (MLX, single-threaded on purpose), the voice-clone Qwen3-TTS work (short reference audio renders names better), and Adversaria's ASR stack.
- **Open:** which voice (the films need a better recording first, see memory); read whole replies or only summaries.
- **Risk:** heat. Whisper and TTS on the Mac while a local model runs. Prefer the DGX for the LLM, as the harness now does.

## Suggested order
1 (guard) → 2 (duel) → 4 (voice) → 3 (phone). The guard makes the others safer; duel is mostly existing parts.

## Round 2 candidates (25 Nov 2026, after the DGX 408)

Found by a defaults check (what opencode, DSH and Claude Code do by default) and a scan of the 750 `pi-package` npm packages by downloads. Effort: S < 1 day, M 1–3 days.

| # | Item | Why | Effort |
|---|---|---|---|
| 1 | Modules and profiles | `docs/modules-and-profiles.md`. 57 KB fixed per request today; `lean` target < 15 KB | M |
| 2 | DGX image cap | `models.json` `images.resize` (`maxBytes` default is 4.5 MB): screenshots shrink when read. No code | S |
| 3 | Keep the DGX cache warm | Pi warms only when it saves ≥ $0.05, and the DGX is free, so it never warms. Declare `promptCache` + a `cache_warming_decision` override; one warm-up call at start | S |
| 4 | Link and request meter | Companion shows request KB, cache-hit %, DGX link (direct/relay + ms); suggest `lean` on a relay. Would have shown the 408 cause at once | S |
| 5 | pi-lens | LSP, linters, formatters, type checks after edits (opencode has LSP by default; LLH has none). Starts language servers: watch heat | S–M |
| 6 | Ask-user tool | `@juicesharp/rpiv-ask-user-question`: structured questions instead of guesses (Claude Code AskUserQuestion, opencode `question`) | S |
| 7 | context-mode | Keeps big tool output out of context (local sandbox + SQLite index). Local, no telemetry. Overlaps codemode: evaluate | M |
| 8 | pi-deltabox | Every file change reviewable, commit or abort. Compare with checkpoint.ts | M |
| 9 | Housekeeping | Vault auto-recall `NODE …` dump; companion face closer to the real Vexel | S |

Checked and skipped: Po (alpha, BSL, would replace LLH; design borrowed), billion-context (works as a proxy in front of the model; download count looks inflated; not checked further), pi-condense / pi-context-prune (LLM summaries of all tool output; prune covers images), pi-sleep-agent (vault nightly job covers it), pi-farm (Lagents covers it), pi-usage (DGX has no limits).

### Round 2 outcome (25 Nov 2026)

Built or installed: 1 modules and profiles, 2 DGX image cap (3.1 MB PNG → 227 KB JPEG), 3 warm-up at start (first reply 9–11 s → 3 s), 4 link and request meter, 5 pi-lens (6 browse tools off), 6 ask-user tool. Rejected after evaluation: 7 context-mode (+8 KB per request; DeepSeek often filters output itself; breaks codemode reads; its shell bypasses guards) and 8 pi-deltabox (bash changes escape review; quitting reverts uncommitted work; weaker tools; breaks pi-lens). Open: 9 housekeeping; a small LLH `tool_result` trimmer for huge text output (context-mode eval's suggestion); `/rewind` leaves new untracked files (`git stash create` skips them).
