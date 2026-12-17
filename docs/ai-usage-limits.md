# AI usage and limits

Phase 6c adds a user-facing usage dashboard and an account-owned rolling token budget. It does not expose provider keys, ciphertext, raw response headers, prompts, provider response text, or provider error text.

## Verified provider reporting (checked 2026-12-16)

- **Groq** documents `x-ratelimit-limit-requests` (requests per day), `x-ratelimit-limit-tokens` (tokens per minute), matching `remaining-requests` and `remaining-tokens` headers, and `x-ratelimit-reset-requests` / `x-ratelimit-reset-tokens` duration values such as `2m59.56s` and `7.66s`. `retry-after` is documented for 429 responses and is expressed in seconds. [Groq rate limits](https://console.groq.com/docs/rate-limits)
- **OpenAI** documents the `x-ratelimit-limit-requests`, `x-ratelimit-remaining-requests`, `x-ratelimit-reset-requests`, and corresponding `tokens` headers. Reset values are durations such as `1s` or `6m0s`; `Retry-After` may be present on temporary 429 or 503 responses. [OpenAI rate limits](https://developers.openai.com/api/docs/guides/rate-limits)
- **Anthropic** documents `anthropic-ratelimit-requests-limit`, `-remaining`, and `-reset`, and corresponding `tokens` headers. Reset values are RFC 3339 timestamps. It also documents `retry-after` in seconds, though it is not present on every 429. Token remaining may be rounded. [Anthropic rate limits](https://platform.claude.com/docs/en/api/rate-limits)
- **Mistral** documents `Retry-After`, `x-ratelimit-limit-*`, and `x-ratelimit-remaining-*` response headers. Its error glossary gives `x-ratelimit-limit-req-minute` as a concrete example; header availability and windows depend on the applied endpoint/model limits. [Mistral error glossary](https://docs.mistral.ai/resources/error-glossary), [Mistral limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/)
- **Gemini** documents quotas and rate-limit details in AI Studio, but its API documentation does not define a usable response-header contract for per-key limits. The dashboard therefore says that provider-reported limits are unavailable unless a usable normalized header snapshot exists. [Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)
- **OpenRouter** supports `GET https://openrouter.ai/api/v1/key`. The documented `data` fields include `limit`, `limit_remaining`, `limit_reset`, `usage`, `usage_daily`, `is_free_tier`, and `free_model_daily_requests` (`limit`, `remaining`, `used`). The legacy `rate_limit` field is deprecated and ignored. [OpenRouter current key](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key)

## Account rolling budget

`AI_DAILY_TOKEN_LIMIT` is the default 24-hour budget (300,000 tokens). `AI_DAILY_TOKEN_LIMIT_MAX` is the maximum account override (5,000,000 by default and must be at least the default). The database allows a nullable per-user override between 1,000 and 100,000,000; the configured maximum still caps the effective value. Null uses the default.

The budget is rolling, not midnight-based. At 14:10, a successful request recorded at 14:05 yesterday leaves the window at 14:05 today. Failed provider attempts do not count. The dashboard shows current use, remaining tokens, the next usage row's release, the last row's full reset, and when enough old usage expires to fall below an exhausted limit. A per-minute request counter is a Redis fixed window shared by API and worker processes; it expires 60 seconds after its first request. If Redis is unavailable, generation is allowed and a content-free warning is rate-limited to once per process per minute; the database budget check remains active.

## Provider snapshots and privacy

Provider responses are reduced immediately to a fixed allowlist of nonnegative numbers, reset timestamps, a source label, and capture time. Header snapshots are kept in Redis for seven days under `ai:limits:<provider-config-id>`. They never contain raw header names or values. OpenRouter key information uses the same snapshot key and a fixed `api/v1/key` path, and only the documented numeric/boolean/reset fields are retained. Redis snapshot failures do not fail provider calls. The OpenRouter refresh endpoint is available only when the parsed hostname is exactly `openrouter.ai`.

Dashboard queries are scoped to the signed-in user and bounded to a fixed set of database queries. Usage aggregates contain counts and token totals only. `GET /ai/usage` is unchanged.

## API

All routes require a session and return `Cache-Control: no-store`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/ai/limits` | Effective budget, rolling-window releases, request count, configured-provider usage and sanitized provider snapshots. |
| `PUT` | `/api/v1/ai/settings` | Set `{ "dailyTokenLimit": 120000 }` or reset with `{ "dailyTokenLimit": null }`; requires Origin and CSRF. |
| `POST` | `/api/v1/ai/providers/:id/limits/refresh` | Refresh OpenRouter key information; requires Origin and CSRF, limited to six calls per minute per user. Other provider hosts return `{ "supported": false }`. |

The existing `GET /api/v1/ai/usage` response remains unchanged. Provider-reported usage is a provider snapshot and is not an accounting or billing statement. These limits responses never include an API key, ciphertext, raw headers, raw provider response, prompt, or provider error text.

## Deliberately not shown

The dashboard does not estimate money spent for providers that do not publish key-level credit data, combine provider account quotas, or treat a provider snapshot as a billing guarantee. It does not retain request/response bodies or expose raw header values. Gemini's quotas remain visible in its provider console rather than through API response headers.
