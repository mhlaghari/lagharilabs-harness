# Run a shared project room

The pilot connects LLH to the browser rooms in **CLI Teams**. Use one room per project or integration. People can discuss an issue, mention the shared planner and approve a versioned plan. The repository owner decides when to generate a patch. A message in the room cannot run a command.

See the [research, example meeting and office rollout checklist](team-research.md).

## Try the conversation

1. Open the private invite in two separate browser profiles. Join once as the AI engineer and once as the app engineer. Two ordinary tabs share the same login.
2. The AI engineer writes “Our service returns `{"job_id":"A-7"}`. The field is a required string. We cannot change that response.”
3. The app engineer writes “Our Python function `prediction_id(payload)` reads `id`. We want the service's ID or a ValueError when absent. Only change the app adapter.”
4. Ask “@planner draft a plan. Show the exact input, the change each side owns, open questions and two acceptance tests.”
5. Read the examples together. Correct mistakes before approving the same version. If a new version appears, approve again.

The room counts memberships. It cannot establish that two distinct people own those memberships or that one is from each team. Keep the pilot private. The room server may display approval after one vote in a single-member room. LLH independently requires two other members.

## Start a room from scratch

Use Node 24 or later, Git, a local OpenAI-compatible model and a separate checkout of CLI Teams with its browser rooms (`feature/web-rooms`). That application is a separate private project. LLH alone does not include the chat server. In the CLI Teams checkout, use its Python environment to start the server.

```sh
python cli.py web --host 127.0.0.1 --port 8780
```

In the harness checkout, start the planner. This example uses an installed Ollama model. The session file holds a private login. Put it outside any repository, shared folder or backup intended for distribution.

```sh
export LLH_MODEL_ID=qwen3.5:4b
bin/llh room --create "Prediction API" --session "$HOME/.llh-prediction.json"
```

Open the private invite printed in the terminal. Leave the server and the planner running. Use `/quit` in the planner terminal to disconnect. To reconnect, repeat the command without `--create "Prediction API"`. To join an existing room, set `LLH_TEAM_INVITE` to the invitation instead of using `--create`, and choose a new session file. Use a dedicated account for LLH. The room allows one connected device per member.

For Windows PowerShell, set `$env:LLH_MODEL_ID = "qwen3.5:4b"` and use `& "C:\Tools\LLH\bin\llh.cmd" room --create "Prediction API" --session "$HOME\.llh-prediction.json"`. Use a folder accessible only to your Windows account. Windows execution of this pilot remains untested.

### Use a shared DGX

Set `LLH_MODEL_URL` to the private server's base URL ending in `/v1`, `LLH_MODEL_ID` to the served model and `LLH_MODEL_KEY` through your credential manager. The connector accepts loopback, localhost and private IPv4 addresses. Prefer HTTPS for a network endpoint. Run `llh model-check` first to test text, tool calls and image recognition. The command reports a context size only when the server declares one. The test does not rewrite Pi settings.

For a stronger second coding attempt, set `LLH_RETRY_MODEL_ID`, `LLH_RETRY_MODEL_URL` and, when required, `LLH_RETRY_MODEL_KEY`. The retry receives the approved plan, selected source files and bounded feedback that can contain excerpts of failing tests. Leave these variables unset to retry on the original model.

### Personal subscriptions

Each colleague can use **Connect my computer** in CLI Teams under their own membership. Run the command on their machine, pick the available provider, model and agent role, and use the owner's approval policy for requests. Each CLI keeps its login on that computer. Any prompts and files provided to a personal agent may reach its provider. Use the shared local planner for material that must stay local.

The planner receives the last 16 room messages, excerpts of up to five documents, the current plan excerpt and the request. It has no shell, repository or vault tools. The connector treats other agents' requests as questions. Only a direct request from a member can propose a plan.

## Turn an approved plan into a patch

Run from the target checkout. Pick only the files needed for the change. Start with a failing Python unittest for the approved behavior. The test image must already be available to Docker. To install it, run `docker pull python:3.12-alpine`.

```sh
/path/to/lagharilabs-harness/bin/llh room --session "$HOME/.llh-prediction.json" \
  --run 1 --file adapter.py --test test_adapter.py
```

Use the same model environment and server address as the planner. Replace `1` with the approved version. You can also start the interactive planner from the checkout with the same file options and enter `/run 1` in that terminal. Repeat `--file` and `--test` for additional files. The combined limit is ten existing Python files and 48 KiB. Start with a clean checkout and trusted tests.

LLH checks the current approvals, runs the original tests, then sends the selected source and plan to the model. It tests proposed replacements in a temporary copy inside a network-disabled, read-only Docker container. The runner compares test identities and rejects skipped tests. It checks for changed source files and a superseded plan before saving a patch. A fresh version requires a fresh run.

The room sees the status and a short patch identifier. The patch stays on the operator's machine. Inspect it with `git apply --stat <patch>` and `git apply --check <patch>`. Review the code and run independent integration checks before merging. Generated code and tests share a Python process. This pilot cannot establish that actively malicious code behaved honestly. Use a trusted Docker host and non-sensitive test data.

## Benchmark

Run `llh model-check --bench --json` once per model in the same environment. It creates three small Python exercises covering deduplication, pagination and nested field conversion. The 17 test cases are withheld on the first attempt. A repair can see failure output.

| Local model, 30 December 2026 | Coding tasks passed on the first try | Time across all three tasks |
| --- | ---: | ---: |
| Qwen 3.5 4B | 3/3 | 15.9 s |
| Qwen 4 35B A3B | 3/3 | 15.9 s |
| DGX DeepSeek V4.1 Flash | 3/3 | 26.8 s |

These are individual runs with overlapping workloads. Times include starting the test containers. The numbers describe the pilot and cannot establish a model ranking. In an earlier run the 4B model returned invalid JSON on all three tasks. The current client constrains patch output on Ollama's default port. The 4B model also reversed a field mapping during a separate meeting test. Requiring the exact service example helped on a repeat run. Keep the human review and the tests.

## Scope

The default address works on one computer. For separate machines, arrange a private HTTPS address for the room server and use the same `--server https://host.example.ts.net` origin on reconnect. Keep the database and session files private. No public listener, invitation to employees, production deployment or automatic merge is part of this pilot. Cross-repository checks, company identity and enforced team-specific approvals remain rollout work.
