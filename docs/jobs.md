# Job discovery

Provider facts below were verified against the providers' published documentation on **2026-12-12**. These public feeds can change; provider status and job availability are best-effort.

## Providers and terms

- **Adzuna** uses `GET https://api.adzuna.com/v1/api/jobs/{country}/search/{page}`. The `app_id` and `app_key` are query parameters and are never returned to the browser or logged. The API returns a `results` array; fields used here include `id`, `title`, `company.display_name`, `location.display_name`, `description`, `redirect_url`, `created`, salary bounds, `salary_is_predicted` and contract fields. Search sends `what`, `where`, `results_per_page=20`, and optional `salary_min`; profile searches additionally send profile skills through the documented `what_or` any-keywords parameter. The public search specification currently does not state a numeric maximum for page size; this app deliberately requests 20. The numeric free-plan rate limit is shown in an account portal rather than the public docs, so this app treats it as unknown, caches results and handles HTTP 429. Bangladesh is not in the documented country route allowlist. Supported country codes are `gb`, `us`, `at`, `au`, `be`, `br`, `ca`, `ch`, `de`, `es`, `fr`, `in`, `it`, `mx`, `nl`, `nz`, `pl`, `sg`, and `za`. Adzuna's attribution terms require a linked Adzuna label at least 116×23 pixels; each Adzuna card therefore includes a “Jobs by Adzuna” link.
- **Arbeitnow** uses `https://www.arbeitnow.com/api/job-board-api` without a key. Its `data` entries include `slug`, `company_name`, `title`, HTML `description`, `remote`, `url`, `created_at` (Unix seconds), `tags`, `job_types`, and `location`. The feed is updated hourly, is ordered by creation time, and is largely Germany/Europe focused. The app requests page 1 and filters locally. Results link directly back to the listing, as required by Arbeitnow's terms; keep usage conservative.
- **Remote OK** uses `https://remoteok.com/api` without a key. The first array item is a legal notice; the rest are jobs with fields such as `id`, `position`, `company`, `location`, `tags`, HTML `description`, `url`, `date`, and salary bounds. Its notice requires a normal followed link to the original Remote OK job URL and source attribution; links must not use `nofollow`. Do not use the Remote OK logo. Its robots.txt crawl delay is one second; this app enforces a stricter shared 1.5 second delay and single-flight feed request.

Sources: [Adzuna overview](https://developer.adzuna.com/overview), [Adzuna search docs](https://developer.adzuna.com/docs/search), [Adzuna interactive API/OpenAPI](https://developer.adzuna.com/activedocs/), [Adzuna API terms](https://developer.adzuna.com/docs/terms_of_service), [Arbeitnow API documentation](https://www.arbeitnow.com/blog/job-board-api), [Arbeitnow terms](https://www.arbeitnow.com/terms), [Remote OK API notice](https://remoteok.com/api), [Remote OK legal](https://remoteok.com/legal), and [Remote OK robots.txt](https://remoteok.com/robots.txt).

## Search and matching

`GET /api/v1/jobs/search` combines up to 20 jobs per source, de-duplicates by normalized title, company and location, then returns at most 60. Deep pagination is deferred. A blank keyword uses profile discovery: providers keep jobs matching any stopword-filtered headline token or any of the top five skill phrases; the deterministic match score ranks the results. Adzuna receives the headline through `what` and skills through its documented `what_or` parameter. Explicit user keywords retain all-word matching. Cache keys include the search mode and normalized provider parameters and are stored in Redis for `JOBS_CACHE_TTL_SECONDS` (default 900 seconds). A failed provider can fall back to its retained stale cache. Every displayed item is separately cached for 24 hours so save requests can refer to a provider item without sending a client snapshot. Redis outages bypass search caching; saving returns 503 if Redis is unavailable.

Matching is deterministic and uses only the session user's profile. Score is `round(60 × min(6, matched skills) / 6 + 30 × headline token overlap + 10 × location/remote credit)`. Headline overlap is the fraction of distinct non-stopword headline tokens also present in the job title. Remote jobs receive full location credit; otherwise a case-insensitive profile-location match is used. Skill matching uses whole words/phrases after Unicode NFKC normalization and a small alias table (`js/javascript`, `ts/typescript`, `node/node.js/nodejs`, `reactjs/react`, `postgres/postgresql`, `k8s/kubernetes`). Short skills such as C, R and Go require an exact tag or a standalone capitalized occurrence. No profile headline and no skills yields `score: null` with a profile hint.

HTML descriptions are stripped and reduced to plain text on the server, with scripts removed, entities decoded, whitespace collapsed, and a 5000-character cap. Invalid non-HTTP(S) job links and jobs without a title or URL are discarded. Search terms, response bodies, job text, saved notes, and Adzuna credentials are excluded from application logs and public errors.

Salary bounds that are zero, negative, non-finite or non-numeric are treated as missing; if only one valid positive bound remains, only that bound is shown. Adzuna's `salary_is_predicted` flag marks its salary as estimated. Remote OK job links use `rel="noopener"` only so they remain followed links and retain the referrer; links from other sources use `rel="noopener noreferrer"`.

## Saved and tracked jobs

All routes require a session; writes also require the existing Origin and CSRF checks. The user id always comes from that session. `POST /api/v1/jobs/saved` accepts only `{source, externalId}`; the server loads its normalized snapshot from the short-lived Redis item cache. Repeated saves are idempotent. A user can save at most 200 items. `GET /api/v1/jobs/saved` optionally filters by `status`. `PATCH /api/v1/jobs/saved/:id` changes status and/or up to 4000 characters of private notes. `DELETE` removes the caller's item. Foreign ids return 404. User deletion cascades saved jobs.

`JOBS_REQUESTS_PER_MINUTE` (default 20) limits search requests per user. Provider HTTP calls use an 8-second default timeout, JSON content type, a 3 MB response cap, `CareerAgent/1.0`, and reject redirects. `ADZUNA_APP_ID` and `ADZUNA_APP_KEY` must be configured together. Provider base URL overrides are accepted only outside production for local tests.

Provider timeouts are classified from fetch and response-body error cause chains; tests clear only `jobs:v1:*` cache keys with Redis `SCAN` and reset the in-memory Remote OK feed state.

### API reference

| Method and route | Inputs | Result |
| --- | --- | --- |
| `GET /api/v1/jobs/search` | `q` and `location` (0–100 chars), `remoteOnly`, comma-separated `sources` (default all), Adzuna `country` (default `gb`), optional integer `salaryMin`, and `sort=match|date` | `{jobs, sources, queryFromProfile, total}`; each job includes normalized fields, `sourceName`, `attributionUrl`, `score`, `matchedSkills`, `reasons`, and `saved` |
| `POST /api/v1/jobs/saved` | `{source, externalId}` only | `201` for a new saved snapshot, `200` when already saved; `409` if the item cache has expired |
| `GET /api/v1/jobs/saved` | Optional `status` enum filter | `{items}` ordered by latest update |
| `PATCH /api/v1/jobs/saved/:id` | At least one of `{status, notes}` | Updated caller-owned item; foreign ids are `404` |
| `DELETE /api/v1/jobs/saved/:id` | No body | `204`; foreign ids are `404` |

All success and error responses use `Cache-Control: no-store`. Unknown query/body fields are rejected. Error codes reused by this API include `VALIDATION_ERROR`, `RATE_LIMITED`, `CONFLICT`, `LIMIT_REACHED`, `NOT_FOUND`, and `SERVICE_UNAVAILABLE`.

## Deferred

Deep pagination, AI skill-gap analysis, alerts, and background refresh are outside this phase. Matching does not claim missing skills or infer qualifications.
