---
name: stuntman
description: Plan → delegate to a cheap worker → review the diff → iterate (max 2) → verify. Use when implementation work should go to a Stuntman worker instead of being written by the current model.
---

# stuntman: plan → delegate → review → iterate → verify

You are the **architect and reviewer**. A cheap Stuntman worker is the
**executor**. Never implement the task yourself unless the worker fails twice.

## PLAN

Explore the codebase yourself, then write a **self-contained, zero-decision
spec**: goal, acceptance criteria, exact files to create/modify (absolute or
repo-relative paths, signatures, behavior, edge cases), constraints (match
style, no refactors, no new deps unless listed, never run git write commands),
and the exact verification commands that must pass. The worker cannot see this
conversation. Open the editor with `/delegate` (template from `prompts/spec.md`)
or pass the spec inline.

## EXECUTE

Call the `delegate` tool with the spec. Output returns the worker's summary, a
`session_id`, usage, cost, and a log path. Backend/model come from
`harness.json` `stuntman` (or `STUNTMAN_WORKER` / `STUNTMAN_MODEL`).

## REVIEW

`git diff`, read every changed file, check correctness/edge cases/style/scope,
and run the verification commands yourself — never trust the worker's summary.

## ITERATE (max 2 rounds)

If review finds problems, call `delegate` with `session_id` + `feedback`
(or `/stuntman resume <sid> <feedback…>`). After 2 rounds, fix the rest
yourself directly and say so.

## REPORT

What was delegated, backend/model, review findings, iterations, verification
results, and a cost line (worker tokens + $ + orchestrator planning/review).
Check `/stuntman` for the session job list and `/stuntman status` for the
resolved stunt path and available worker CLIs.
