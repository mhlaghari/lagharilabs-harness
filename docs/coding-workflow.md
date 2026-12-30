# Coding with LLH

## Small models

Use `llh small` with the `tiny` role, or specify `llh small --provider ollama --model qwen3.5:4b`. See [Windows setup](windows.md) for the portable build. The small profile loads LLH's built-in extensions without the optional third-party packages. It omits web, delegation, Pi Lens and shadow checkpoints. Save a Git baseline first.

Start with a concrete acceptance check, such as “Fix the date filter so the start is inclusive and end is exclusive. Add boundary tests and report the results.” When Pi trusts the project and the model is local, LLH prepares a short brief with the goal, observed file activity, active and upcoming todos, and the last recorded verification result. Relevant pinned notes and handoff lines have their own 800-character budget. LLH tracks tool outcomes and omits tool output and model reasoning from the progress record. The brief can include the beginning of your prompt. Keep credentials out of prompts.

Use `/pace` to inspect progress. LLH warns at 60% estimated context use and as the other limits approach. It pauses at **80% context, 18 tool-bearing turns, 9 consecutive exploration calls or 4 consecutive tool errors**. Turn limits are checked after a tool batch completes. One batch can contain several calls. The limits respond to resource use and tool activity. A confident wrong answer can still pass through.

1. If the model is stuck, check the last result and correct its approach. Use `/todos` to check the intended next action.
2. If context is tight, run `/compact-now` and wait for the summary. If a single prompt is already too long, shorten it or put the source material in a file.
3. Use `/pace resume` to carry the goal and file history into a new budget. A new request starts a new goal. `/pace reset` clears the active progress record on this branch. It preserves the underlying conversation, project notes and tasks.
4. A pause can occur before automatic checks. After an interrupted edit, run `/verify run` if the project has verification commands.

To tune the limits, merge this section into your agent directory’s `harness.json` or a trusted project's `.pi/harness.json`.

```json
{
  "pacing": {
    "enabled": true,
    "softPercent": 60,
    "stopPercent": 80,
    "maxTurns": 18,
    "maxReads": 9,
    "maxErrors": 4
  }
}
```

New office setups set Pi's compaction reserve to one fifth of the declared window and keep one eighth for recent messages. For existing installations check `compaction.reserveTokens` and `compaction.keepRecentTokens` in Pi's `settings.json` if summaries trigger too often or leave too little free space.

## General coding

Start with `llh` for general coding, or `llh focus` for a coding session without the web, planning mode and Plannotator packages. Both profiles have the project memory commands, tasks, compaction, the repository map, diagnostics, workers and six coding skills available on demand.

Use `/skillbook` to pick a coding skill. The model can load one with the `skill` tool. Use `llh --explain focus` to check which modules are available on this machine.

## Resume a project

```text
/memory pin Run unit tests with npm test in this folder
/memory add Use the cursor returned by listOrders for pagination
/memory find pagination
```

Ask “Where did we leave off?” in the same folder. With a trusted project and a local model, LLH includes pinned notes and ranks relevant notes and lines from `HANDOFF.md` and `STATUS.md`. A request to continue gives priority to the project's next step. The automatic excerpt is temporary. Open a different project and it gets a separate set of notes.

- `/memory` lists saved notes and their IDs. `/memory forget 3` removes note 3 in the current project.
- `/memory off` pauses project recall for this session. `/memory on` resumes it. These controls are independent of `/vault` and `/sessions`.
- Notes live in `llh-memory.sqlite` under Pi’s agent directory, scoped to the real path of the current working directory. Launch from the same folder to reuse them. Keep credentials out of notes and project documents. The filter catches common secret formats, and the database is plaintext.
- Local recall uses LLH's model classification. An assistant reply, tool output or generated summary can repeat information it has seen. Start a fresh session before switching to a remote provider for unrelated work.

## Track a change

```text
/todos add Reproduce the pagination bug
/todos add Fix the cursor calculation
/todos add Run the regression suite
/todos start 1
/todos done 1
/todos start 2
```

The model can maintain the same checklist with `todowrite`. One call replaces the list. Keep all unfinished work in the update. The active task appears first on the panel. Use the numbers from `/todos` for manual updates. `/todos cancel 3` retires an item, `/todos toggle` changes the display and `/todos clear` resets the branch's checklist. Completion reflects reported progress. Use `/verify` for actual check results.

The checklist supports 40 tasks, up to 180 characters each, with one active task at a time. Priorities are high, medium and low. The list follows the Pi session branch across reloads and compaction. LLH can read checklists from older `rpiv-todo` sessions.

## Verify an edit

To make selected tasks wait for checks, enable `tasks.requireVerification` and configure repeatable checks for the project. For example, a project with an npm test suite can use this configuration.

```json
{
  "tasks": { "requireVerification": true },
  "verify": { "commands": ["npm test"] }
}
```

Start a task with the literal prefix `[check] `. A completion request waits until LLH records a new successful run for an identifiable file tree. Failure or a stale result reopens completed tasks with this prefix. The check applies to the project as a whole. Make sure the test actually covers the task.

```text
/todos add [check] Read job_id from the prediction response
/todos done 1
/verify run
```

If you reload before the check runs, request completion again. Ordinary tasks retain their manual workflow. Use `/todos cancel` to retire an obsolete requirement.

Set `verify.commands` in the project's `.pi/harness.json` to enable automatic checks. Choose commands that are safe to repeat. If a command formats or otherwise changes the tree, LLH reruns the full sequence once. A second change fails that verification attempt. When LLH cannot identify the initial tree, it can report the command results without certifying a specific version. Use `/verify run` to request a check and `/verify` to see its status.

## Find the relevant code

Try `/map workTreeDigest` in this repository. The `repo_map` tool gives the model a bounded outline of relevant declarations. Open the referenced lines before editing. The map scans up to 400 eligible files and 8 MiB under the working directory in a trusted Git project. It uses syntax patterns and can miss generated names, aliases and nested declarations. Pi Lens remains available for diagnostics.

## Compact a long session

`/compact-status` shows context use and the savings from shrinking old tool output. The default policy keeps six recent tool results intact. When eligible older output exceeds 64,000 bytes, LLH shortens large results in batches for outgoing requests. The original results stay in the session. Failed results and recent evidence stay available.

Use `/compact-now` to request a summary, or let Pi compact at its usual threshold. The prefix-cache plugin can still handle the summary. Its 0.6.1 foreground path builds its own instructions, so a custom focus may have no effect. The local history note can also shorten the prefix shared with the plugin’s warm-up request. LLH restores a short record of recently edited files and the last recorded check outcome for a local model. Check the current tree before treating an old result as current.

## Adjust the budgets

To try the new recovery suggestions, enable `memory.suggestLessons` alongside automatic recall. In a trusted local session, LLH looks for two or more failed edits or writes, a successful retry with the same tool and a fresh successful verification. When prompted, use `/memory lesson <what worked>` before another tool runs. The saved note contains your advice, the failure count and a short revision digest. You can remove it with `/memory forget <id>`. LLH never turns a model's proposed fix into a permanent rule automatically.

After compaction the historical note can also show up to two unfinished tasks and counts of recent failed tools. A later success clears that tool's counter. An exact file or symbol match in `/map` can show up to four importing files, including tests. Import matching is approximate.

Merge selected keys into your `harness.json`. The example shows the defaults.

```json
{
  "memory": { "autoRecall": true, "budget": 1200 },
  "tasks": { "maxRows": 5 },
  "compact": { "enabled": true, "toolBudgetBytes": 64000, "keepRecent": 6 },
  "repoMap": { "maxChars": 4000 }
}
```
