# U14 — Skillbook: big skill packs on demand, not in every request

Read `docs/specs/2026-11-27/RULES.md` first and follow it.

## Goal
Skill descriptions are sent in every request. The two marketing packs cost about 25.9 KB per request; the video and security personas add more. Keep only a short name list in the request, and load a skill's full text when it is needed. Source: `/private/tmp/claude-501/-Users-mhlaghari/f9d0ca79-d91f-4317-9355-74429a8b054b/scratchpad/astra/ideas-out.md` item 2.

## Read
- `bin/llh.ts`, `lib/modules.ts` (git modules with a `skills` list become `--skill <dir>` arguments), `lib/persona-args.ts` (persona `skills` folders become `--skill` arguments), `modules.json` (`marketing-skills`, `linkedin`, `craft`, `web-craft`), `profiles.json`, `personas/*/persona.json`, `personas/*/SOUL.md` (the marketing soul has a skill map by task).
- Pi skills docs `docs/pi-reference/docs/skills.md` (frontmatter `name`, `description`; how Pi lists skills in the system prompt; whether a skill can reference files relative to its folder).
- `docs/pi-reference/types.d.ts`: `pi.registerTool`, `pi.registerCommand` with `getArgumentCompletions`, `pi.sendUserMessage`.
- `extensions/warm.ts`: everything the model must know about skills must be in the system prompt or tool list from the start, unchanged for the session.

## You own
- `extensions/skillbook.ts`, `lib/skillbook.ts`
- `lib/modules.ts` and `lib/persona-args.ts` (only to route on-demand skills; keep existing outputs identical for modules and personas that do not opt in)
- `bin/llh.ts` (only to pass the on-demand list to the extension)
- `test/skillbook.test.ts`

## Design (decided)
- New optional flag `"onDemand": true` on a module in `modules.json`, and `"skillsOnDemand": true` in a persona.json. For those, the launcher does NOT pass `--skill`; instead it collects the skill directories into env `LLH_SKILLBOOK` (JSON array of absolute dirs). Everything else stays as today.
- `extensions/skillbook.ts` (inert when `LLH_SKILLBOOK` is empty) at `session_start` reads each `SKILL.md` frontmatter and registers ONE tool, `skill`:
  - description: one line ("Load a skill's full instructions by name before doing its task.") followed by the catalogue: `name — description cut to 60 characters`, one per line, sorted. Keep the whole description under 4 KB; if the catalogue is bigger, drop the descriptions and list names only.
  - params: `name` (string). Returns the full `SKILL.md` text plus the line `Skill folder: <abs dir> (read files referenced above from there)`. Unknown name → the 5 closest names.
  - The tool list is fixed at session start, so the cache stays valid.
- `/skillbook [name]` with `getArgumentCompletions` over the names: with a name, sends a user message asking the model to follow that skill (the tool result path is the same); without, lists names in a select.
- Usage counts (`<agentDir>/llh-skill-usage.json`, shared format with `extensions/learn.ts` if it exists: read it first and keep its schema; add an `onDemand` section rather than changing existing keys).
- `llh <profile> --explain` shows on-demand skills as a count and the catalogue size in bytes.

## Acceptance
1. A module with `onDemand: true` yields no `--skill` args and appears in `LLH_SKILLBOOK`; modules without it are unchanged (compare against today's output for the `code` and `marketing` profiles).
2. Persona `skillsOnDemand` works the same way.
3. Catalogue building: sorted, descriptions cut, falls back to names only above 4 KB.
4. Tool: known name returns text and folder line; unknown name returns close matches.
5. Completions return matching names.

## Lead will add
Set `onDemand: true` on `marketing-skills` and `linkedin`, `skillsOnDemand: true` on the video and security personas; measure the marketing request before and after; run the marketing persona live once.
