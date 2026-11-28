# U11 — Hands-free voice loop: talk to LLH, hear short answers

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
Push-to-talk (or `/voice listen`): record from the Mac's microphone, transcribe locally, fix dictated names, send as a prompt (or steer a running agent). When a run finishes, speak a short summary of the answer. Speaking stops when the owner starts talking or types. Everything stays on the Mac.

## Read
- `bin/video/transcribe` and `bin/video/tts` (local ASR with Whisper turbo or Qwen3-ASR, and TTS with the owner's voice clone or macOS `say`; built in U8 — reuse them, do not duplicate their logic), `personas/video/SOUL.md` (the note about the voice clone's test reference recording).
- `extensions/names.ts`, `lib/names.ts` (the names fixer and how the names file is found), `extensions/notify.ts` (how it plays a sound with `afplay`, detached), `extensions/companion.ts` (states).
- `docs/pi-reference/types.d.ts`: `pi.registerShortcut` (and the `KeyId` type: pick a key that Pi does not already use; check Pi's keybindings docs under `/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/docs/`), `pi.sendUserMessage` with `deliverAs`, `agent_settled`, `message_end`, `input`, `session_shutdown`, `ctx.isIdle` (or equivalent), `ctx.ui.setStatus`.
- `docs/next-bets.md` section 4. Check `~/Documents/Documents/MyProjects/laghari-vexel` (read only) for a voice server that already exposes ASR/TTS on loopback; if one exists and is cleanly reusable, prefer it as an engine option, otherwise ignore it.

## You own
- `extensions/voice.ts`, `lib/voice.ts` (recording command builder, silence logic, text-to-speech text cleaner, state machine; process spawning injected)
- `test/voice.test.ts`

## Design (decided)
- **Off by default.** `/voice on` enables the shortcut and the status chip; `/voice off` disables and stops any recording or speech.
- **Recording:** `ffmpeg` (prefer `/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg`) with `-f avfoundation -i ":<voice.mic or default>"`, 16 kHz mono WAV into a temp file under `<agentDir>/llh-voice/`. Stops on: the shortcut pressed again, `voice.silenceMs` (default 1500) of silence after speech started (use ffmpeg `silencedetect` on stderr: parse `silence_start`/`silence_end`), or `voice.maxSeconds` (default 90). The first time, macOS asks for microphone permission for the terminal; if recording fails with a permission error, show one notification explaining where to allow it (System Settings → Privacy & Security → Microphone) and stop. Never change system settings.
- **Transcribe** with `bin/video/transcribe <wav> --engine <voice.asr: whisper|qwen>`; empty or too-short text (under 2 words) is dropped with a short notice. Apply the names fixer. Then: idle → `pi.sendUserMessage(text)`; running → `deliverAs: "steer"`. Delete the WAV afterwards unless `voice.keepAudio` is true.
- **Speak** (when `voice.speak` is `summary`, the default; `full` or `off` are the other values) at `agent_settled`, only if the run was started or steered by voice in this mode, or `voice.speakAll` is true: take the final assistant text, remove code blocks, tables, URLs, markdown marks and file paths, then take the first two sentences or 300 characters (`summary`) or the cleaned text up to 1500 characters (`full`). Engine `voice.tts`: `say` (default; fast, no heat; `voice.sayVoice` optional) or `clone` (`bin/video/tts --engine clone`; the first time in a session, notify that the clone still uses a test reference recording). Play with `afplay`, detached, and keep the child so it can be killed.
- **Interrupt:** starting a recording, any `input` event, `/voice stop`, or `session_shutdown` kills the speech and any recording at once.
- **Status chip** (one): `🎙 listening`, `✎ transcribing`, `🔊 speaking`, or `🎙 voice` when idle with voice on.
- **Heat:** only on demand. Never keep ASR or TTS models loaded between uses (the wrappers start and exit).

## Acceptance (tests in `test/voice.test.ts`, fake spawner and clock)
1. Recording command built with the right input, sample rate, channels and output path; mic override honoured.
2. Silence parser: stops after `silenceMs` of silence that follows speech; does not stop on leading silence; max duration stops.
3. Text cleaner: code blocks, tables, URLs, paths and markdown removed; summary is at most two sentences or 300 characters; `full` capped at 1500.
4. Flow: transcript → names fix → send when idle, steer when running; under-2-word transcript dropped.
5. Interrupts kill speech and recording processes (fake process objects record `kill` calls).
6. Permission-error stderr produces the one notification and stops.

## Lead will add
Module `voice` in a new bundle `voice`, added to `code` and `full`; README row. The lead tests the microphone live (macOS will ask the owner for permission).
