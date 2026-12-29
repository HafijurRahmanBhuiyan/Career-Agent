# AI providers

Phase 6 adds encrypted provider configuration and an internal routing layer. The HTTP API manages provider records, runs a fixed connection check, and reports token usage. It does not accept arbitrary prompts and has no generic model-generation endpoint.

Phase 12 adds the internal `assistant` feature through `AiService.generate`. This preserves configured provider fallback, usage rows, per-user daily token limits and timeout handling. The assistant graph does not call LangChain model providers directly.

## Architecture

`AiProviderConfigService` stores owner-scoped provider settings and encrypts API keys through `EncryptionService`. Keys and ciphertext are write-only: list and mutation responses expose only `hasKey` and the final four characters. Saving a provider re-encrypts an existing key if its key id is no longer current. Catalog defaults apply only when a provider is created; already saved providers keep their saved model until the user changes it.

`AiService.generate(userId, input)` is the internal generation entry point for later features. It checks the shared Redis per-minute request counter and the user's effective rolling 24-hour token budget (account override or configured default), selects enabled keyed providers by priority, and uses LangChain chat adapters for OpenAI-compatible APIs and Anthropic, plus the Gemini REST API. The adapters use the guarded outbound fetch and disable library retries where applicable. The router owns bounded attempts, per-request and total timeouts, fallback, and a per-provider circuit breaker (three consecutive failures open it for 60 seconds; one trial is allowed after that).

Interactive calls use `AI_REQUEST_TIMEOUT_MS` (30 seconds by default) and `AI_TOTAL_TIMEOUT_MS` (60 seconds). Batch calls can pass per-call `timeoutMs` and `totalTimeoutMs`; the router clamps those to `AI_BATCH_REQUEST_TIMEOUT_MS` (90 seconds by default) and `AI_BATCH_TOTAL_TIMEOUT_MS` (180 seconds). Batch settings accept 5 seconds through 5 minutes, and total must be at least the per-attempt timeout. Repository analysis uses the batch settings; CV improve/tailor and provider Test keep the interactive timeouts.

Repository analysis, CV improve, and CV tailor request low reasoning effort. Provider-specific parameters are added only where the provider documentation supports them; all other models receive no additional reasoning fields. Groq's GPT-OSS models are a good first choice for JSON work when low latency matters: Groq documents a `reasoning_effort` control for GPT-OSS 20B/120B, accepts `low`, `medium`, or `high`, and describes its inference speed as suited to low-latency reasoning. This is not a guarantee of valid JSON; the application still validates generated content.

The repository-analysis worker may wait up to 180 seconds for the total AI call. BullMQ's Node worker renews job locks while an async processor is running; its default lock duration is 30 seconds and renewal interval is typically half the duration. The processor awaits network I/O rather than blocking the Node event loop, so lock renewal continues during a long provider call. No lock-duration override is needed for this timeout class. If CPU-heavy synchronous analysis is introduced later, it must be moved off the event loop or the lock-renewal behavior revisited. [BullMQ lock and stalled-job notes](https://docs.bullmq.io/bull/important-notes)

### Assistant streaming (verified 2026-12-27)

`AiService.generate` accepts optional `onDelta`, `onReset` and `streamIdleTimeoutMs`. Streaming is used only by the assistant's final-capable agent call path; all other features remain unchanged. Official documentation checked on **2026-12-27**:

- **OpenAI Chat Completions** ([API reference](https://platform.openai.com/docs/api-reference/chat/create)): `stream: true` returns SSE `data:` frames whose `choices[].delta.content` carries incremental text and ends with `data: [DONE]`. `stream_options: { include_usage: true }` adds a final chunk with empty `choices` and `usage`.
- **Groq** ([API reference](https://console.groq.com/docs/api-reference)): OpenAI-compatible `stream: true` SSE frames, `[DONE]` terminator, and documented `stream_options.include_usage`.
- **Mistral** ([known limitations](https://docs.mistral.ai/resources/known-limitations)): OpenAI-compatible SSE streaming and documented `stream_options.include_usage` final usage chunk.
- **Cerebras** ([chat completions](https://inference-docs.cerebras.ai/api-reference/chat-completions), [streaming](https://inference-docs.cerebras.ai/capabilities/streaming)): supports `stream: true` SSE without a documented `stream_options.include_usage` contract. Its docs state `response_format: { type: "json_object" }` is incompatible with `stream: true`, so the adapter skips `response_format` for Cerebras while streaming.
- **OpenRouter** ([usage accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting)): `stream_options.include_usage` is deprecated/no-op; the adapter does not send it.
- **Gemini** ([generateContent](https://ai.google.dev/api/generate-content), [streamGenerateContent](https://ai.google.dev/api/generate-content/stream-generate-content)): `models/<id>:streamGenerateContent?alt=sse` emits SSE frames with `candidates[].content.parts[].text`, `candidates[].finishReason`, and `usageMetadata`. The adapter reads those fields from the streamed frames.
- **Anthropic** ([streaming](https://platform.claude.com/docs/en/build-with-claude/streaming)): documents SSE `message_start` / `content_block_delta` frames; this adapter does not implement Anthropic streaming and emits one final delta instead.

`stream_options.include_usage` is sent only for `api.openai.com`, `api.groq.com`, and `api.mistral.ai`. When a stream does not provide usage, `AiService` falls back to `estimateTokens`, so exactly one `ai_usage_records` row is still written per logical call; finish reason and provider fallback/timeout behavior are preserved. `ASSISTANT_STREAM_IDLE_MS` (default 30000, range 5000–120000) bounds gaps between provider chunks; `AiService`'s abort is authoritative and passes `idleMs + 2000` to the SSE reader. `onReset` fires before a jsonMode HTTP 400 retry, provider fallback after emitted text, or graph corrective retry.

### Assistant JSON mode (verified 2026-12-26)

The assistant graph requests `jsonMode: true` for protocol replies. `AiService` applies JSON mode only for verified provider shapes and retries the same provider once without `jsonMode` on HTTP 400 before normal fallback; unsupported provider+model combinations are remembered in Redis for 1 hour (`ai:json-mode-unsupported:<providerConfigId>:<model>`).

- **OpenAI Chat Completions** (`api.openai.com`): official API reference documents `response_format` as text / JSON schema / JSON object (`{ "type": "json_object" }`). The adapter sends `modelKwargs.response_format = { type: "json_object" }` only on the verified OpenAI host.
- **Groq OpenAI-compatible API** (`api.groq.com`): official Groq Structured Outputs docs (checked 2026-12-26) document JSON structured output support and list `openai/gpt-oss-20b` / `openai/gpt-oss-120b` among supported models for strict structured outputs. The adapter enables `response_format: { type: "json_object" }` only on the verified Groq host for those verified model IDs (`openai/gpt-oss-20b`, `openai/gpt-oss-120b`); other Groq models do not get JSON mode automatically.
- **Mistral / Cerebras OpenAI-compatible APIs** (`api.mistral.ai`, `api.cerebras.ai`): OpenAI-compatible `response_format: { type: "json_object" }` is sent only on these verified hosts (OpenAI-compatible chat completions shape). No custom/OpenRouter/unknown base URLs.
- **Gemini GenerateContent** (`generativelanguage.googleapis.com`): official GenerateContent reference documents `generationConfig.responseMimeType` and states `application/json` produces JSON response candidates. The adapter sets `generationConfig.responseMimeType = "application/json"` only when `jsonMode` is requested and keeps existing Gemini thinking config (`geminiThinkingConfig`) in the same `generationConfig` object.
- **Anthropic / custom OpenAI-compatible / OpenRouter-style hosts**: JSON mode is not enabled by this adapter.

Invalid/empty assistant replies log content-free diagnostics (`requestId`, `stage=agent`, `reason`, `finishReason`, `outputTokens`, `attempt`, `providerKind`, `model`). `ASSISTANT_DEBUG_REPLIES` defaults to `false`, is rejected when `NODE_ENV=production`, and when enabled logs only invalid replies as `DEV ONLY` with 300-char truncation and redaction of emails/phone numbers/token-like strings >=20 chars. No prompts, tool output, or full model replies are logged by default.

Provider reasoning request parameters were checked against official documentation on **2026-12-17**:

- **Gemini GenerateContent** documents `generationConfig.thinkingConfig.thinkingLevel` for supported Gemini 3 models. The adapter sends `thinkingLevel: "low"` only for model ids whose official supported-level table includes `low` (currently Gemini 3.8 Flash, 3.6 Flash, 3.5 Flash Lite, 3.1 Pro Preview, 3.1 Flash Lite, 3 Flash Preview, and 3 Pro Preview). The docs say Gemini 3 does not use `thinkingBudget`; Gemini 2.5 uses `thinkingBudget` instead. The currently documented Gemini 2.5 Flash Lite budget range starts at 512; the adapter uses 1024 for its low-effort request. Unsupported or unlisted Gemini model ids receive no thinking configuration. [Gemini GenerateContent thinking controls](https://ai.google.dev/gemini-api/docs/generate-content/thinking)
- **Groq Chat Completions** documents `reasoning_effort` values `low`, `medium`, and `high` for `openai/gpt-oss-20b` and `openai/gpt-oss-120b`. The adapter sends `reasoning_effort: "low"` only for those verified model ids, when the configured base URL hostname is exactly `api.groq.com`. This also satisfies the `openai/gpt-oss` model-id prefix requirement. Other GPT-OSS variants, Groq models, Groq-compatible services, and all other providers receive no such field. [Groq reasoning controls](https://console.groq.com/docs/reasoning), [Groq API reference](https://console.groq.com/docs/api-reference)

The Providers page shows account usage, per-provider request/token/failure aggregates, and sanitized provider-reported limits. `GET /api/v1/ai/limits` leaves `/ai/usage` unchanged. Provider headers are reduced to allowlisted numeric values and reset timestamps and stored in Redis for seven days; OpenRouter key limits can be refreshed only for the exact `openrouter.ai` hostname. See [AI usage and limits](ai-usage-limits.md) for the verified header contracts and budget behavior.

Reasoning models can spend a large share of their output-token budget on hidden reasoning, leaving too little room for a structured JSON answer. Repository analysis therefore defaults to `ANALYSIS_MAX_OUTPUT_TOKENS=6000` (configurable from 500 to 16000) and makes one bounded in-job retry when a provider reports a cut-off response or invalid JSON/schema, with a short corrective instruction. Provider finish reason and output-token count are logged without response text. For strict JSON tasks, a non-reasoning model is generally more reliable.

The CV suggestion feature uses generation features `cv-improve` and `cv-tailor`. It sends a minimized CV payload and optional job description for suggestions only; user-reviewed changes are saved through the CV API. The background GitHub repository analysis uses the `repo-analysis` feature with a low temperature and bounded output; source files and README are redacted and treated as untrusted data, and results are grounded before storage. LinkedIn writing uses `linkedin-post-repo`, `linkedin-post-notes`, and `linkedin-post-polish`, at temperature 0.5, at most 1500 tokens, and low reasoning effort. It sends only a saved repository analysis payload, notes, or editor draft according to the mode. Generated output is validated and saved only as an AI-marked draft; polish returns editor text without saving. No generation endpoint approves or publishes. See [LinkedIn](linkedin.md).

Every provider attempt writes an `ai_usage_records` row with token counts (estimated from characters divided by four when the provider omits usage), latency, outcome, error code and request id. Prompts and responses are never persisted. Provider errors are reduced to internal codes before they reach logs or API responses.

All outbound requests pass through the DNS and IP guard in `backend/src/modules/ai/net/`. It requires HTTPS except for explicitly enabled private development endpoints, rejects credentials, non-default ports and private/special-use addresses, pins the validated DNS address for the connection, disables redirects, sets timeouts, and caps response size. Built-in URLs are fixed; custom OpenAI-compatible URLs are checked both when saved and when called.

The pinned DNS callback follows Node's lookup contract: `all: true` returns an address array, while the default form returns one address and family; a mismatched requested family returns `ENOTFOUND`. Provider errors retain up to five cause levels for safe mapping: transport failures map to `NETWORK`, abort/timeouts to `TIMEOUT`, and nested `AiProviderError` values keep their code.

The only provider call exposed over HTTP is `POST /api/v1/ai/providers/:id/test`. It sends the fixed message “Reply with the single word OK.” to one selected provider, with a small token limit. No request DTO accepts prompt content.

## Verified built-in catalog

Endpoints and suggested model IDs were checked against official provider documentation on **2026-12-09**. Suggested IDs can be retired by their providers; users can enter another model id in the Providers page.

| Provider | API base URL | Default model | Suggested models | Official documentation |
| --- | --- | --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `gpt-6.2-sol` | `gpt-6.2-astra`, `gpt-6-luna` | [Models](https://developers.openai.com/api/docs/models), [API reference](https://platform.openai.com/docs/api-reference) |
| Anthropic | `https://api.anthropic.com` | `claude-sonnet-5` | `claude-opus-5`, `claude-haiku-4-5-20251001` | [Models and deprecations](https://docs.anthropic.com/en/docs/about-claude/model-deprecations), [SDK overview](https://platform.claude.com/docs/en/cli-sdks-libraries/overview) |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta` | `gemini-3.5-flash` | `gemini-3.7-flash`, `gemini-3.5-flash-lite` | [Models](https://ai.google.dev/gemini-api/docs/models) |
| Groq | `https://api.groq.com/openai/v1` | `openai/gpt-oss-120b` | `openai/gpt-oss-20b`, `llama-3.3-70b-versatile` | [Models](https://console.groq.com/docs/models) |
| Mistral | `https://api.mistral.ai/v1` | `mistral-small-latest` | `mistral-medium-latest`, `mistral-large-latest` | [Models](https://docs.mistral.ai/models), [migration guide](https://docs.mistral.ai/resources/migration-guides) |
| Cerebras | `https://api.cerebras.ai/v1` | `qwen-3.8-27b` | `gpt-oss-120b`, `gemma-4-31b` | [API overview](https://inference-docs.cerebras.ai/), [OpenAI compatibility](https://inference-docs.cerebras.ai/resources/openai), [model selection](https://inference-docs.cerebras.ai/models/choose-a-model) |

Google's current [Gemini deprecation schedule](https://ai.google.dev/gemini-api/docs/deprecations) says `gemini-2.5-flash` API requests route to `gemini-3.5-flash-lite`, `gemini-3.5-flash` routes to `gemini-3.6-flash`, and `gemini-3.7-flash` routes to `gemini-3.8-flash`. The catalog keeps the requested model IDs as suggestions; confirm the behavior against the active model list for your account.

The dependency versions installed for this phase are `@langchain/core` 1.5.2, `@langchain/openai` 1.8.6, `@langchain/anthropic` 1.6.7, `@langchain/google-genai` 2.3.8, and `undici` 8.14.1.

Gemini requests use the `/v1beta` API path and send the API key in the `x-goog-api-key` header. Mistral large models may require a paid plan; a structured `tier_not_allowed` response is reported as “Model not on your plan.”

## Provider error codes

| Code | Meaning |
| --- | --- |
| `AUTH_FAILED` | Provider rejected credentials or access (401/403) |
| `QUOTA_EXCEEDED` | Account has no usable credit or billing quota |
| `MODEL_NOT_ALLOWED` | The selected model is not available on the account's plan |
| `RATE_LIMITED` | Provider rate limit (429) |
| `MODEL_NOT_FOUND` | Model is unavailable (404/model error) |
| `BAD_REQUEST` | Provider rejected request parameters |
| `PROVIDER_ERROR` | Provider server error (5xx) |
| `TIMEOUT` | Provider request exceeded its timeout |
| `NETWORK` | DNS or transport failure |
| `BLOCKED_URL` | URL or redirect failed outbound safety checks |
| `UNKNOWN` | Other provider failure |

## Troubleshooting

| Status label | Meaning | What to do |
| --- | --- | --- |
| Key rejected | Credentials or access were rejected | Check the key, account access, and selected provider |
| No credit or quota (HTTP 402) | Provider reports exhausted credit or no API budget | Add credit, enable billing/API budget, or select another provider |
| Model not on your plan | The model requires a different plan or permission | Choose a model included in your plan or upgrade the plan |
| Rate limited | Request rate limit was reached | Wait for the limit to reset or reduce request frequency |
| Model not found | The model ID is unavailable to this account; Gemini IDs must not include a leading `models/` prefix | Choose a model from the provider's current model list and enter the bare model ID |
| Model not found for Gemini | The model may be retired for new users | Pick another model from the model list |
| Request rejected | The provider rejected request parameters | Review the model and request configuration |
| Not reachable | Provider, network, or timeout failure | Check provider availability and network settings |
| Blocked URL | The endpoint failed outbound URL safety checks | Use a permitted HTTPS endpoint or the local development setup below |

## Local OpenAI-compatible router

For local development only, set `AI_ALLOW_PRIVATE_BASE_URLS=true` and use `http://127.0.0.1:<port>/v1` as the custom base URL. Prefer `127.0.0.1` so an IPv4-only router is reached even when `localhost` resolves to IPv6 first. Private and HTTP endpoints are rejected in production; this setting cannot enable them there.

Fallback continues for transient, model, credential, and URL failures. `BAD_REQUEST` advances once without marking the provider as misconfigured. When all candidates fail, the response is `AI_UNAVAILABLE` and contains only attempt error codes. Request and daily token caps return `AI_LIMIT_REACHED`; no configured provider returns `AI_NOT_CONFIGURED`.

Provider defaults are suggestions; users can override the model per provider. Verify against the provider's model list. Provider error mapping uses structured status, code, type, and reason fields; it does not retain or log provider error text. DNS lookups are pinned to a validated address, and the connection lookup supports both Node's single-address and `all: true` callback contracts.

In development only, `UNKNOWN` provider failures include a truncated message and three sanitized stack locations; the API key and long token-like strings are redacted. Production and test logs omit these debug fields.

### Email classification (`email-classify`)

The `email-classify` feature extracts career-related signals from incoming Gmail messages. It is invoked by the `GmailProcessor` at `backend/src/modules/gmail/gmail.processor.ts:88-91` with a system prompt that instructs the model to output exactly one JSON object:

```
{"isCareerRelated":boolean,"category":"INTERVIEW|ASSESSMENT|OFFER|APPLICATION_UPDATE|REJECTION|OTHER_CAREER","company":string|null,"summary":string,"actionRequired":boolean,"actionText":string|null,"importantDates":[{"label":string,"dateText":string,"iso":string|null}]}
```

**Prompt format**: system instruction + user prompt with `Today: <ISO date>\n<email body truncated to GMAIL_BODY_CHARS chars>`. The email body sent to the AI includes sender display name/address, subject, received date, and capped plain-text body (max `GMAIL_BODY_CHARS` characters). Never sent: other headers, Gmail IDs, attachment names/data, OAuth tokens.

**Validation**: `validateEmailClassification` (`gmail.helpers.ts:414`) runs the AI response through these checks:
- `isCareerRelated` must be `true`; otherwise the message is marked as seen and skipped
- `category` must be a valued enum member; fallback summary is used
- `company` is kept only if it appears verbatim (case-insensitive) in the source
- `summary` sentences containing digits, URLs, or emails not present in the source are dropped; control chars/HTML/markdown links are stripped
- `importantDates` are kept only when `dateText` appears verbatim in source (normalized whitespace/case) and has a label; `iso` is kept only when parseable, within -1y..+2y of today, and day+month evidence appears in `dateText`
- Empty `summary` after cleaning => fixed neutral category fallback
- JSON retry: one re-attempt on invalid JSON; if still invalid, the message is marked as seen and skipped

**Token budget**: each classification call consumes from the user's effective 24-hour rolling token budget (configurable 1–100_000 tokens, default 1000). The per-minute Redis counter also limits requests. Failed or retried calls that exceed the budget return `AI_LIMIT_REACHED`; transient errors retry with exponential backoff up to 2 attempts.

**Storage**: Only validated fields are persisted to `email_messages`: category, company, summary, importantDates, actionRequired, actionText, handled=false, providerKind, model, classifiedAt. The email body, snippet, and attachments are **never** stored. See [database](database.md) for the schema.

Every provider attempt writes an `ai_usage_records` row with token counts (estimated from characters divided by four when the provider omits usage), latency, outcome, error code and request id. Prompts and responses are never persisted. Provider errors are reduced to internal codes before they reach logs or API responses.

See [helpers](helpers.md) for the `validateEmailClassification` implementation and [database](database.md) for the schema.

## Verification

`backend/src/modules/ai/ai.service.spec.ts` covers fallback, usage privacy and limits; the network guard and circuit breaker have focused unit suites. `backend/test/ai.e2e-spec.ts` exercises the real adapter and database when Docker and the test database are available. The Providers API adapter has Vitest coverage for mapping, write-only key handling and error notices.
