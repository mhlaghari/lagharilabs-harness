# U9 — Security persona with a scope guard in code

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
`llh security` starts a defensive security reviewer for the owner's OWN systems: source audits first, then scanners against targets the owner listed. A scope guard in code decides which targets are allowed; the model cannot change it. No weaponised tooling, no third-party targets.

## Read
- `extensions/guards.ts` and `lib/guard-rules.ts` (shell tokenising, read-only detection, path tokens, floor; reuse them, do not copy them), `extensions/persona.ts`, `lib/persona-args.ts` and `personas/video/*` (persona fields `skills`, `pathPrepend`, `env`, `denyTools`, `blockReads`), `personas/marketing/*`, `extensions/roles.ts` (`localProviders`, cloud toggle).
- Research: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/reports/persona-skills.md` section 4 (picks, exclusions, guardrails 1–7, install plan).
- Cloned upstream repos (read only, pinned commits checked out): `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/repos/` → `cloudflare_security-audit-skill` (c1c8a8c, MIT), `trailofbits_skills` (149d7b2, CC-BY-SA-4.0: keep attribution and the licence file), `agamm_claude-code-owasp` (1ae29cb, MIT). Copy files; run nothing from them.
- `docs/pi-reference/types.d.ts`: `tool_call`, `before_provider_request`, `model_select`, `ctx.ui.confirm` with `blockedKind`.

## You own
- `extensions/scope.ts`, `lib/scope.ts`
- `personas/security/SOUL.md`, `personas/security/persona.json`
- `skills-sec/**` (vendored skills + `skills-sec/LOCK.json`)
- `bin/sec/*` (scanner wrappers)
- `test/scope.test.ts`

## Design (decided)

### Scope file
`<agentDir>/llh-scope.json` (already a protected path in guards.ts: the model cannot write it). The owner edits it by hand. Shape:
```json
{ "targets": [ { "id": "lab-web", "hosts": ["app.example.test"], "cidrs": ["100.64.0.0/10"], "repos": ["~/Projects/app"], "prod": false, "expires": "2026-12-31", "note": "my staging box" } ] }
```
Missing file = no network targets (source review of the current project is still allowed). An expired target counts as absent. `/scope` shows the targets (id, hosts, expiry, prod) and the file path; `/scope check <host|ip>` explains the decision.

### Scope guard (`extensions/scope.ts`), active only when `LLH_PERSONA_DIR` points at a persona with `"scope": true` in its persona.json
1. **Network tools in shell calls** (any tool with a `command` string; use guard-rules tokenising): `nmap`, `masscan`, `nuclei`, `ffuf`, `gobuster`, `feroxbuster`, `sqlmap`, `nikto`, `testssl.sh`/`testssl`, `sslscan`, `zap`/`zap.sh`/`zap-baseline.py`, `httpx` (ProjectDiscovery), `katana`, `wpscan`, `whatweb`, `curl`, `wget`, `nc`/`ncat`, `dig`/`nslookup` against a named server, plus `bin/sec/*` wrappers and `docker run` of a scanner image. Extract every host, URL, IP and CIDR argument. Each must match an unexpired scope target: host in `hosts` (exact or a listed `*.` suffix), or the IP inside one of its `cidrs`. Resolve host names (injected resolver, 3 s timeout) and check every resolved IP against the target's CIDRs, if it lists any. Any argument outside scope → block with the reason and the `/scope` hint. Loopback (`127.0.0.0/8`, `::1`, `localhost`) is in scope only if listed.
2. **Always blocked** in this persona: `hydra`, `medusa`, `john`, `hashcat`, `msfconsole`/`msfvenom`/metasploit, `responder`, `crackmapexec`/`netexec`, `sqlmap` with `--os-shell`, `--os-pwn`, `--file-write`, `--file-dest` or `--risk=3`, nmap scripts in the `exploit`, `dos`, `brute`, `intrusive` or `malware` categories (`--script` arguments; also `--script-args` brute), nuclei with tags or severities `dos`, `intrusive`, `fuzz` (`-tags`, `-itags`, `-etags` handling: only block when they are included), reverse-shell patterns (`/dev/tcp/`, `nc -e`, `ncat -e`, `bash -i >&`, `socat … exec:`, `mkfifo` + `nc`), and any listener (`nc -l`, `ncat -l`).
3. **Rate caps:** nmap must not use `-T5` or `--min-rate` above 300; ffuf/gobuster/feroxbuster/nuclei rate flags must be at most 50 requests/s, and if absent the guard blocks with "add `-rate 20`" (per tool's flag name). The wrappers in `bin/sec/` add safe defaults.
4. **Production:** a target with `"prod": true` needs an interactive confirm (`blockedKind: "permission"`) per command; headless runs may only run passive tools against prod (`testssl`, `sslscan`, `dig`, `curl -I`), everything else blocked.
5. **Append-only log** `<agentDir>/llh-scope-log.jsonl`: time, project, target id, normalised command, decision, reason. Open with `a` flag, never rewrite.
6. **Local only:** when the persona is active, block any model request to a provider outside `localProviders` (use `before_provider_request` or the model-select path, whichever the types allow cancelling or reverting; if neither can cancel, revert the model on `model_select` and notify), and deny the `delegate`, web search and fetch tools by name via persona `denyTools` (`delegate`, `web_search`, `fetch_content`, `web_fetch` and the `mcp` tool; check the actual tool names the `web` module registers by reading `~/.pi/agent/npm/node_modules/pi-web-access`).
7. **Findings gate:** the soul tells the model to write findings in a fenced block that opens with ```finding (JSON: `id`, `title`, `severity` in `critical|high|medium|low|info`, `target` (a scope id or `source`), `evidence` (command + output excerpt or file:line), `impact`, `fix`). At `agent_before_settle`, validate every finding block; invalid ones go back to the model once (like persona.ts's voice check).

### Scanner wrappers `bin/sec/`
Bash, `set -euo pipefail`, usage on `-h`. Each runs a pinned Docker image (`--rm`, `--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--pids-limit 256`, `--memory 2g`, no host network). Source mounted read-only at `/src`.
- Static (`--network none`): `semgrep <path>` (`semgrep/semgrep`, `--metrics=off`, local rules only: vendored `skills-sec` rules or `--config auto` is NOT allowed because it fetches from the registry; use `p/…` packs only if cached; otherwise print how to vendor rules), `gitleaks <path>` (`zricethezav/gitleaks`), `trivy-fs <path>` (`aquasec/trivy fs --offline-scan --skip-db-update`; print that the DB must be fetched once with `trivy-db-update`, a separate wrapper that is the only one with network), `osv <path>` (`ghcr.io/google/osv-scanner` with `--offline` if the image supports it; otherwise mark it as needing network and require a confirm flag `--allow-network`).
- Network (default bridge network; the scope guard checks the target first): `nmap <target-id> [extra]`, `nuclei <target-id> [extra]` (adds `-rate-limit 20 -etags dos,intrusive,fuzz`), `ffuf <target-id> <wordlist> [extra]` (adds `-rate 20`), `testssl <target-id>`. Each wrapper resolves the target id to hosts by reading `llh-scope.json` itself and refuses unknown or expired ids, so the wrapper is safe even outside LLH.
- Images: use tags in a single `bin/sec/images.env` file (the lead pins digests after pulling). Do not pull anything yourself.

### Skills `skills-sec/`
Cloudflare `security-audit` (its validators are Node stdlib only; keep them), Trail of Bits `static-analysis`, `insecure-defaults`, `differential-review`, `supply-chain-risk-auditor`, `variant-analysis`, `fp-check` (port `${CLAUDE_PLUGIN_ROOT}` references to repo-relative paths; remove AskUserQuestion/TaskCreate gates or map them to plain instructions; keep attribution and licence), OWASP `owasp-security`. `LOCK.json` with repo, commit, licence, files and your edits.

### Persona files
- `persona.json`: `"scope": true`, soul, context (none needed beyond the soul, unless you find an owner security note in the vault: `~/Documents/Documents/MyProjects/laghari-vault/wiki/` — read only), `skills: ["skills-sec"]`, `pathPrepend: ["bin/sec"]`, `denyTools` as above, `blockReads` for credential dumps (`/etc/shadow`, `security dump-keychain`, `.aws/credentials`).
- `SOUL.md` (at most 60 lines): defensive only, the owner's own systems; source-first workflow (recon of the repo → threat model → targeted review with the skills → scanners only against `/scope` targets → findings blocks → fix suggestions with patches for the owner to apply); never exploit beyond proof of a finding; stop and ask when a target is not in scope; never publish findings.

## Acceptance (tests in `test/scope.test.ts`; injected resolver and clock)
1. In-scope host and CIDR pass; out-of-scope host, IP and a URL with an out-of-scope host block; an expired target blocks; a host that resolves outside the target's CIDRs blocks; loopback blocks unless listed.
2. Every "always blocked" item in rule 2 blocks, including nmap `--script=vuln,brute` (brute present) and sqlmap `--risk=3`; `nmap -sV -T3 host` in scope passes.
3. Rate rules: ffuf without `-rate` blocks with the hint; nmap `-T5` blocks.
4. Prod target: TUI needs confirm (fake UI), headless allows `testssl` only.
5. Log lines appended, never rewritten.
6. Finding block validation: valid passes, missing evidence or bad severity fails.
7. Wrappers: `bash -n`, usage on `-h`, unknown target id refused (fake scope file via env `LLH_SCOPE_FILE` override for tests).
8. The guard is inert without the persona.

## Lead will add
Module `scope` (`extensions/scope.ts`), profile `security` = bundles `core`, `look`, `memory`, `lens`, `persona` plus module `scope`, with `"persona": "personas/security"`. The lead pulls and pins the images, writes a lab target into the scope file, and runs live checks.
