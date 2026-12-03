# Career Agent backend

NestJS 12 + Fastify 5 API for Career Agent. This is the Phase 1 skeleton: configuration, versioned REST routing, errors, request IDs, logging, security middleware, health probes and OpenAPI docs. Authentication, database, queues and AI features arrive in later phases.

## Prerequisites

- Node.js **24.9 or newer** (NestJS 12 packages are ESM-only; Jest loads them through `require(esm)`).
- npm 11 or newer.

## Setup

```bash
cd backend
npm ci
cp .env.example .env
npm run start:dev
```

The API listens on `http://127.0.0.1:3000` by default. Check it with:

```bash
curl -i http://127.0.0.1:3000/api/v1/health/live
curl -i http://127.0.0.1:3000/api/v1/health/ready
```

In development, Swagger UI is available at `http://127.0.0.1:3000/api/docs` and the JSON document at `http://127.0.0.1:3000/api/docs-json`.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run start:dev` | Start with the Nest CLI in watch mode |
| `npm run start:prod` | Run the compiled app (`node dist/main.js`) |
| `npm run build` | Compile to `dist/` |
| `npm run lint` | ESLint with type-aware TypeScript rules |
| `npm run format` | Format `src/` and `test/` with Prettier |
| `npm run typecheck` | TypeScript check without emitting |
| `npm test` | Unit tests (Jest + ts-jest) |
| `npm run test:e2e` | End-to-end tests using Fastify `app.inject()` |

## Environment variables

All values are validated with zod at startup. The process exits with a readable message when validation fails.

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

Only `backend/.env.example` belongs in Git. Never commit `backend/.env` or real secrets. The frontend does not read backend environment variables.

## API

| Method | Path | Response |
| --- | --- | --- |
| `GET` | `/api/v1/health/live` | `200 { "status": "ok", "uptimeSeconds": <number> }` |
| `GET` | `/api/v1/health/ready` | `200 { "status": "ok", "checks": {} }` |
| `GET` | `/api/docs` | Swagger UI when `ENABLE_DOCS=true`, otherwise 404 |
| `GET` | `/api/docs-json` | OpenAPI JSON when `ENABLE_DOCS=true`, otherwise 404 |

Every error uses one envelope:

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
    modules/health/         liveness and readiness controller
  test/                     e2e tests, test module/controller and test helper
```

Architecture notes live at `docs/architecture.md` in the repository root.

## Security

- Helmet security headers on every response. CSP is tuned so Swagger UI works locally.
- CORS allows exactly one configured origin with credentials. Other origins receive no CORS allow headers.
- Requests are limited per client IP through `@fastify/rate-limit`. Health checks are exempt.
- `X-Request-Id` is accepted only when it matches `^[A-Za-z0-9_-]{8,64}$`; otherwise a UUID is generated.
- Logs are JSON in production and pretty-printed in development. Authorization headers, cookies and `Set-Cookie` are redacted. Request bodies are not logged.
- Validation rejects unknown fields with `whitelist` and `forbidNonWhitelisted`.
- 5xx responses never include stack traces, internal messages or file paths.

## Known limitation: in-memory rate limiting

Rate-limit counters live in process memory for now. They reset on restart and are not shared between multiple API instances. A Redis-backed store is planned for a later phase along with Redis/BullMQ.

## Tests

```bash
npm test
npm run test:e2e
npm run lint
npm run typecheck
npm run build
```

E2E tests build the real application through `app.setup.ts` and use Fastify's `app.inject()`, so they exercise the same prefix, versioning, middleware and error handling as production.
