# Career Agent architecture

## Current state (Phase 1)

The repository contains a finished React + Vite frontend at the root and a new NestJS 12 + Fastify 5 backend in `backend/`. The backend is a production-quality skeleton:

- REST API under `/api/v1` with URI versioning.
- Validated environment configuration (zod) and a typed config service.
- One JSON error envelope for every failure path.
- Request IDs, structured logging with redaction, Helmet, strict CORS and per-IP rate limiting.
- Liveness and readiness probes, plus OpenAPI docs in development.
- No database, sessions, queue or AI code yet.

## Target architecture

### Modular monolith

One NestJS application with one module per domain: health, profile, CV, jobs, inbox, AI, integrations and so on. Modules communicate through explicit service interfaces, not microservices. The deployment unit is a single API process (or a small number of identical replicas). This keeps local development, transactions and debugging simple.

### HTTP surface and frontend integration

- Browsers call the API same-origin at `/api` in production. A reverse proxy or platform router forwards `/api` to the API process.
- In development, Vite will proxy `/api` to the backend in a later phase. The frontend never receives backend secrets.
- Requests and responses use JSON. The current health contract is under `/api/v1/health/*`.

### Authentication and sessions (later phase)

Google sign-in will be verified on the server (signature, `aud`, `iss`, `exp`, `email_verified`). The server will create its own session and set an `HttpOnly`, `Secure`, `SameSite` cookie. Every API request will be authorised from that session. Browser storage will never be trusted for identity.

### Data and background work (later phases)

- PostgreSQL with Prisma for durable relational data.
- Redis for session storage, rate-limit counters and BullMQ queues.
- BullMQ workers for long-running jobs such as CV generation, GitHub analysis and email sync.
- Secrets and OAuth tokens encrypted at rest, only on the server.

### AI provider routing (later phase)

An AI layer will route prompts across free or low-cost providers (OpenAI, Gemini, Claude, Groq, Mistral, Cerebras and OpenAI-compatible endpoints) with fallback and per-provider budgets. LangGraph will orchestrate the career assistant and retrieval over the user's career profile and documents.

### OAuth integrations (later phase)

GitHub, LinkedIn and Gmail integrations use OAuth. Tokens are stored server-side, refreshed by background jobs, and never exposed to the browser. Publishing or sending anything externally requires explicit user approval.

## Scaling stages

The initial setup is a single API process with in-memory rate limiting. It is designed for local development and small deployments, not for massive concurrency.

1. **Single process** — current setup; one API replica, local PostgreSQL and Redis when added.
2. **Horizontal API replicas** — stateless API processes behind a load balancer, shared PostgreSQL and Redis, external session storage, rate limiting moved to Redis.
3. **Read/write separation and caching** — read replicas, targeted caches, queue workers scaled independently from the API.
4. **Multi-region and heavy load testing** — observability, capacity planning, load and failure testing before any large-scale claim.

The target of supporting 10 million concurrent users is a long-term product goal. It is **not** a property of this initial setup. Reaching it would require major future infrastructure, extensive profiling and load testing, and is outside the scope of the modular monolith foundation described here.

## Budget

The stack is chosen to run locally at zero cost using open-source tools. Managed services, paid AI quotas and production-scale infrastructure are out of scope for the initial phases.
