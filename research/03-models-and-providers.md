# Models and Providers for pi — subscriptions, local models, free tiers, routing

Research date: 2026-09-23. Scope: `pi` = the minimal terminal coding agent by Mario Zechner
(`badlogic/pi-mono`, now `earendil-works/pi`), LLM layer = `pi-ai` package, site `https://pi.dev`.
Every feature below cites where it was seen. `(unverified)` = could not confirm in a primary source.

Primary sources read:

- pi-ai README (Supported Providers, Auth/Env vars, Custom Providers, OAuth sections):
  `https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/ai/README.md`
- pi docs: Choose a Model `https://pi.dev/docs/latest/models`,
  Provider Authentication `https://pi.dev/docs/latest/providers`,
  Custom Models (same as models), Custom Providers `https://pi.dev/docs/latest/custom-provider`,
  Local Models with llama.cpp `https://pi.dev/docs/latest/llama-cpp`,
  Settings `https://pi.dev/docs/latest/settings`, Compaction `https://pi.dev/docs/latest/compaction`,
  Model Catalog `https://pi.dev/models`
- coding-agent README `https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/README.md`
- OAuth reference (pi-ai OAuth providers) `https://pt-act-pi-mono.mintlify.app/api/ai/oauth`
  and `https://badlogic-pi-mono.mintlify.app/ai/oauth`
- Ollama pi integration `https://docs.ollama.com/integrations/pi`
- OpenCode Zen docs `https://opencode.ai/docs/zen`, `https://dev.opencode.ai/zen`
- OpenRouter free-router docs `https://openrouter.ai/docs/guides/routing/routers/free-router`,
  FAQ `https://openrouter.ai/docs/faq`
- Gemini CLI auth/quotas/ToS `https://geminicli.com/docs/get-started/authentication/`,
  `https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/quota-and-pricing.md`,
  `https://geminicli.com/docs/resources/tos-privacy`

---

## 1. Built-in providers in pi-ai and how each is authenticated

`/login` (interactive, pick provider) stores credentials in `~/.pi/agent/auth.json` (0600).
`/logout` removes them. Env vars work without `/login` (good for CI).
Resolution order (per `https://pi.dev/docs/latest/models`): runtime `--api-key` flag →
stored `auth.json` credential → `apiKey` from `models.json` → provider env var / ambient cloud credential.
A stored credential *owns* its provider: env vars are only consulted when nothing is stored
(per pi-ai README, Credential Store section). `auth.json` API-key entries can also embed
provider-scoped `env` values (e.g. Cloudflare account ID) that beat process env.

| Provider (pi provider ID where known) | API key env var | OAuth via `/login` (subscription) |
|---|---|---|
| `openai` | `OPENAI_API_KEY` | No |
| `anthropic` | `ANTHROPIC_API_KEY` (also `ANTHROPIC_OAUTH_TOKEN` as API credential, `ANTHROPIC_AUTH_TOKEN` as bearer) | **Yes — Claude Pro/Max** |
| `openai-codex` | None (OAuth only) | **Yes — ChatGPT Plus/Pro** |
| `github-copilot` | `COPILOT_GITHUB_TOKEN` (also `GH_TOKEN`/`GITHUB_TOKEN` per OAuth ref) | **Yes — Copilot subscription** (device flow, GHES domain supported) |
| `google` (Gemini API) | `GEMINI_API_KEY` | Via `google-gemini-cli` OAuth (see below), not on `google` itself |
| `google-gemini-cli` | None (OAuth only) | **Yes — Google account / Code Assist** (free or paid) |
| `google-antigravity` | None (OAuth only) | **Yes — Antigravity (Gemini 3, Claude, GPT-OSS via Google Cloud)** |
| `xai` | `XAI_API_KEY` | **Yes — Grok/X subscription** (`/login xai` → "Use a subscription") |
| `openrouter` | `OPENROUTER_API_KEY` | **Yes — PKCE flow that mints a user-controlled API key** billed from OpenRouter credits |
| `opencode`, `opencode-go` | `OPENCODE_API_KEY` | No (key only) |
| `radius` | `RADIUS_API_KEY` | **Yes — Radius gateway OAuth**; dynamic catalog cached in `~/.pi/agent/models-store.json`; custom gateways via `models.json` `"oauth": "radius"` + gateway `baseUrl` |
| `deepseek` | `DEEPSEEK_API_KEY` | No |
| `nvidia` | `NVIDIA_API_KEY` | No |
| `mistral` | `MISTRAL_API_KEY` | No |
| `groq` | `GROQ_API_KEY` | No |
| `cerebras` | `CEREBRAS_API_KEY` | No |
| `kimi-coding` (Kimi For Coding, Anthropic-compat subscription endpoint) | `KIMI_API_KEY` | No (subscription endpoint, key auth) |
| `fireworks` | `FIREWORKS_API_KEY` | No |
| `together` | `TOGETHER_API_KEY` | No |
| `baseten` | `BASETEN_API_KEY` | No |
| `huggingface` | `HF_TOKEN` | No |
| `meta` (Model API, OpenAI Responses-compat) | `META_API_KEY` | No |
| `moonshotai` / `moonshotai-cn` | `MOONSHOT_API_KEY` | No |
| `minimax` / `minimax-cn` | `MINIMAX_API_KEY` / `MINIMAX_CN_API_KEY` | No |
| `qwen-token-plan`, `-individual`, `-cn` | `QWEN_TOKEN_PLAN_API_KEY` / `QWEN_TOKEN_PLAN_CN_API_KEY` | No |
| `xiaomi` (+ token-plan `cn`/`ams`/`sgp`) | `XIAOMI_API_KEY` / `XIAOMI_TOKEN_PLAN_{CN,AMS,SGP}_API_KEY` | No |
| `zai` / `zai-coding-cn` | `ZAI_API_KEY` / `ZAI_CODING_CN_API_KEY` | No |
| `ant-ling` | `ANT_LING_API_KEY` | No |
| `vercel-ai-gateway` | `AI_GATEWAY_API_KEY` | No |
| `azure-openai-responses` | `AZURE_OPENAI_API_KEY` + `AZURE_OPENAI_BASE_URL` (or `..._RESOURCE_NAME`); opt `..._API_VERSION`, `..._DEPLOYMENT_NAME_MAP` | No |
| `amazon-bedrock` | Ambient AWS (`AWS_PROFILE`, key pair, `AWS_BEARER_TOKEN_BEDROCK`, ECS/IRSA); own login flow for bearer/profile/chain | Ambient, not OAuth |
| `google-vertex` | `GOOGLE_CLOUD_API_KEY`, or ADC (`GOOGLE_CLOUD_PROJECT`/`GCLOUD_PROJECT` + `GOOGLE_CLOUD_LOCATION`), or service-account file | Ambient (gcloud ADC), not OAuth |
| `cloudflare-ai-gateway` | `CLOUDFLARE_API_KEY` + `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_GATEWAY_ID` | No |
| `cloudflare-workers-ai` | `CLOUDFLARE_API_KEY` + `CLOUDFLARE_ACCOUNT_ID` | No |
| `llamacpp` (native llama.cpp router provider) | `LLAMA_API_KEY` (optional) + `LLAMA_BASE_URL` (default `http://127.0.0.1:8080`) | No — `/login llama.cpp` stores connection |
| `typesafe` (System One classifier, not chat) | `TYPESAFE_API_KEY` | No |

Notes:

- There is **no dedicated built-in `ollama` provider** in pi-ai's Supported Providers list; the list
  ends with "Any OpenAI-compatible API: Ollama, vLLM, LM Studio, etc." Ollama/LM Studio/vLLM are
  connected as *custom* providers in `models.json` (conventional id `"ollama"`), or via extensions.
  The pi.dev `/models` catalog filter likewise shows no `ollama`/`llamacpp` provider chips.
  By contrast `llamacpp` **is** a first-class provider with `/login llama.cpp` + `/llama` management.
- Secret-manager keys without touching disk: set a provider's `auth.json` `key` to `"!command ..."` —
  pi runs it once at first need, caches stdout for the process lifetime
  (`https://pi.dev/docs/latest/providers`).
- `pi update --models` forces a catalog refresh; cached catalogs in `models-store.json` work offline.
  Model picker (`/model`) shows only models whose provider has usable auth; `Ctrl+S` saves default,
  `Ctrl+P` cycles, `/thinking` sets reasoning level.
- `warnings.anthropicExtraUsage` setting (default true) warns when Claude subscription auth may bill
  extra usage (`https://pi.dev/docs/latest/settings`).

---

## 2. Adding a custom OpenAI-compatible or Anthropic-compatible endpoint

File: `~/.pi/agent/models.json` (user level; project config also possible — see Configuration docs).
Reloaded when `/model` opens; no restart needed. Full reference: `https://pi.dev/docs/latest/models`
(Custom Models) + `https://pi.dev/docs/latest/custom-provider` (extension API).

Supported `api` values: `openai-completions` (most compatible), `openai-responses`,
`anthropic-messages`, `google-generative-ai` (requires `baseUrl`).
Set `api` at provider level (default) or per model.

Provider keys: `baseUrl` (required for non-built-in), `api`, `apiKey`, `oauth` (currently only
`"radius"` + gateway `baseUrl`), `headers`, `authHeader` (`true` adds `Authorization: Bearer <apiKey>`
automatically), `models[]`, `modelOverrides{}`.
`apiKey`/header values support three forms: `$NAME`/`${NAME}` env interpolation, literal value
(plain uppercase strings like `MY_KEY` are literals — prefix `$` for env), `!shell command`
(resolved **at request time**, no caching/TTL).
Overriding a built-in provider needs only `baseUrl` (models + existing OAuth/key auth preserved) —
useful for routing Anthropic/OpenAI through a proxy (see §4/§7 for which proxies to point at).

Minimal example — Ollama (docs' canonical example; dummy key because Ollama ignores it but pi
requires auth before listing the model):

```json
{
  "providers": {
    "ollama": {
      "baseUrl": "http://localhost:11434/v1",
      "api": "openai-completions",
      "apiKey": "ollama",
      "models": [{ "id": "qwen2.5-coder:7b" }]
    }
  }
}
```

Robust local-server example with compat flags (docs recommend for Ollama, vLLM, SGLang — servers
that don't understand the `developer` role or `reasoning_effort`):

```json
{
  "providers": {
    "ollama": {
      "baseUrl": "http://localhost:11434/v1",
      "api": "openai-completions",
      "apiKey": "ollama",
      "compat": { "supportsDeveloperRole": false, "supportsReasoningEffort": false },
      "models": [
        {
          "id": "gpt-oss:20b",
          "name": "gpt-oss 20B (Local)",
          "reasoning": true,
          "input": ["text"],
          "contextWindow": 128000,
          "maxTokens": 32000,
          "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }
        }
      ]
    }
  }
}
```

Model keys: `id` (required, sent to API), `name`, `api` (per-model override), `reasoning`,
`input` (e.g. `["text"]` / `["text","image"]`), `contextWindow`, `maxTokens`, `compat`,
`samplingParams` (free-form object merged verbatim into every request body — e.g. llama.cpp `min_p`,
vLLM `top_k`), `cost`, `promptCache` (`{short,long}` lifetimes in seconds for cache warming),
`inputLimits` (image resize caps). New ids are added alongside built-ins; matching ids replace the
built-in entry; `modelOverrides` tweaks built-in/extension models without replacing the list
(unknown override ids are ignored).

Extension route (needs custom streaming, discovery, or auth): `pi.registerProvider()` in
`~/.pi/agent/extensions/` or `.pi/extensions/`; override-only form (`{baseUrl, headers}`) preserves
models; full form registers `{baseUrl, apiKey, api, models[]}`; factory may be async and fetch
`/v1/models` for dynamic discovery before startup finishes.
Reference: `https://pi.dev/docs/latest/custom-provider`.

---

## 3. Local models: Ollama, LM Studio, MLX, llama.cpp, vLLM

General limitations for all local backends in pi: the chat catalog only lists models with tool
calling; pi's agent loop (default tools `read, bash, edit, write`) lives or dies by reliable
function-call emission. Set `contextWindow`/`maxTokens` manually — pi cannot always discover them.
`compat.supportsDeveloperRole/supportsReasoningEffort: false` is commonly required.

### 3a. Ollama — (a) official Ollama→pi integration, (b) what it does, (c) Ollama, (d) `models.json` custom provider + extensions, (e) usefulness 5

- (b) `ollama launch pi` installs pi if needed, configures Ollama as a provider incl. web tools,
  drops into a session; `--config` configures without launching; `--model qwen3.5:cloud` runs a
  model directly. Manual setup: `http://localhost:11434/v1` + `openai-completions` + dummy key,
  default provider/model in `~/.pi/agent/settings.json`
  (`https://docs.ollama.com/integrations/pi`).
- Known-good local picks from a pi+Ollama build log (`https://github.com/eddymendez1/local-coding-agent`):
  `gemma4:e4b` (MoE ~4B active, function calling trained in, works end-to-end);
  **avoid** Gemma 3 (narrates tool calls as markdown fences — unusable);
  `qwen2.5:7b` plans OK but "describes the edit and ends the turn" in `--print` mode;
  `qwen3-coder` / `qwen2.5-coder` family recommended (also the Ollama docs' manual example uses `qwen3-coder`).
- Context: set explicitly, e.g. the build log's `gemma4:e4b` block uses
  `contextWindow: 128000, maxTokens: 8192` + compat flags off + `input: ["text","image"]`.
- (unverified) exact ceiling of Ollama's OpenAI-compat tool-call fidelity per model — treat the
  build-log ranking as anecdotal, not benchmarked.

### 3b. LM Studio — (a) LM Studio server as pi backend, (b) local REST server, (c) LM Studio, (d) `models.json` custom provider, (e) usefulness 4

- Start server in LM Studio (Server tab or `lms server start`); default base `http://localhost:1234/v1`
  (`https://lmstudio.ai/docs/developer/rest/quickstart`). Endpoints: `/v1/models`,
  `/v1/chat/completions`, `/v1/responses` (added ~v0.3.29), `/v1/messages` (Anthropic-compat),
  `/v1/embeddings` (`https://lmstudio.ai/docs/developer/openai-compat`,
  `https://lmstudio.ai/docs/developer/anthropic-compat`).
- pi config: same shape as Ollama with `"baseUrl": "http://localhost:1234/v1"`,
  `"api": "openai-completions"` (or `"anthropic-messages"` — (unverified) with pi), dummy `apiKey`.
  Any non-empty model string routes to the loaded model; `GET /v1/models` returns the ID to use.
- JIT loading means the served model can change without pi noticing — pin the model in LM Studio.
  Tool calling depends on the loaded GGUF's chat template + server support; prefer Qwen coder
  instruct models. (unverified: systematic pi×LM Studio tool-call matrix.)

### 3c. llama.cpp router — (a) native pi provider, (b) GGUF discovery + on-demand loading, (c) pi core (llama.cpp upstream), (d) core provider (`/login llama.cpp`, `/llama`, `/model`), (e) usefulness 5 for GGUF owners

- Start `llama-server` **without** `--model` (router mode): `--models-dir ~/models
  --no-models-autoload --jinja --host 127.0.0.1 --port 8080 -c 32768 -ngl 999`.
  `--jinja` enables compatible chat templates and tool calling
  (`https://pi.dev/docs/latest/llama-cpp`).
- `/login llama.cpp` stores URL/key (`LLAMA_BASE_URL`, `LLAMA_API_KEY` env alternative);
  `/llama` loads/unloads, downloads from Hugging Face (uses `HF_TOKEN` chain), shows router state;
  loaded/sleeping models appear in `/model`. Layout: single `.gguf` at top level, multimodal or
  sharded models in subdirs; restart router after adding files.
- Only provider with pi-managed model lifecycle. Limitation: single active context sizing via `-c`;
  lowering `-c`/unloading trades memory for context.

### 3d. vLLM — (a) self-hosted OpenAI-compatible server, (b) high-throughput serving, (c) vLLM project, (d) `models.json` custom provider, (e) usefulness 4

- vLLM exposes an OpenAI-compatible `/v1` (`/chat/completions`, `/models`) on its `--port`
  (default 8000): `"baseUrl": "http://localhost:8000/v1"`, `"api": "openai-completions"`,
  compat flags off as for Ollama/SGLang. `samplingParams` in `models.json` passes server knobs
  (e.g. `top_k`) verbatim. Tool calling requires a tool-capable served model + template
  (Qwen coder / Llama instruct families). (unverified: no pi-specific vLLM doc was found; the
  mapping is inferred from pi's documented OpenAI-compat path + `samplingParams` passthrough at
  `https://pi.dev/docs/latest/models`.)

### 3e. MLX / mlx-lm server, llama-swap, oMLX, MTPLX — (d) `models.json` or discovery extension, (e) usefulness 3

- `mlx_lm.server` speaks OpenAI-compat and can be pointed at like Ollama; but the build log at
  `https://github.com/eddymendez1/local-coding-agent` reports ~30% faster raw tok/s than Ollama on
  Apple Silicon **yet no pi-executable function calls for Gemma** (Qwen2.5-Coder/Qwen3-Coder have
  parsers in the mlx-lm registry — (unverified) for pi specifically).
- `pi-local-models` — (a) local-model discovery extension, (b) discovers any OpenAI-spec harness
  (llama.cpp, Ollama, oMLX, llama-swap, MTPLX) into `/models`, (c) `merken`, `npm:pi-local-models`
  (`https://pi.dev/packages/pi-local-models`), (d) extension + `local-models.json`
  (`~/.pi/agent/` or `./.pi/agent/`), (e) usefulness 4 if you juggle servers, else 2.

---

## 4. Subscription routing: what works natively, what needs a proxy, ToS caveats

### Natively supported (`/login` → OAuth, tokens in `auth.json`, auto-refresh)

- **Claude Pro/Max** (`anthropic`). Active; "Officially endorsed" framing is for Codex, not Claude.
  **Caveat (load-bearing): pi docs state third-party harness usage draws from *extra usage* billed
  per token, NOT plan limits** (`https://pi.dev/docs/latest/providers`). A Claude subscription alone
  does not give free pi-Claude traffic — budget accordingly. Env alternative: `ANTHROPIC_API_KEY`.
- **ChatGPT Plus/Pro → OpenAI Codex** (`openai-codex`). OAuth only, no env var. Serves GPT-5.x Codex
  models with extended context/reasoning; SSE/WebSocket transports. "Officially endorsed by OpenAI:
  Codex for OSS" (`https://pi.dev/docs/latest/providers`). Programmatic login also via
  `npx @mariozechner/pi-ai login openai-codex` (mintlify OAuth ref).
- **GitHub Copilot** (`github-copilot`). Device-flow OAuth incl. GitHub Enterprise Server domain
  prompt. If a model errors "not supported", enable it in VS Code Copilot Chat model selector
  (`https://pi.dev/docs/latest/providers`). Env alternative `COPILOT_GITHUB_TOKEN`.
- **Google Gemini CLI** (`google-gemini-cli`). OAuth only. Quotas (Google docs):
  Google-account/Code Assist individuals free **1,000 req/day**; AI Pro 1,500; Ultra 2,000;
  API-key free tier 250/day Flash-only; Vertex Express varies
  (`https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/quota-and-pricing.md`).
  **ToS caveat: Google states accessing the services powering Gemini CLI via third-party
  software (e.g. OpenClaw with Gemini CLI OAuth) violates terms and may suspend/terminate the
  account** (`https://geminicli.com/docs/resources/tos-privacy`). Note also Google's Jun-18-2026
  migration of unpaid/One users from Gemini CLI to Antigravity CLI with much lower free limits
  (~20/day per secondary reporting at `https://digitalnerds.in/posts/google-antigravity-cli-replaces-gemini-cli-2026`)
  — (unverified) exact current limits; re-check before relying on Gemini OAuth as free compute.
- **Antigravity** (`google-antigravity`). OAuth only; separate client creds from Gemini CLI;
  exposes Gemini 3 + Claude + GPT-OSS via Google Cloud (pi-ai `google-antigravity.ts`:
  `https://github.com/diskd-ai/pi-mono/blob/main/packages/ai/src/utils/oauth/google-antigravity.ts`).
  Same Google-ToS caution as Gemini CLI applies in spirit; plus account-ban reports against the
  *third-party* `antigravity-claude-proxy` (npm warns "Google has been issuing ToS violation bans
  on accounts connected to this proxy" — `https://www.npmjs.com/package/antigravity-claude-proxy`)
  suggest routing subscription traffic through unofficial bridges is the riskiest pattern here.
- **xAI subscription** (`xai` → "Use a subscription"). Native key path (`XAI_API_KEY`) also exists.
- **OpenRouter OAuth** — mints a real API key from credits, not metered-subscription access.
- **Radius OAuth** — pi-first gateway (`https://radius.earendil.com`), dynamic catalog.

### Needs a proxy (no native pi OAuth for the underlying subscription/CLI)

- **Claude Code CLI subscription as a backend**: pi cannot shell out to the `claude` CLI as a model.
  Direction available: run an Anthropic-compat proxy in front of *another* subscription and point
  pi's `anthropic` provider (or a custom provider) `baseUrl` at it. Candidates in §7
  (`claude-proxy`, `copilot2api`, `copilot-api`, `antigravity-claude-proxy`, `codeproxy-ai/cli`).
- **Codex CLI token reuse**: community pattern — `CLIProxyAPI` reuses the logged-in `~/.codex/auth.json`
  token and serves local OpenAI-compat endpoints; setup gist
  `https://gist.github.com/pinion05/741ae99c905551da87a2c4e9f566cdd4`. (unverified) long-term
  stability; OpenAI-side ToS posture for token reuse outside Codex CLI is unclear — treat as fragile.
- **Copilot without pi's native provider**: unnecessary — pi has native Copilot OAuth; proxies
  (`ericc-ch/copilot-api` etc.) are only useful to multiplex one Copilot sub across many tools.
- **Inverse direction** (for awareness): `jimmc414/claude_n_codex_api_proxy`
  (`https://github.com/jimmc414/claude_n_codex_api_proxy`) routes Anthropic/OpenAI API calls *to
  local CLI tools* when the key matches — i.e. lets other harnesses spend your CLI subscriptions.
  (unverified) whether it can serve pi.

---

## 5. Free-tier options with current model names

Dated 2026-09-23; free lists churn fast — re-check linked pages before depending on any ID.

- **OpenRouter free** (`openrouter`, `OPENROUTER_API_KEY` or `/login openrouter`).
  `:free` suffix per model or `openrouter/free` auto-router (filters for needed caps incl. tool
  calling) — `https://openrouter.ai/docs/guides/routing/routers/free-router`.
  Limits: 50 free req/day, 1,000/day after ≥10 credits purchased (`https://openrouter.ai/docs/faq`).
  Snapshot of `:free` IDs (explorer `https://openrouter-free-model.vercel.app/`, updated 2026-09-04):
  `inclusionai/ling-3.0-flash-fin:free`, `nvidia/nemotron-3.5-lightning:free`,
  `nvidia/nemotron-3-ultra-550b-a55b:free`, `minimax/minimax-m3:free`,
  `google/gemma-4-26b-a4b-it:free`, `google/gemma-4-31b-it:free`, `z-ai/glm-5.2:free`,
  `minimax/minimax-m2.7:free`, `nvidia/nemotron-3-super-120b-a12b:free`, `openrouter/free:free`.
  Agentic caveat: free models are often rate-limited/deprioritized; verify tool-call support per
  model on `https://openrouter.ai/models?pricing=free`.
- **OpenCode Zen free** (via pi's native `opencode` provider + `OPENCODE_API_KEY`).
  Zen is a tested-for-coding-agents gateway usable from any agent (`https://dev.opencode.ai/zen`).
  Free IDs from `https://opencode.ai/docs/zen` pricing table: `big-pickle`, `mimo-v2.5-free`,
  `ling-3.0-flash-fin-free`, `nemotron-3-ultra-free`, `nemotron-3.5-lightning-free`,
  `muse-spark-1.3-contributor-free` (+ `ox-alpha-free`, `hy3-free` in extended table).
  Per-API endpoints: `https://opencode.ai/zen/v1/responses` (OpenAI),
  `.../v1/messages` (Anthropic), `.../v1/chat/completions` (OpenAI-compat),
  `.../v1/models/<id>` (Google) — config id in OpenCode is `opencode/<model-id>`.
  **Pi applicability**: pi ships `opencode`/`opencode-go` providers keyed by `OPENCODE_API_KEY`
  (pi-ai README), so the same key should work in pi; (unverified) whether pi's bundled opencode
  catalog already contains the `-free` IDs — if not, add them via `models.json` pointing at the
  Zen endpoints above with `"apiKey": "$OPENCODE_API_KEY"` and the matching `api` type.
  Pricing note: Zen is pay-per-request at cost, $20 starting balance
  (`https://dev.opencode.ai/zen`); free models are Free/0 in the table.
- **Gemini free tier** (`google`, `GEMINI_API_KEY` from AI Studio). Unpaid API-key tier ~250
  Flash req/day; Google-account OAuth path up to 1,000/day (§4). AI Studio free-tier data may train
  models outside EU/UK/EEA (OpenRouter's 2026 free-API roundup,
  `https://openrouter.ai/blog/tutorials/free-llm-apis-compared`). Good for long context (to 1M).
- **DeepSeek** (`deepseek`, `DEEPSEEK_API_KEY`): cheapest frontier-ish API; no notable free tier —
  budget option rather than free option. (unverified: occasional platform promos.)
- **Z waistcoat / GLM**: `z-ai/glm-5.2:free` appears on OpenRouter free; Zhipu `glm-4.5-flash` free
  tier reported via third-party pi-clone docs — (unverified) for real pi; use `zai` provider or
  OpenRouter free ID instead.
- **Groq / Cerebras / NVIDIA NIM / Cloudflare Workers AI / Hugging Face** (`groq`, `cerebras`,
  `nvidia`, `cloudflare-workers-ai`, `huggingface` providers all built in): generous or rate-limited
  free/cheap tiers exist upstream; (unverified) exact current free quotas — check provider pages.
  OpenRouter's roundup notes Groq LPU speed (~320 tok/s Llama-3.3-70B) and HF's 100k+ OSS models.
- **Kimi For Coding** (`kimi-coding`, `KIMI_API_KEY`): Moonshot subscription endpoint over
  Anthropic-compat API — subscription-backed cheap coding, not free.

---

## 6. Model routing / fallback / cost-aware switching

### Built into pi core

- **Manual mid-session**: `/model` fuzzy search, `Ctrl+P` cycle, `pi --provider X --model Y`,
  `pi --models <patterns>` scoping with per-model thinking (`sonnet:high,haiku:low`),
  `enabledModels` + `/scoped-models`, `defaultProvider`/`defaultModel`/`modelThinkingLevels`
  settings (`https://pi.dev/docs/latest/settings`, coding-agent README model-selection priority).
- **Cheap model for summaries**: `session_before_compact` extension hook can supply a custom summary
  generated by *any* model — the bundled example `examples/extensions/custom-compaction.ts` uses a
  different (cheaper) model for compaction (`https://pi.dev/docs/latest/compaction`).
  `compaction.modelOverrides` tunes trigger budgets per `provider/modelId`.
- **Retry/fallback**: `retry.enabled`, `retry.maxRetries` (default 3, exponential backoff),
  provider timeout `retry.provider.timeoutMs`, `retry.provider.maxRetries` default **0** (keep 0 —
  provider retries delay pi's own quota/limit handling). No built-in cheapest-first routing or
  spillover chains — that gap is exactly what the extensions below fill.

### Community packages (each: (a) name, (b) what, (c) where/who, (d) pi mechanism, (e) usefulness 1–5 for a solo pi fork)

- (a) **pi-model-router** (b) Per-turn tier router (high/medium/low) with intent heuristics or fast
  LLM classifier, session budget caps, custom keyword rules, fallback chains, phase stickiness,
  per-tier thinking control. (c) `yeliu84`, `https://github.com/yeliu84/pi-model-router`
  (66★), `npm:@yeliu84/pi-model-router`. (d) Extension registering a logical router provider +
  `model-router.json` (global `~/.pi/agent/` or project `.pi/`). (e) **5** — the single most
  fork-worthy cost lever; study its heuristics + fallback-chain design first.
- (a) **pi-model-council** (b) Three OpenRouter models deliberate independently, a fourth synthesizes
  into a structured plan; plus single-model `/opinion` second opinions. (c) `bramburn`,
  `https://pi.dev/packages/@bramburn/pi-model-council` (v1.6.11, ~1.5k/mo).
  (d) Extension, reuses `OPENROUTER_API_KEY`, settings in `council-settings.json`.
  (e) **3** — good for high-stakes plan review; overkill per-turn (4× cost/latency).
- (a) **pi-codex-multi** (b) Multiple ChatGPT Plus/Pro Codex OAuth subs with failover pools
  (round-robin/quota-first/scheduled), quota snapshots from ChatGPT usage API, `/subs` + `/pool`
  commands. (c) fork by `thelastbodhisattva`, `https://pi.dev/packages/pi-codex-multi`.
  (d) Extension registering `openai-codex-2`, `-3`, … providers. (e) **4** if you hold ≥2 Codex
  seats; 1 otherwise. (ToS note: multi-account quota pooling looks most like the behavior vendors
  throttle — no explicit prohibition found, (unverified).)
- (a) **pi-ollama** (`@jamesjfoong/pi-ollama`) (b) Auto-discovers `ollama pull`ed models (live
  `/v1/models`, `/api/show` enrichment, offline cache), key-pool rotation with failover, `/ollama-*`
  TUI commands. (c) `jamesjfoong`, `https://github.com/jamesjfoong/pi-ollama`.
  (d) Extension overriding the `ollama` provider. (e) **4** for local-first setups.
- (a) **pi-ollama** (`@0xkobold/pi-ollama`) (b) Unified local + Ollama Cloud support with accurate
  context/vision/reasoning detection. (c) `moikapy`, `https://pi.dev/packages/@0xkobold/pi-ollama?page=11`.
  (d) Extension. (e) **3** — alternative to the above; pick one.
- (a) **codeproxy fallback field** (b) Per-upstream `fallback` + `dropImages` routing (e.g. DeepSeek →
  Kimi when images arrive). (c) `codeproxy-ai`, `https://github.com/codeproxy-ai/cli`. (d) Proxy-side
  config, transparent to pi. (e) **3** — cheapest robustness win if you already proxy.

---

## 7. Proxy bridges that can sit between a subscription/CLI and pi

Pattern: run proxy locally → point pi `baseUrl` (override `anthropic`/`openai`, or a custom
provider) at `http://127.0.0.1:PORT/v1` with matching `api` type. All are reverse-engineered unless
noted; "use responsibly to avoid account restrictions" (`ericc-ch/copilot-api` README).

- (a) **copilot-api** (b) GitHub Copilot → OpenAI (`/v1/chat/completions`, `/models`, `/embeddings`)
  + Anthropic (`/v1/messages`) server; `--claude-code` launcher, Docker/npx, manual approval mode.
  (c) `ericc-ch`, `https://github.com/ericc-ch/copilot-api` (4.1k★/662 forks, MIT).
  (d) Local proxy process; pi consumes via `models.json`. (e) **4** — most mature Copilot bridge
  (pi already has native Copilot OAuth, so value = multiplexing + Anthropic-shape access).
- (a) **copilot2api** (b) Copilot → OpenAI/Anthropic/Gemini/AmpCode endpoints incl. `/v1/responses`;
  device-flow auth, `/usage` quota endpoint, model-route aliases (incl. `codex-auto-review`).
  (c) `whtsky`, `https://pkg.go.dev/github.com/whtsky/copilot2api` (Go, single binary).
  (d) Local proxy. (e) **4** — Go binary is ops-simpler than Bun; `/v1/responses` matters for
  Codex-shaped traffic.
- (a) **Copilot_Proxy** (b) Copilot → OpenAI/Anthropic/Gemini with embedded WebUI admin.
  (c) `Open-Copilot-Proxy`, `https://github.com/Open-Copilot-Proxy/Copilot_Proxy` (Go+Vue, MIT).
  (d) Local proxy. (e) **2** — smaller community than the two above.
- (a) **copilotx** (b) Copilot → OpenAI chat + `/v1/responses` + Anthropic; device-flow login,
  auto-refresh, remote-deploy mode. (c) PyPI `copilotx`
  (`https://pypi.org/project/copilotx`). (d) Local proxy (`copilotx serve`). (e) **3** —
  pip-installable matters on constrained hosts.
- (a) **antigravity-claude-proxy** (b) Antigravity Cloud Code → Anthropic-compat API for Claude Code
  CLI / OpenClaw. (c) `badri-s2001`, `https://www.npmjs.com/package/antigravity-claude-proxy`.
  (d) Local proxy; pi would use `anthropic-messages` against it. (e) **2**, minus risk discount —
  carries the explicit Google-ban warning (§4); prefer pi's native `google-antigravity` OAuth.
- (a) **claude-proxy** (`aryan877/claude-proxy`) (b) One local Anthropic-messages server fanning out
  to Codex OAuth (GPT-5.6 Sol/Terra/Luna), Gemini OAuth, ClinePass, or plain keys; `/model` hopping
  mid-session. (c) `aryan877`, `https://github.com/aryan877/claude-proxy` (README quoted verbatim
  in research). (d) Local proxy. (e) **4** — closest to "one daemon, all my subscriptions" for pi;
  verify Codex-OAuth transport compat before committing.
- (a) **@codeproxy/cli** (b) Any Chat-Completions/Anthropic upstream → OpenAI Responses API so
  Codex/Claude-Code-shaped clients can use DeepSeek, GLM, Kimi, etc. (c) `codeproxy-ai`,
  `https://github.com/codeproxy-ai/cli`. (d) Local proxy (`npx @codeproxy/cli --base-url …
  --model … --apikey …`) + `~/.codex/config.toml` provider entry. (e) **3** — direction is
  upstream-agnostic; useful to normalize cheap providers into pi's `openai-responses` path.
- (a) **CLIProxyAPI + `~/.codex` token reuse** (b) Reuses Codex CLI's cached OAuth token to serve
  local OpenAI-compat endpoints. (c) Community gist by `pinion05`,
  `https://gist.github.com/pinion05/741ae99c905551da87a2c4e9f566cdd4`. (d) Local proxy + shell
  wiring. (e) **2** — clever, fragile, unclear ToS posture.
- (a) **claude-code-proxy** (`seanbabalala`, also `juancgarza` Go variant with dashboard) (b) Anthropic
  Messages ↔ OpenAI chat/completions translation for gateways/observability.
  (c) `https://github.com/seanbabalala/claude-code-proxy`,
  `https://github.com/juancgarza/claude-code-proxy`. (d) Local proxy. (e) **2** — building-block
  grade, not a subscription source.

## 8. What this means for a solo personal fork

1. Ship `models.json` recipes first: Ollama, LM Studio, vLLM, one Copilot-bridge, one Zen-free
   block — zero code, all verified above.
2. Default local ladder: `qwen3-coder` (Ollama/LM Studio) → `gpt-oss:20b` (reasoning) → hosted
   fallback; keep compat flags off on every local provider.
3. Cost ladder: OpenRouter `:free`/Zen-free for spikes → `deepseek`/`zai` cheap → subscription
   OAuth (Codex/Copilot; Claude-sub only if you already pay extra-usage) → API keys.
4. Fork `pi-model-router`'s tier+fallback idea into core before building a council — per-turn routing
   saves money every session; councils only on `/plan`-grade decisions.
5. Heed the two red flags: Claude-sub traffic bills as extra usage, and unofficial Google bridges
   risk account bans — native `google-antigravity` OAuth > `antigravity-claude-proxy`.
