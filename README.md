# Career Agent

## Overview

Career Agent is an AI-powered career management platform with CV maker, GitHub analysis, LinkedIn posts, job discovery, career email management and an AI assistant — all driven by one career profile.

## Status

**Phase 3** — Secure Google authentication (server-verified Google ID tokens, HTTP-only sessions, CSRF protection, audit logging, default-deny authorization guards, and admin tools).

## Quick Start

1. Set up the backend and frontend environment files:

   ```bash
   cp .env.example .env      # replace placeholder passwords
   cp backend/.env.example backend/.env
   ```

2. Start the local infrastructure:

   ```bash
   # From the repository root
   docker compose -f docker-compose.yml up -d

   # Then start the backend
   cd backend
   npm ci
   npm run infra:up
   npm run db:migrate:dev
   npm run start:dev
   ```

   In another terminal, start the frontend:

   ```bash
   cd frontend   # or stay at repo root if frontend is hoisted
   npm ci
   npm run dev
   ```

3. Open http://localhost:5173 and use **Sign in with Google** to test.

## Google sign-in setup

1. Go to https://console.cloud.google.com and create (or pick) a project.
2. APIs & Services > OAuth consent screen: set the app name and your email, then save.
3. APIs & Services > Credentials > Create credentials > OAuth client ID > Application type **Web application**.
4. Under **Authorized JavaScript origins** add `http://localhost:5173` (and your real domain later).
5. Copy the client ID into `.env`:

   ```
   VITE_GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
   ```

6. Set the **same** client ID in `backend/.env` as `GOOGLE_CLIENT_ID`. This is **not a secret** — the client ID is public by design. The backend uses it only to verify Google ID tokens.

7. Restart `npm run dev` (both backend and frontend).

## Security

The frontend decodes the Google ID token to show the user's name and email and keeps only that profile in the browser. **That is a convenience, not real authentication.** Anyone can edit browser storage.

**Before storing real user data or calling AI and job APIs, the backend must:**

1. Receive the Google ID token (`credential`) from the frontend over HTTPS.
2. Verify its signature, `aud` (your client ID), `iss`, `exp` and `email_verified` using Google's official library (`google-auth-library` v11.3.4).
3. Create the session itself (an `HttpOnly`, `Secure`/`SameSite`, `Path=/` cookie) and authorise every API request from that session.
4. Enforce CSRF via `X-CSRF-Token` header matching the session hash (constant-time comparison).
5. Reject all state-changing requests from origins other than `WEB_ORIGIN`.
6. Log every success/failure to `audit_logs` without exposing internals.

**Never** put secrets in `VITE_*` variables — Vite ships them to the browser. The client ID is public by design.

## Environment variables

The backend expects all values in `backend/.env`. See the full table in `backend/README.md`. The frontend reads `VITE_GOOGLE_CLIENT_ID` from the root `.env`.

The following variables are **required** at startup and the process will exit if any are missing or invalid:

- `GOOGLE_CLIENT_ID` — matches `VITE_GOOGLE_CLIENT_ID`
- `DATABASE_URL` — PostgreSQL connection string
- `REDIS_URL` — Redis connection string

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start Vite dev server (frontend) / `npm run start:dev` in `backend/` (backend) |
| `npm run build` | Production build in `dist/` |
| `npm run preview` | Run the production build locally |
| `npm run lint` | Lint `src/` |
| `npm run test` | Run vitest unit tests (`src/api/client.test.js`) |
| `npm run test:e2e` | Run backend e2e/integration tests (real database, real HTTP) |
| `npm run format` | Format `src/` and `test/` with Prettier |
| `npm run format:check` | Check formatting without writing |
| `npm run typecheck` | TypeScript check without emitting |

## Project structure

```
src/
  main.js              entry point
  App.js               hash router: landing / sign in / sign up / app
  auth/AuthContext.js  Auth state, signInWithGoogle, signOut
  pages/               Landing, Auth, Shell (sidebar layout) and one file per module
  components/          shared UI: forms, entry lists, CV preview, icons
  lib/                 constants and CV helpers, theme toggle, html helper
  api/                 thin fetch wrapper (client.js + client.test.js)
```

Components are written with React and `htm` tagged templates instead of JSX. It is plain React underneath, so it can be converted to JSX or TypeScript later without changing behaviour.

## Roadmap

Phase 1 (completed): Landing page + Google sign-in skeleton.
Phase 2 (completed): Backend foundation — Prisma, Docker Compose, API versioning, error envelopes, health checks, rate limiting.
Phase 3 (this step): Secure Google authentication — nonce-first Google ID token verification, session cookies with HttpOnly/Secure/SameSite, CSRF protection, audit logging, default-deny authorization guards, API-driven frontend auth, docs, CI updates.

## Known limitation: in-memory rate limiting

Rate-limit counters live in process memory. They reset on restart and are not shared between multiple API instances. Redis is used only as a checked dependency. Shared rate-limit counters and BullMQ queues are planned for a later phase.
