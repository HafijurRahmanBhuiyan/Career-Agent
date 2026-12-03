# Database and local infrastructure

Phase 2 adds local PostgreSQL and Redis services, a Prisma foundation, and real readiness checks. It does **not** add authentication, sessions, queues, Redis-backed rate limiting, AI code, seed data or business modules.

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

The schema is `backend/prisma/schema.prisma`. It currently defines one `User` model mapped to `users`:

- `id`: UUID primary key generated with Prisma's `uuid(7)` (UUID version 7).
- `google_sub`, `email`, `email_verified`, `name`, `picture_url`, `role`, `status`, `created_at`, `updated_at` and `last_login_at` use snake_case database column names.
- `UserRole` (`USER`, `ADMIN`) and `UserStatus` (`ACTIVE`, `SUSPENDED`) are PostgreSQL enums.
- All timestamp columns are `timestamptz(3)`.
- The first migration includes `CONSTRAINT "users_email_lowercase" CHECK ("email" = lower("email"))`.

Prisma 7.10.1 does not represent standalone `CHECK` constraints in `schema.prisma`, so the constraint lives in the committed migration SQL and is asserted by integration tests. Migrations are committed under `backend/prisma/migrations/`.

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
