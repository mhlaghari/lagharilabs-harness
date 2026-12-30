# A shared project room for AI and application engineers

Design review, 30 December 2026

**Start with the first example the two teams disagree about.** Have the app team show the request it sends and the response it expects. Have the AI team show what its service actually returns. Ask the planner to name the difference, the person who can resolve it, and the test that would settle it.

## A meeting that ends with a test

| Speaker | Example |
| --- | --- |
| App engineer | We send a document for prediction. The loading indicator never stops because we read `id`. |
| AI engineer | We return HTTP 202 with `{"job_id":"A-7"}`. Clients poll for completion. We have other clients using this field. |
| Planner | Keep the service response stable. Change the app adapter to read `job_id`. What should users see if the field is missing or the service times out? |
| App engineer | Show “Unable to start prediction” and stop polling. A retry must not create a duplicate job. |
| AI engineer | We can accept an idempotency key next sprint. For this change, disable automatic retries. |

The planner should separate agreed work from future work. The first change covers the adapter. Error display and duplicate prevention need their own tests. A passing adapter test cannot establish either behavior.

### What each team supplies

| App team gives the AI team | AI team gives the app team |
| --- | --- |
| One real user journey, with sensitive details removed | One successful response and examples for each failure |
| Required fields, identity and access boundary | Request schema, response schema and API version |
| Loading, cancel, retry and timeout behavior | Streaming events, terminal states and retry rules |
| How the app handles uncertainty or missing evidence | What scores, citations and abstentions actually mean |
| UI acceptance cases and who signs off | Evaluation examples, quality threshold and service owner |

For each unresolved item name one owner. Ask that person one question in the room. Keep proposed assumptions visibly separate. Preserve the exact approved plan with each patch and reopen approval when either side changes the interface.

## What to borrow

| Source | Design choice for LLH |
| --- | --- |
| [Pi Roam](https://docs.earendil.com/pi/latest/roam) separates access to a workspace from permission to use a machine. | Put shared decisions in the room. Keep model credentials, file access and the decision to run on the owner's computer. |
| [Open WebUI channels](https://docs.openwebui.com/features/channels/) give a mentioned model the conversation in its thread. | Give each integration its own room today. Move to per-issue threads before mixing several customer cases in a single project. |
| [Pact](https://docs.pact.io/getting_started/how_pact_works) pairs the consumer's expectations with verification by the provider. | Store one versioned example, exercise the app against it, then replay it against the AI service. Track each result separately. |
| [Anthropic's long-running agents](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents) use progress files and small increments of work. | Carry the open task, last evidence and outstanding failures into the next context. Leave full tool output in the session. |
| [Aider's repository map](https://aider.chat/docs/repomap.html) selects relevant definitions under a token budget. | Build the next read list from the interface, its callers and their tests. Keep source selection under the repository owner's control. |
| [OpenAI's harness engineering report](https://openai.com/index/harness-engineering/) describes connecting review, validation and repair. | Capture the failing case before editing. Retry once on feedback. Show humans the diff and exactly which checks passed. |

## Measures for a pilot

Pick five past integration failures with known fixes. Include a changed field, a streaming interruption, a slow job, a permission failure and an unsupported answer. Remove customer data. Freeze the tests first. Run the same cases with the small model alone, with a stronger retry, and with the DGX alone. Repeat each case three times.

Record first-pass success, success after repair, minutes to an agreed plan, manual corrections, context bytes and cost per accepted patch. Count a refusal or timeout as a separate result. Hold out at least one example per failure so the model cannot pass by reproducing a supplied example. A model that passes the coding tasks still needs separate checks for answer quality.

## Before an office rollout

1. Bind each person to a company identity. Require one approval from each named team for an interface change. Two different display names alone are insufficient.
2. Separate an agent's right to speak from the right to read repository files or run tests. Store project membership, revocations and audit history on the room server.
3. Tie a run to the approved version, both source revisions and the test suite. Invalidate it when any of those change. Give each owner a separate patch and run a joint check against both.
4. Use a private authenticated network. Confirm what each subscription permits before enabling a personal provider. Record which provider receives chat, documents and code. Keep personal notes and vault recall out of shared prompts.
5. Promote a repeated fix to project guidance only after a person reviews the example and an independent test passes. Record the revision where it worked and retire the guidance when that test changes.
