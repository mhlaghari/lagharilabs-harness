# U8 — Video persona, and persona support for skills, PATH and blocked commands

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
`llh video` starts a video producer and editor for LaghariLabs and the owner's films: design (Remotion), clipping (ffmpeg-skill), transcripts (local ASR), narration (local TTS voice clone), captions and quality checks. Everything runs on the Mac; nothing is uploaded or posted. To do this, personas gain three generic fields that the security persona will reuse later.

## Read
- `bin/llh.ts` (persona block: `soul`, `context`, `LLH_PERSONA_DIR`), `extensions/persona.ts` (`blockReads` already matches `read` paths and `bash` commands), `personas/marketing/*` (the pattern to copy), `lib/modules.ts`, `profiles.json`, `modules.json` (read only).
- Research: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/reports/persona-skills.md` sections 2 and 3 and the install plan.
- Cloned upstream repos (read only, at the pinned commits already checked out): `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/repos/` → `remotion-dev_skills` (a3f4098), `digitalsamba_claude-code-video-toolkit` (95ede9e), `kajisho5_ffmpeg-skill` (867707a). Copy files with `cp`/`git -C <repo> archive`; run nothing from them.
- Local tools (read only; inspect, do not run models): `~/Documents/Documents/MyProjects/video-scriber` (its `.venv/bin/yt-dlp` and Python with faster-whisper; read its README and `src/` for the download → transcript → scene-detection flow), `~/Documents/Documents/MyProjects/voice-clone` (`.venv` has `mlx_audio`: `mlx_audio.stt.generate` and `mlx_audio.tts.generate`; `clone.py`, `app.py`; its README; models in `voice-clone/.cache/huggingface` (whisper-large-v3-turbo) and `~/.cache/huggingface/hub` (Qwen3-ASR-0.6B, Qwen3-TTS-12Hz-1.7B-Base)). `/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg` has the `subtitles`, `ass` and `drawtext` filters; the default ffmpeg on PATH does not.
- The owner's film method and brand: `~/Documents/Documents/MyProjects/laghari-vault/wiki/references/lagharilabs-film-method.md`, `.../wiki/references/lagharilabs-brand.md` (read; they will be loaded as persona context, not copied).

## You own
- `bin/llh.ts` (persona fields only), `lib/persona-args.ts` (move the persona argument building out of `bin/llh.ts` into this pure function so it can be tested), `extensions/persona.ts` (only the `denyTools` addition)
- `personas/video/SOUL.md`, `personas/video/persona.json`
- `skills-video/**` (vendored skills plus `skills-video/LOCK.json`)
- `bin/video/*` (thin wrapper scripts)
- `test/persona-args.test.ts`, `test/video-wrappers.test.ts`

## Design (decided)

### Generic persona fields (persona.json)
- `skills: string[]`: repo-relative directories. Each directory is either one skill (has `SKILL.md`) or a folder of skill directories. The launcher passes `--skill <abs dir>` for every skill directory found. Missing paths go to `missing`.
- `pathPrepend: string[]`: directories (`~` expanded, repo-relative allowed) prepended to `PATH` in the env the launcher passes to Pi, in order, without duplicates.
- `env: Record<string, string>`: extra env vars (values may use `~`).
- `denyTools: string[]`: tool names the persona must never call; `extensions/persona.ts` blocks them in `tool_call` with a clear reason.
- `blockReads` (existing) is also the place for blocked shell commands: its patterns already match bash commands.
- `llh <profile> --explain` lists the persona's skills, PATH additions, env names (not values) and denied tools.

### The video persona
- `personas/video/persona.json`: soul `SOUL.md`; context = the vault brand reference and the vault film method (as `~/…` paths, like the marketing persona); `skills: ["skills-video"]`; `pathPrepend: ["/opt/homebrew/opt/ffmpeg-full/bin", "bin/video"]`; `env: {"DO_NOT_TRACK": "1", "HF_HUB_OFFLINE": "1"}`; `blockReads` patterns that block cloud media and posting: ElevenLabs, HeyGen, RunPod, Modal (`modal run`/`modal deploy`), Replicate, `api.openai.com`, Ideogram, `dewatermark.py`, `upload_parts.py`, and `npx ffmpeg-skill setup`; `blockReason` explaining that this persona stays local and never uploads.
- `personas/video/SOUL.md` (like the marketing soul, at most 60 lines): role; the film method and brand docs are the source of truth; the workflow (brief → script → storyboard → assets → render → captions → QC → export, matching the film method); which skill to read for which step; the exact local commands (the `bin/video/*` wrappers); never upload, post or call cloud media APIs; narration uses the owner's voice clone, which still uses a test reference recording, so say so before narrating anything public and offer `say` or text-only; drafts and outputs go under the project's `out/` or a path the owner gives; short replies.
- **Wrappers in `bin/video/`** (bash, `set -euo pipefail`, each prints a one-line usage on `-h`; absolute tool paths resolved from `$HOME`, never hard-coded user names):
  - `yt-dlp` → video-scriber's `.venv/bin/yt-dlp` with all arguments.
  - `transcribe <media> [--engine whisper|qwen] [--out file]` → converts to 16 kHz mono WAV with ffmpeg-full, then runs `mlx_audio.stt.generate` from the voice-clone venv with the turbo Whisper model (default) or Qwen3-ASR; sets `HF_HOME` so the model is found in the right cache; output SRT plus plain text. Read `mlx_audio`'s CLI arguments from its installed source to get the flags right.
  - `tts <text|--file f> --out out.wav [--engine clone|say]` → `clone` uses the voice-clone project the way its README/`clone.py` does; `say` uses macOS `say` (AIFF → WAV with ffmpeg).
  - `scenes <video> [--threshold 0.3]` → ffmpeg scene detection printing timestamps (as video-scriber does).
  - `captions <video> <srt> <out>` → burns captions with ffmpeg-full `subtitles` and the brand look (font and colours from the brand reference; default to a clean sans on a dark box if unsure).
  - `qc <video>` → runs the vendored video-toolkit `qc.py` with the system python3 if it needs only the standard library; otherwise prints what it needs.
- **Vendored skills `skills-video/`**: Remotion skills (all skill dirs), video-toolkit's `video-design` skill plus `qc.py` and `qc_layout.mjs` (MIT; skip `dewatermark.py` and anything that calls ElevenLabs, RunPod, Modal or Ideogram), ffmpeg-skill's root skill and the tool scripts it references (MIT; not its 17 dev skills). Rewrite references to `${CLAUDE_PLUGIN_ROOT}`, `.claude/commands` and similar to repo-relative paths. `LOCK.json`: for each vendored folder, repo URL, commit, licence (Remotion: "no licence file; Remotion licence terms apply, owner's own use"), files copied, and every edit you made.

## Acceptance
1. `lib/persona-args.ts` tests: skills dirs expanded (single skill vs folder of skills), missing paths reported, PATH prepend order and de-duplication, env `~` expansion, existing marketing persona output unchanged (soul + two context files).
2. `persona.ts`: a denied tool is blocked (test the pure check if you factor one out into a lib file you own, e.g. `lib/persona-args.ts`).
3. Wrapper tests (`test/video-wrappers.test.ts`): each script exists, is executable, prints usage on `-h` and exits 0, and passes `bash -n`.
4. `node bin/llh.ts video --explain` cannot be run without the profile entry (the lead adds it), so instead test the explain text builder in `lib/persona-args.ts`.

## Lead will add
Profile `video` in `profiles.json`: bundles `core`, `look`, `memory`, `persona` with `"persona": "personas/video"`. The lead runs the wrappers live (models need the GPU), measures the request size, and runs a short live task.
