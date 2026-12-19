# Career Agent backend

NestJS 12 + Fastify 5 API and BullMQ worker for Career Agent. The API uses PostgreSQL/Redis, session authentication, AI provider routing and user-owned integrations. Repository analysis runs in a separate background worker by default.

## Prerequisites

- Node.js **24.9 or newer** (NestJS 12 packages are ESM-only; Jest loads them through `require(esm)`).
- npm 11 or newer.
- Docker with Compose v2 for the local PostgreSQL and Redis services.

## Setup

```bash
cd backend
cp .env.example .env      # replace placeholder passwords for your own local use
npm ci
npm run infra:up
npm run db:migrate:dev
npm run start:dev
```

In another terminal, run `npm run start:worker:dev` to process repository analysis jobs. `npm run start:worker` and `npm run start:worker:prod` are the standard and compiled worker entries. For local convenience only, `RUN_WORKER_IN_API=true` runs a worker inside the API process. Production should normally run API and worker separately. The worker uses the same database, Redis URL and `TASK_QUEUE_PREFIX` as the API. See [`docs/background-jobs.md`](../docs/background-jobs.md).

Compose is always invoked with `--env-file .env` from `backend/`; it never reads the repository-root `.env`. PostgreSQL and Redis bind to `127.0.0.1` only.

Check the API with:

```bash
curl -i http://127.0.0.1:3000/api/v1/health/live
curl -i http://127.0.0.1:3000/api/v1/health/ready
```

In development, Swagger UI is available at `http://127.0.0.1:3000/api/docs` and the JSON document at `http://127.0.0.1:3000/api/docs-json`.

`infra/postgres/init/01-create-test-database.sql` creates `career_agent_test` only when the PostgreSQL volume is first created. Use `npm run infra:reset` to recreate local volumes; this deletes all local data in them.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run start:dev` | Start with the Nest CLI in watch mode |
| `npm run start:prod` | Run the compiled app (`node dist/main.js`) |
| `npm run build` | Generate the Prisma client and compile to `dist/` |
| `npm run lint` | ESLint with type-aware TypeScript rules |
| `npm run format` | Format `src/` and `test/` with Prettier |
| `npm run format:check` | Check formatting without writing |
| `npm run typecheck` | TypeScript check without emitting |
| `npm test` | Unit tests (Jest + ts-jest) |
| `npm run test:e2e` | E2E/integration tests using the real test database |

E2E suites run serially (`maxWorkers: 1` in `test/jest-e2e.config.cjs`) because they share one `career_agent_test` database and one Redis instance: suites delete auth rows and scan/delete rate-limit and queue keys. Parallel workers would erase each other's state. Keep them serial unless every suite gets an isolated database and key prefix.
| `npm run db:generate` | Generate Prisma Client into `src/generated/prisma` |
| `npm run db:migrate:dev` | Create and apply a development migration |
| `npm run db:migrate:deploy` | Apply committed migrations |
| `npm run db:migrate:status` | Show migration status |
| `npm run db:check:drift` | Fail if the applied database differs from the schema |
| `npm run db:studio` | Open Prisma Studio |
| `npm run infra:up` | Start and wait for PostgreSQL and Redis |
| `npm run infra:down` | Stop containers and keep volumes |
| `npm run infra:logs` | Follow container logs |
| `npm run infra:ps` | Show container status |
| `npm run infra:reset` | Stop containers and delete both volumes |

## Environment variables

All values are validated with zod at startup. The process exits with a readable message when validation fails. Errors never include a connection URL, password or query parameter.

| Variable | Default | Rules |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test` or `production` |
| `HOST` | `127.0.0.1` | Non-empty string |
| `PORT` | `3000` | Integer, 1–65535 |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` |
| `WEB_ORIGIN` | `http://localhost:5173` | Exact origin, no wildcard or trailing slash; must be `https://` in production |
| `TRUST_PROXY` | `false` | `true` or `false` |
| `RATE_LIMIT_MAX` | `100` | Positive integer |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Positive integer |
| `BODY_LIMIT_BYTES` | `1048576` | Positive integer |
| `ENABLE_DOCS` | `true` in development/test, `false` in production | `true` or `false` |
| `GOOGLE_CLIENT_ID` | required | non-empty; must match frontend `VITE_GOOGLE_CLIENT_ID`; not a secret |
| `COOKIE_SECURE` | `false` in development, `true` in production | **required to be `true` in production**; otherwise `false`. Cookie will be `__Host-ca_session` when `true`, otherwise `ca_session`. |
| `SESSION_ABSOLUTE_TTL_DAYS` | `30` | integer 1–365 |
| `SESSION_IDLE_TTL_DAYS` | `7` | integer 1–90, must not exceed the absolute TTL |
| `MAX_SESSIONS_PER_USER` | `10` | integer 1–100 |
| `NONCE_TTL_SECONDS` | `300` | integer 30–900 |
| `AUTH_RATE_LIMIT_MAX` | `10` | integer |
| `AUTH_RATE_LIMIT_WINDOW_MS` | `60000` | integer |
| `WORKER_CONCURRENCY` | `2` | integer 1–10 |
| `RUN_WORKER_IN_API` | `false` | `true` or `false`; development convenience |
| `TASK_QUEUE_PREFIX` | `career-agent` | non-empty BullMQ key prefix |
| `ANALYSIS_MAX_FILES` | `12` | integer 1–30 |
| `ANALYSIS_MAX_FILE_BYTES` | `40000` | positive integer |
| `ANALYSIS_MAX_TOTAL_BYTES` | `120000` | positive integer |
| `ANALYSIS_MAX_ACTIVE_TASKS_PER_USER` | `5` | positive integer |
| `ANALYSIS_REQUESTS_PER_MINUTE` | `5` | positive integer, per user |

Only `backend/.env.example` belongs in Git. Never commit `backend/.env` or real secrets.

## Authentication configuration

All values are validated with zod at startup. The process exits with a readable message when validation fails. Errors never include a connection URL, password or query parameter.

| Variable | Default | Rules |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | required | non-empty; must match frontend `VITE_GOOGLE_CLIENT_ID`; not a secret |
| `COOKIE_SECURE` | `false` in development, `true` in production | **required to be `true` in production**; otherwise `false`. Cookie will be `__Host-ca_session` when `true`, otherwise `ca_session`. |
| `SESSION_ABSOLUTE_TTL_DAYS` | `30` | integer 1–365 |
| `SESSION_IDLE_TTL_DAYS` | `7` | integer 1–90, must not exceed the absolute TTL |
| `MAX_SESSIONS_PER_USER` | `10` | integer 1–100 |
| `NONCE_TTL_SECONDS` | `300` | integer 30–900 |
| `AUTH_RATE_LIMIT_MAX` | `10` | integer |
| `AUTH_RATE_LIMIT_WINDOW_MS` | `60000` | integer |

## API

| Method | Path | Response |
| --- | --- | --- |
| `GET` | `/api/v1/health/live` | `200 { "status": "ok", "uptimeSeconds": <number> }` |
| `GET` | `/api/v1/health/ready` | `200 { "status": "ok", "checks": { "database": "up", "redis": "up" } }` or `503 { "status": "error", "checks": { ... } }` |
| `GET` | `/api/docs` | Swagger UI when `ENABLE_DOCS=true`, otherwise 404 |
| `GET` | `/api/docs-json` | OpenAPI JSON when `ENABLE_DOCS=true`, otherwise 404 |

The readiness response is not an error envelope, contains no dependency internals and preserves `X-Request-Id`. Checks run in parallel with a two-second timeout each. `/live` never touches PostgreSQL or Redis. Health routes are exempt from rate limiting.

Every other error uses one envelope:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [{ "field": "name", "message": "must not be empty" }],
    "requestId": "0f5f2f7e-4a2b-4f7e-9c2d-3b1a6e8d5c40"
  }
}
```

`details` is present only for validation errors. Error codes: `BAD_REQUEST`, `VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMITED`, `PAYLOAD_TOO_LARGE`, `INTERNAL_ERROR`.

## Project structure

```
backend/
  src/
    main.ts                 process entry point
    app.module.ts           root module
    app.setup.ts            shared bootstrap used by main.ts and tests
    config/                 zod environment schema, typed config service, config module
    common/                 error envelope/filter, request IDs, logging, DTOs
    prisma/                 global Prisma module and service
    redis/                  global Redis module and service
    generated/prisma/       generated client (gitignored)
    modules/health/         liveness and readiness controller/checks
  prisma/                   schema and committed migrations
  scripts/                  drift-check helper
  test/                     e2e/integration tests, test module/controller and helpers
```

Infrastructure files are `docker-compose.yml` and `infra/postgres/init/` at the repository root. Detailed notes live in `docs/database.md`; architecture notes live in `docs/architecture.md`.

## Security

- Helmet security headers on every response. CSP is tuned so Swagger UI works locally.
- CORS allows exactly one configured origin with credentials. Other origins receive no CORS allow headers.
- Requests are limited per client IP through `@fastify/rate-limit`. Health checks are exempt.
- `X-Request-Id` is accepted only when it matches `^[A-Za-z0-9_-]{8,64}$`; otherwise a UUID is generated.
- Logs are JSON in production and pretty-printed in development. Authorization headers, cookies and `Set-Cookie` are redacted. Request bodies are not logged.
- Validation rejects unknown fields with `whitelist` and `forbidNonWhitelisted`.
- 5xx responses never include stack traces, internal messages or file paths.
- Configuration errors, Prisma logs and Redis error events never include connection URLs, passwords or query parameters.

## Known limitation: in-memory rate limiting

Rate-limit counters live in process memory for now. They reset on restart and are not shared between multiple API instances. Redis is used only as a checked dependency in this phase; shared rate-limit counters and BullMQ queues are planned for a later phase.

## Tests

Start the infrastructure first; tests use the real `career_agent_test` database and apply committed migrations before the e2e suite.

```bash
npm run infra:up
npm test
npm run test:e2e
npm run lint
npm run format:check
npm run typecheck
npm run build
```

E2E tests build the real application through `app.setup.ts` and use Fastify's `app.inject()`, so they exercise the same prefix, versioning, middleware, error handling and dependency wiring as production.
