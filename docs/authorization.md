# Authorization

Phase 3 introduces default-deny authorization for the API.

Assistant routes require a session. Chat, settings updates and conversation deletion also require the configured Origin and CSRF token. User ids come only from the session. Conversation reads, deletes and settings are scoped to that id; foreign conversation ids return 404. Assistant data tools are read-only and proposed actions are checked against user-owned repositories or job results from the current request.

## Guards

Global guards run in a fixed order:

1. **Origin guard** — every non-safe method (POST, PUT, PATCH, DELETE) must send an
   `Origin` header exactly equal to `WEB_ORIGIN`; otherwise the request is rejected
   with `FORBIDDEN`.
2. **Session guard** — every Nest route requires a valid session unless decorated
   with `@Public()`. Public routes in this phase: health, `auth/nonce`, `auth/google`.
   Swagger docs (`/api/docs`, `/api/docs-json`) are Fastify routes registered outside
   Nest guards when docs are enabled, so they do not need an exception in the guard.
3. **CSRF guard** — for non-safe methods on session-protected routes, the request
   must carry `X-CSRF-Token` matching the session's CSRF token hash
   (constant-time comparison); otherwise `FORBIDDEN`.
4. **Roles guard** — routes can declare `@Roles(...)`; the request is allowed only
   when the route's role list includes the authenticated user's database role.
   ADMIN does not implicitly inherit USER routes.

Unknown routes return `404`.

## Current protected routes

`GET /api/v1/profile` requires a valid session. `PUT /api/v1/profile`
additionally requires the `Origin` and `X-CSRF-Token` checks above. Both routes
take the user id from `@CurrentUser()` and filter every profile query by it.
Request bodies cannot select a different user or role; unknown fields are
rejected. See `docs/profile.md` for the profile contract.

All `/api/v1/cvs` routes require a session and derive ownership exclusively from
`@CurrentUser()`. CV queries are scoped to that user. A CV owned by another user
returns 404 for reads, writes, deletion, duplication, refresh, PDF download, and
AI suggestions. CV writes and the suggestion endpoint also require the Origin and
CSRF checks.

All `/api/v1/ai` routes also require a session and derive user ownership from
`@CurrentUser()`. Provider configuration reads and writes are scoped to that user;
foreign provider ids return 404. State-changing provider routes require Origin
and CSRF checks. Provider API keys are accepted only on create/update and are
write-only in responses. The provider test route accepts an empty body and sends
only the server's fixed test message; there is no HTTP route for arbitrary prompts.

The AI limits/settings routes use the same session ownership rules. `GET /ai/limits`
and `PUT /ai/settings` expose only the caller's budget and provider usage; the
settings write and provider limit refresh require Origin and CSRF validation.
Foreign provider ids return 404. These responses are no-store and contain no
provider keys, ciphertext, or raw response headers.

All `/api/v1/jobs` routes require a session. Search derives profile data from
`@CurrentUser()` and never accepts a user id. Saved-job reads, updates, and
deletes are scoped to that session user; a foreign saved-job id returns 404.
Writes also require Origin and CSRF checks. Save accepts only a provider source
and external id; the server obtains the job snapshot from its cache.

## Rules for future modules

- Every route is protected by default; opt out explicitly with `@Public()` and justify it.
- Every database query for user-owned data must be scoped by the `userId` from the
  session (`request.auth.user.id` via `@CurrentUser()`), never from the request body.
- A route's role list is an allow-list: every listed role may use it and every
  unlisted role gets `403 FORBIDDEN`. `@Roles('USER')` denies ADMIN and vice versa;
  use `@Roles('USER', 'ADMIN')` when both should be allowed. ADMIN is not implied.
- Role checks use the role stored in the database (`users.role`); client-provided
  roles are rejected by validation and never trusted.
- Suspended users are treated as unauthenticated (`FORBIDDEN` / `UNAUTHORIZED`).

All `/api/v1/integrations/github` routes, including the OAuth callback, require
the signed-in session and derive ownership from `@CurrentUser()`. The callback
consumes a single-use state bound to that user; state from another session,
unknown state, expired state, and replayed state are rejected. Repository sync,
selection, status, and disconnect are scoped to the session user. See
[integrations](integrations.md).

All `/api/v1/integrations/linkedin` and `/api/v1/linkedin` routes require the signed-in session. OAuth state is single-use and user-bound; callbacks parse known parameters and always redirect to the fixed LinkedIn page. Draft/post and repository ids are scoped to the session user and foreign ids return 404. Writes, including AI generation, require Origin and CSRF checks. Repository generation uses only the caller's saved analysis. Notes and draft text are sent to the caller's enabled AI providers but never logged. AI endpoints create only drafts or return polish text; approval remains stored against the normalized content hash, and publishing requires an atomic version and hash match.

All `/api/v1/integrations/gmail` and `/api/v1/inbox` routes require the signed-in session. OAuth state is single-use and user-bound; the callback consumes state once and requires `acknowledgeAiProcessing: true` (per the connect flow). Gmail connect/callback/revoke/sync are scoped to the session user. Inbox summary and email list are user-owned; foreign ids return 404. Handled status updates (`PATCH`) require Origin and CSRF checks. Gmail disconnect revokes tokens best-effort (refresh token first, then access token) and deletes imported emails if requested. Repository analysis routes are also session-protected. Enqueue requests require the normal Origin and CSRF checks; the user id comes from the session, and explicit repository ids resolve among that user's synced rows whether selected or not. Omitted ids still use the selected repositories. Task ids are resolved within that user's task rows. Foreign ids return 404. Task and analysis responses use `Cache-Control: no-store` and never include source contents or queue payloads. See [repository analysis](repo-analysis.md).

See `docs/authentication.md` for the session and cookie design.
