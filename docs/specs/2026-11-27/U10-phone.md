# U10 — Phone: watch, reply to and stop a running LLH session from the iPhone

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
From the phone (over the owner's Tailscale tailnet only), the owner can see what a running LLH session is doing, send it a message (steer now or follow up after), and stop it. Destructive approvals stay at the Mac. No third party (no Telegram, no relay, no web push service).

## Read
- Research: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/reports/phone.md` (why an in-process extension, not `pi --mode rpc`; Tailscale Serve already runs on this Mac; the App Store Tailscale cannot be an SSH server).
- `docs/pi-reference/types.d.ts`: `message_end`, `tool_call`, `tool_execution_start`/`_end` if present, `agent_start`, `agent_settled`, `pi.sendUserMessage(text, { deliverAs: "steer" | "followUp" })`, `ctx.abort()`, `ctx.isIdle()` (or the equivalent), `pi.events` (`llh:meter`), `session_shutdown`.
- `extensions/companion.ts` (its states: idle, thinking, tool, error, done, stopped), `extensions/meter.ts`, `extensions/names.ts` and `lib/names.ts` (fix dictated names in phone input the same way), `lib/brand-kit.ts` (colours), the brand reference `~/Documents/Documents/MyProjects/laghari-vault/wiki/references/lagharilabs-brand.md` (cream and ink, five brand fills, ink borders, pop shadows; the owner prefers a light theme always).

## You own
- `extensions/phone.ts`, `lib/phone.ts` (state, auth, event buffer, request handling as pure functions over an injected clock and random source), `phone/index.html` (one self-contained file: inline CSS and JS, no external fonts or scripts)
- `test/phone.test.ts`

## Design (decided)
- **Off by default.** `/phone on` starts an HTTP server bound to `127.0.0.1` only, port `phone.port` (default 8787; if taken, try the next 5 ports). `/phone off` stops it. `session_shutdown` stops it. Never start it in the factory or at `session_start` unless `phone.autoStart` is true.
- **Exposure:** LLH never runs `tailscale` commands that change anything. `/phone url` prints the exact command for the owner to run once (`tailscale serve --bg --https=<port> http://127.0.0.1:<port>`) and the phone URL, built from `tailscale status --json` (`Self.DNSName`; the CLI is `/Applications/Tailscale.app/Contents/MacOS/Tailscale` if `tailscale` is not on PATH), with the token in the URL fragment (`#t=<token>`).
- **Auth:** a 32-byte random token in `<agentDir>/llh-phone-token` (0600), reused across sessions so the phone bookmark keeps working; `/phone rotate` makes a new one. The page reads the token from the fragment, stores it in `localStorage`, and sends it as `Authorization: Bearer` (and `?t=` only for the SSE stream, because EventSource cannot set headers). Compare tokens in constant time. Wrong token → 401 after a 500 ms delay. Reject any request whose `Host` header is not loopback or the tailnet name, and any request with an `Origin` other than the page's own.
- **Routes:**
  - `GET /` → `phone/index.html` (no secrets in it).
  - `GET /api/state` → project, profile (`LLH_PROFILE`), model, companion-like state, whether a run is active, last 50 events.
  - `GET /api/events?t=…` → Server-Sent Events: `state` (idle/thinking/tool/error/done/stopped with the tool name), `assistant` (full text of each assistant message at `message_end`, capped at 20 KB, code blocks kept), `user` (prompts, including ones typed at the Mac), `tool` (name plus a 120-character preview of its main argument; never tool outputs), `meter` (KB and cache %, from `llh:meter`), `settled` (run finished: duration and tool count). Keep-alive comment every 20 s. At most 3 concurrent streams.
  - `POST /api/send` `{ "text": string, "mode": "steer" | "followUp" }` → if idle, start a run with `pi.sendUserMessage(text)`; if running, `deliverAs: mode`. Apply the names fixer to the text. Body limit 16 KB, at most 10 sends per minute.
  - `POST /api/stop` → `ctx.abort()` (only when a run is active).
- **Approvals never travel.** The phone cannot answer `ctx.ui.confirm`/`select` dialogs. When the TUI is waiting on a dialog (detect it if the API allows; otherwise skip), the page shows "Waiting for you at the Mac".
- **Status chip** `📱 phone` while the server runs (one chip). Notify once when a phone connects for the first time in a session.
- **Page** (`phone/index.html`): light theme only, cream background, ink text and borders, brand fills for state chips, pop shadow on the input card, system font stack. Top: project · model · state chip. Middle: the stream (assistant messages rendered as plain text with code blocks in monospace; tool lines small and grey). Bottom: a text box (iOS dictation works in it), buttons `Send` (steer when running, start when idle), `After` (follow-up), and `Stop` (red, only while running). Reconnects with backoff. Works at 375 px wide. No external requests.

## Acceptance (tests in `test/phone.test.ts`, pure handlers with fakes; plus one test that starts the real server on port 0 and uses `fetch` against 127.0.0.1)
1. Token: missing/wrong → 401; right → 200; constant-time compare used; rotate invalidates the old token.
2. Host and Origin checks reject foreign values.
3. `/api/send` when idle starts a run; when running uses the requested `deliverAs`; body over 16 KB → 413; 11th send in a minute → 429; names fixer applied.
4. `/api/stop` calls abort only while running.
5. SSE: events delivered in order, assistant text capped, tool outputs never included, keep-alive sent, 4th stream refused.
6. Port fallback when the first port is busy.
7. The server binds to 127.0.0.1 only.

## Lead will add
Module `phone` in `modules.json` (bundle `look` is wrong; add a new bundle `phone` and put it in the `code` and `full` profiles), README row. The lead runs `tailscale serve` only after the owner says yes, then tests from the iPhone.
