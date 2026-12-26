# Database and local infrastructure

The database schema includes authentication, the career profile, snapshot-based CV storage, AI provider configuration and usage, user-owned saved jobs, GitHub OAuth connections and public repository snapshots, LinkedIn post drafts and publishing history, and Gmail inbox synchronization alongside the PostgreSQL and Redis foundation.

Migration `20261224000000_add_assistant` adds `assistant_conversations`, `assistant_messages`, the `AssistantRole` enum and `assistant_settings`. User and conversation foreign keys cascade on deletion. Constraints reject blank titles, message lengths outside 1–8000 characters, and non-array tool/action JSON. Per-user conversation and per-conversation message caps are enforced under a PostgreSQL advisory transaction lock. Tool results are not persisted in assistant message metadata.

## Versions

| Component | Version |
| --- | --- |
| PostgreSQL image | `postgres:18.7` |
| Redis image | `redis:8.12.0` |
| Prisma CLI / Client | `7.10.1` |
| `pg` driver | `8.23.1` |
| `ioredis` | `6.1.1` |

The backend targets Node.js 24 (see `backend/.nvmrc`) and requires Node.js 24.9 or newer because NestJS 12 packages are ESM-only.

## Local services

The root `docker-compose.yml` defines only `postgres` and `redis` in the `career-agent` Compose project. Both publish ports on `127.0.0.1` only and use named volumes. Credentials come from `backend/.env`; no password is hardcoded in Compose.

Always run Compose with the backend env file explicitly:

```bash
cd backend
npm run infra:up
```

The scripts expand to `docker compose -f ../docker-compose.yml --env-file .env ...`. Never use the repository-root `.env`, which belongs to the frontend.

`infra/postgres/init/01-create-test-database.sql` creates `career_agent_test`. PostgreSQL init scripts run **only when the data volume is first created**. To recreate the database on an existing local volume, use `npm run infra:reset`; this deletes both local data volumes.

Useful scripts:

| Script | Purpose |
| --- | --- |
| `npm run infra:up` | Start and wait for PostgreSQL and Redis |
| `npm run infra:down` | Stop containers, keep volumes |
| `npm run infra:logs` | Follow container logs |
| `npm run infra:ps` | Show container status |
| `npm run infra:reset` | Stop containers and delete both volumes |

## Prisma schema and migrations

The schema is `backend/prisma/schema.prisma`. It defines the following models:

- `User` mapped to `users`:
  - `id`: UUID primary key generated with Prisma's `uuid(7)` (UUID version 7).
  - `google_sub`, `email`, `email_verified`, `name`, `picture_url`, `role`, `status`, `created_at`, `updated_at` and `last_login_at` use snake_case database column names.
  - `UserRole` (`USER`, `ADMIN`) and `UserStatus` (`ACTIVE`, `SUSPENDED`) are PostgreSQL enums.
  - All timestamp columns are `timestamptz(3)`.
- `Profile` mapped to `profiles`, keyed by `user_id` (one row per user):
  - `background` uses the `ProfileBackground` enum; `hidden_sections` is a `text[]`.
  - `version` starts at `1` and increments on every successful `PUT /api/v1/profile`.
  - Text columns use the same limits as the API DTOs (for example `full_name VARCHAR(200)`, `summary VARCHAR(3000)`).
- Ordered child tables `education`, `experiences`, `projects`, `profile_items`, `profile_skills` and `profile_languages`:
  - Each row stores `user_id`, `sort_order` and a foreign key to `users` with `ON DELETE CASCADE`.
  - `education` and `experiences` use the `EducationLevel`, `ResultScale` and `EmploymentType` enums.
  - `profile_items` stores certifications, activities and publications as JSONB tagged by `ProfileItemKind`.
  - `profile_skills` has a unique `(user_id, name_key)` index for case-insensitive de-duplication.
  - Every child table has an index on `(user_id, sort_order)`, which is the read order.
- `Session` and `AuditLog` from Phase 3 remain unchanged.
- `Cv` from Phase 5 stores one user's snapshot content in JSONB, with background, template, hidden sections, target job, and an optimistic version. Its index orders a user's CVs by most recently updated. Migration `20261205140000_add_cvs` adds checks for nonblank titles, positive versions, and object-valued content; user deletion cascades to CVs.
- Phase 6 adds `AiProviderConfig` for encrypted, user-owned provider settings and `AiUsageRecord` for token/latency/outcome metadata. Provider deletion sets a usage record's provider reference to null; user deletion cascades both tables. Usage rows never store prompts or responses. Migration `add_ai_providers` must add the partial unique index for one built-in kind per user, case-insensitive unique display names, and the documented name/version/custom-URL CHECK constraints. Prisma does not represent those partial/function indexes or CHECK constraints in the schema.
- Phase 7 adds `UserJob` in `user_jobs`, a user-owned normalized JSONB snapshot keyed by `(user_id, source, external_id)`. User deletion cascades. `20261212120000_add_user_jobs` adds the source/status enums, unique key, `(user_id, status, updated_at DESC)` index, and CHECK constraints requiring an object snapshot and notes no longer than 4000 characters. Snapshots survive provider-cache expiry; there is no global jobs table or search history.
- Phase 8 adds `OAuthConnection` and `GithubRepo` in `oauth_connections` and `github_repos`. `20261213000000_add_oauth_github` adds OAuth provider/status enums, two audit actions, unique user/provider and provider/account keys, a user/selection index, cascading ownership, nonblank login/encrypted-token checks, and nonnegative repository counts. Access and refresh tokens are encrypted in the application before storage. GitHub repository ids are PostgreSQL `BIGINT` and are serialized as decimal strings in API responses.
- Phase 9 adds `TaskRun` (`task_runs`) and `RepoAnalysis` (`repo_analyses`) in `20261214000000_add_tasks_and_repo_analysis`. Task rows belong to users, preserve fixed task type/status and progress/attempt timestamps, and reference the `github_repos` row by an unbound UUID `ref_id`. Repo analyses cascade from both user and repository, with one latest result per repository. The migration adds progress-range and object-result checks; task payloads remain in Redis and contain only the task id.
- Phase 6c adds `AiUserSettings` (`ai_user_settings`) in `20261215000000_add_ai_user_settings`. One row per user stores an optional custom rolling daily token budget; deleting the user cascades the settings row. The migration adds `ai_user_settings_daily_limit_range` for null or 1,000–100,000,000 tokens. Provider-reported snapshots remain in Redis and add no table.
- Phase 10 adds `LinkedInPost` (`linkedin_posts`) in `20261217000000_add_linkedin_posts` (migration 10). It stores normalized text, SHA-256 content and approval hashes, a single-use approval and publishing status, fixed error codes, and post URN/history. User deletion cascades; indexes support newest-first per-user history and per-user status. The SQL adds the content length, positive version, approval consistency, and published-URN checks. LinkedIn tokens remain in encrypted `oauth_connections`; no other table is added.
- Phase 10b adds `ai_generated BOOLEAN NOT NULL DEFAULT false` and nullable `source_repo_id UUID` to `linkedin_posts` in `20261218000000_add_linkedin_post_ai_fields` (migration 11). The repository foreign key uses `ON DELETE SET NULL`; `(user_id, source_repo_id)` is indexed. No other table is added.
- Gmail inbox synchronization (Phase 11): migration `20261220000000_add_gmail_inbox` adds `email_sync_states` table (connection_id, user_id, history_id, initial_sync_at, last_synced_at, last_error_code, ai_consent_at), `email_messages` table (id, user_id, connection_id, gmail_message_id, thread_id, from_name, from_address, subject, received_at, category, company, summary, important_dates (JSONB), action_required, action_text, handled, provider_kind, model, classified_at), and enums `EmailCategory` (INTERVIEW, ASSESSMENT, OFFER, APPLICATION_UPDATE, REJECTION, OTHER_CAREER) and task type `GMAIL_SYNC`. All Gmail API access is strictly read-only (`gmail.readonly` scope). AI classification uses `AiService.generate` feature `email-classify`. Sync worker runs as BullMQ `gmail-sync` queue. Storage never includes email body, snippet, or attachments.
- Migration `20261223000000_add_gmail_sync_result` adds nullable `last_added`, `last_failed`, and `last_skipped` integer columns to `email_sync_states`, constrained by `email_sync_states_counts_non_negative` to NULL or nonnegative values. They contain only latest-run counts; no email content or identifiers are stored in these fields.

Prisma 7.10.1 does not represent standalone `CHECK` constraints in `schema.prisma`, so the constraints live in the committed migration SQL and are asserted by integration tests. The profile migration adds:

- `CONSTRAINT "education_year_range" CHECK ("passing_year" IS NULL OR ("passing_year" >= 1950 AND "passing_year" <= 2100))`
- `CONSTRAINT "experiences_dates_ordered" CHECK ("end_month" IS NULL OR "start_month" IS NULL OR "end_month" >= "start_month")`

Migrations are committed under `backend/prisma/migrations/`. See `docs/profile.md` for the API contract.
See `docs/cv.md` for CV storage and PDF details.

Generated Prisma Client code lives in `backend/src/generated/prisma/` and is gitignored. `postinstall` and `prebuild` run `prisma generate`, so `npm ci && npm run build` works on a clean checkout.

Migration commands:

```bash
npm run db:generate
npm run db:migrate:dev -- --name describe_change
npm run db:migrate:deploy
npm run db:migrate:status
npm run db:check:drift
npm run db:studio
```

`db:check:drift` compares the applied database with `prisma/schema.prisma` and exits non-zero on drift. It is also part of CI after migrations are applied.

## Readiness

`GET /api/v1/health/ready` runs the PostgreSQL and Redis checks in parallel with a two-second timeout per check:

- `200 { "status": "ok", "checks": { "database": "up", "redis": "up" } }`
- `503 { "status": "error", "checks": { "database": "up", "redis": "down" } }`

The readiness body is intentionally not the standard error envelope. It contains only status words, never connection URLs, passwords, query parameters, error messages or stack traces. The `X-Request-Id` header is preserved on both success and failure. Both health routes remain exempt from rate limiting. `GET /api/v1/health/live` is unchanged and never touches either dependency.

`PrismaService` connects with `$connect()` on module init and disconnects with `$disconnect()` on shutdown. `RedisService` connects on module init and quits on shutdown. Both modules are global. Prisma query logging is disabled, and ioredis error events are consumed without logging their endpoint details.

## Tests

Backend tests use the real `career_agent_test` PostgreSQL database; there are no database mocks.

`test/setup-env.ts` requires `TEST_DATABASE_URL`, copies it to `DATABASE_URL`, and refuses database names that do not end in `_test`. `test/global-setup.ts` runs `prisma migrate deploy` against that database before e2e tests. Integration tests verify schema shape, the lowercase-email constraint, UUID version 7 generation and the readiness status transitions.
