# Modules and profiles (built 25 Nov 2026, v0.4.0)

Goal: make LLH modular the way DSH is. A profile is an ordered list of bundles; a bundle is a list of modules; config is composed in layers you can inspect before a run.

## Why

Measured 25 Nov on the DGX (`before_provider_request` payload):

| Setup | Fixed bytes per request | Tools | Tool definitions | System prompt |
|---|---|---|---|---|
| `llh` today (everything) | 57 KB | 30 | 37 KB | 16 KB |
| bare `pi` | 7.7 KB | 7 | 5 KB | 2.4 KB |

Largest tool groups: pi-goal-x 7.0 KB (7 tools), interactive-shell 6.0 KB, pi-web-access 4.8 KB, pi-subagents 4.4 KB, rpiv-todo 3.1 KB, plan mode 2.2 KB, codemode 1.6 KB, delegate 1.3 KB, agent-ste 1.0 KB. Every request pays this, and a cold DGX cache re-reads it (the 18 s first reply). Most tasks need a third of it.

## Model (from DSH and Po)

- **DSH:** profile = `package.json` `dsh.profile.bundles` (ordered) + the profile's `cordis.patch.yml` + home `cordis.patch.yml` + `--patch` overlays. `--dump-config` shows the composed tree. `dsh web`, `dsh headless "task"`.
- **Po** (Pi-based, alpha, BSL; we borrow the design, not the code): presets choose base layers, major modes are ordered layer lists, profiles add a persona and env, `po --explain` shows a selection before a run.

## LLH design

```
llh <profile> [pi args]
  │
  ├─ profiles.json (shipped) ← ~/.pi/agent/llh-profiles.json (same name replaces)
  │     profile = ordered bundles + patch + flags (ui on/off)
  │
  ├─ bundles → modules (modules.json catalog)
  │     module = LLH extension file | installed package | Pi builtin
  │
  ├─ config layers (later wins):
  │     module defaults → profile patch → ~/.pi/agent/harness.json → .pi/harness.json → --patch file
  │
  └─ exec: pi -ne -e <module> -e <module> … [-e builtin:mcp -e builtin:codemode] [args]
        env LLH_PROFILE=<name>, LLH_PATCH=<file>
```

Verified 25 Nov: `pi -ne` turns discovery off, and `-e <installed package dir>` loads a package through its own manifest (`-e ~/.pi/agent/npm/node_modules/pi-web-access` added `web_search`, `fetch_content`, …).

### Bundles

| Bundle | Modules |
|---|---|
| core | guards, roles, prune, checkpoint, verify, handoff, notify (+ Pi built-in tools) |
| look | brand, companion |
| memory | vault, names |
| workers | delegate, pi-subagents |
| web | pi-web-access |
| browser | builtin mcp + codemode (Playwright) |
| planning | pi-plan-mode, rpiv-todo, plannotator |
| goals | pi-goal-x |
| shell | pi-interactive-shell |
| writing | agent-ste |
| extras | pi-btw, pi-context-view, pi-prefix-cache-compaction |

### Profiles

| Profile | Bundles | For |
|---|---|---|
| full | all | today's `llh` |
| code | core, look, memory, workers, planning, web | everyday coding (proposed default) |
| lean | core, look, memory | slow link (Tailscale relay), quick questions |
| research | core, look, memory, web, browser, workers | reading the web, browsing |
| worker | core (no UI modules) | `-p` runs, subagents, Stuntman, `/duel` |

### Commands

- `llh` (default profile), `llh lean`, `llh research`, … (first argument, like `dsh web`).
- `llh --explain [profile]`: modules, tools, fixed bytes per request, composed harness config. No model call.
- `llh --patch file.json`: one-run overlay.
- `/profile` in the TUI: active profile and modules. Switching = restart with `-c` (Pi cannot unload an extension).
- A status chip with the profile name.

### Code changes

1. `modules.json` + `profiles.json` in the repo; `bin/llh` composes and execs.
2. `lib/config.ts`: one layered loader. Replaces the copied loaders in guards, verify, companion, names, prune and others; each extension still owns one key.
3. `llh --explain` and `/profile`.
4. `bin/load-test.sh` also boots each profile once.

### Checked before building

- Package skills, prompts and themes with `-ne`: does Pi still load them from `settings.json` packages, or must the launcher pass `--skill`?
- `pi` without `llh` keeps working from `settings.json` as today.
- Measure fixed bytes per profile with the payload logger; target `lean` under 15 KB.

Effort: M (1–2 days).

## Results (25 Nov 2026, DGX)

- Fixed bytes per request: `full` 58 KB (32 tools), `code` 35 KB (21), `lean` 10 KB (7), bare pi 7.7 KB. Per-module costs in `docs/module-costs.json` (`bin/measure-modules.ts`).
- `-ne` drops package extensions but not package skills, so `settings.json` sets `"skills": []` for pi-btw, pi-subagents, pi-interactive-shell and pi-lens; `-e <package dir>` loads a package's skills with it. Your own skills (`~/.agents/skills`) and project skills (trust-gated) are discovered as before.
- Config layers verified with a probe extension: profile patch < global < project < `--patch`.
- `bin/load-test.sh` boots every profile through the launcher.
- `warm.ts`: first request 0% → 78% cached (8,192 of 10,535 tokens; the DGX caches whole 2,048-token blocks, so that is the most possible); first reply 9.2–11.2 s → 3.1 s. The warm-up must send tools in `pi.getActiveTools()` order; `getAllTools()` order put one tool elsewhere and cut the hit to 58%.
- Between runs no warming is needed: after 10.5 idle minutes the next request still read 10,240 tokens from the DGX cache (it evicts by memory, not by a timer). Pi's own idle warmer skips $0 models ("cache economics unavailable"), so the planned `cache_warming_decision` override and `promptCache` were removed.

## Personas (25 Nov 2026)

A profile may set `"persona": "personas/<name>"`. `personas/<name>/persona.json` names a `soul` file and `context` files (bin/llh appends them with `--append-system-prompt`, so they are part of the startup prompt and the warm-up matches), plus rules the `persona` module enforces in code: `blockReads` (regexes for `read` paths and `bash` commands) and `voiceCheck` (lib/voice-check.ts on ```draft blocks, one fix round per prompt). First persona: marketing.
