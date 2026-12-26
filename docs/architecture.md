# Career Agent architecture

## Current state (Phase 10b)

Phase 12 adds a LangGraph.js career assistant. It reads user-scoped data through bounded tools, sends model calls through `AiService.generate`, saves conversations, and returns proposals that require an explicit user click. It does not execute actions itself.

The repository contains a finished React + Vite frontend at the root and a NestJS 12 + Fastify 5 backend in `backend/`. The backend has a production-quality foundation:

- REST API under `/api/v1` with URI versioning.
- BullMQ `repo-analysis` queue, a separately runnable worker process, durable task status and grounded analysis of a user's synced public GitHub repositories (explicit ids need not be selected; omitted ids still use selected repositories).
- Validated environment configuration (zod) and a typed config service.
- One JSON error envelope for every failure path.
- Request IDs, structured logging with redaction, Helmet, strict CORS and per-IP rate limiting.
- Liveness probe plus a readiness probe that checks PostgreSQL and Redis in parallel.
- Local PostgreSQL 18 and Redis 8 through root Docker Compose, with credentials supplied from `backend/.env`.
- Prisma 7 schema, committed migrations and a global `PrismaService`; a global `RedisService` for connection health.
- Real database integration tests and OpenAPI docs in development.
- Session-protected profile, CV, AI provider, job discovery, GitHub, and LinkedIn APIs use PostgreSQL. LinkedIn uses OIDC plus `w_member_social`, encrypted tokens, server-side drafts, repository/notes/polish AI writing, and explicit exact-text approval before publishing. AI output remains a draft; the member feed is never read. CVs are independent snapshots and PDFs are generated in the API process. AI keys and OAuth tokens are encrypted at rest; the AI layer has guarded provider adapters, fallback routing, usage limits and fixed connection tests, with no generic prompt endpoint. Job search uses Adzuna, Arbeitnow and Remote OK with Redis caching, deterministic profile matching and user-owned saved/tracked snapshots. GitHub OAuth is read-only and syncs only public repositories.
- AI usage limits include a rolling per-user 24-hour token budget, a Redis request counter shared by API and worker processes, and sanitized provider-reported snapshots. Per-user budget settings live in PostgreSQL; provider snapshots live in Redis only. See [AI usage and limits](ai-usage-limits.md).

## Logging policy

HTTP logs use a header whitelist. Request logs retain request ID, method, path and remote address, plus only user agent, origin, content type and content length headers; response logs retain status code and only request ID, content type, content length and cache control headers. The serializers omit query strings and request bodies. Cookies, CSRF tokens, filenames and user text are never logged. `backend/src/common/logging.spec.ts` tests the serializers and redaction paths, and the CV and auth e2e log tests check that real request logs exclude user text and credentials.

## AI providers

Provider API keys are encrypted with AES-256-GCM and row-bound authenticated data. The internal AI service owns limits, bounded retries, fallback and a per-provider circuit breaker. Outbound HTTP validates DNS answers and pins the selected public address. Only the fixed provider test request is available over HTTP; generation remains an internal service call. See [AI providers](ai-providers.md) and [secret storage](secrets.md).

## Job discovery

The jobs module fetches public provider feeds on demand, caches normalized results in Redis, calculates deterministic profile matches, and stores only user-owned snapshots. It makes no AI calls or background jobs. See [job discovery](jobs.md).

## Target architecture

### Modular monolith

One NestJS application with one module per domain: health, profile, CV, jobs, AI, integrations and so on. Modules communicate through explicit service interfaces, not microservices. The API and BullMQ worker are separate process entry points from the same application code; they share PostgreSQL and Redis and can scale independently. This keeps local development, transactions and debugging simple.

### HTTP surface and frontend integration

- Browsers call the API same-origin at `/api` in production. A reverse proxy or platform router forwards `/api` to the API process.
- In development, Vite proxies `/api` to the backend. The frontend never receives backend secrets.
- Requests and responses use JSON. The current health contract is under `/api/v1/health/*`.

### Authentication and sessions (later phase)

Google sign-in will be verified on the server (signature, `aud`, `iss`, `exp`, `email_verified`). The server will create its own session and set an `HttpOnly`, `Secure`, `SameSite` cookie. Every API request will be authorised from that session. Browser storage will never be trusted for identity.

### Data and background work

- PostgreSQL with Prisma is now the durable relational store. The first `User` model uses UUIDv7 ids, snake_case columns, enums and millisecond `timestamptz` values.
- Redis is a connected dependency used by the readiness probe and BullMQ queue. Queue health is separate from the readiness response.
- Repository analysis is the first background consumer. Its task row is durable in PostgreSQL while its minimal `{ taskRunId }` payload is transient in Redis; the separate worker can scale independently of API processes.
- Secrets and OAuth tokens will be encrypted at rest, only on the server.

See `docs/database.md` for versions, migration conventions and local service commands.
See `docs/background-jobs.md` and `docs/repo-analysis.md` for worker operations and analysis privacy/grounding.

### AI orchestration (later phase)

An AI layer will route prompts across free or low-cost providers (OpenAI, Gemini, Claude, Groq, Mistral, Cerebras and OpenAI-compatible endpoints) with fallback and per-provider budgets. LangGraph will orchestrate the career assistant and retrieval over the user's career profile and documents.

### OAuth integrations

GitHub uses OAuth state and PKCE, stores tokens encrypted server-side, and exposes only public account metadata and synchronized public repositories. LinkedIn uses OIDC plus `w_member_social`, encrypted tokens, server-side drafts, repository/notes/polish AI writing, and explicit exact-text approval before publishing. AI output remains a draft; the member feed is never read. CVs are independent snapshots and PDFs are generated in the API process. Gmail uses OAuth 2.0 web server flow with PKCE S256, read-only `gmail.readonly` scope, refresh tokens for offline access, and server-side token encryption. Gmail never writes/labels/archives/modifies messages (strictly read-only). Publishing or sending anything externally requires explicit user approval.

## Scaling stages

The initial setup is a single API process with in-memory rate limiting and local PostgreSQL/Redis. It is designed for local development and small deployments, not for massive concurrency.

1. **Local deployment** — current setup; API plus one repository-analysis worker with local PostgreSQL and Redis. `RUN_WORKER_IN_API=true` is available for development convenience.
2. **Horizontal API replicas** — stateless API processes behind a load balancer, shared PostgreSQL and Redis, external session storage, rate limiting moved to Redis.
3. **Read/write separation and caching** — read replicas, targeted caches, queue workers scaled independently from the API.
4. **Multi-region and heavy load testing** — observability, capacity planning, load and failure testing before any large-scale claim.

The target of supporting 10 million concurrent users is a long-term product goal. It is **not** a property of this initial setup. Reaching it would require major future infrastructure, extensive profiling and load testing, and is outside the scope of the modular monolith foundation described here.

## Budget

E2E `createTestApp` overrides are applied to `process.env` before app creation because `AppConfigService` reads configuration directly from the environment.

The stack is chosen to run locally at zero cost using open-source tools. Managed services, paid AI quotas and production-scale infrastructure are out of scope for the initial phases.
