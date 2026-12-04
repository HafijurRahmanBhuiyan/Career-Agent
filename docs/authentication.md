# Authentication

Phase 3 implements server-verified Google authentication with opaque server-side
sessions, CSRF protection, default-deny authorization and audit logging.

## Sign-in flow

1. The browser calls `GET /api/v1/auth/nonce` (public, rate limited) and receives
   `{ "nonce": "<random>" }`.
2. The frontend passes the nonce to Google Identity Services
   (`google.accounts.id.initialize({ nonce, ... })`).
3. After the user consents, Google returns an ID token whose payload contains the
   `nonce` issued in step 1.
4. The frontend posts the credential to `POST /api/v1/auth/google`
   (public, rate limited, origin-checked):

   ```json
   { "credential": "<Google ID token>" }
   ```

5. The backend verifies the ID token with `google-auth-library`
   (`verifyIdToken` using the `GOOGLE_CLIENT_ID` audience), then validates the
   normalized claims: issuer is a Google accounts issuer, audience matches, token
   is valid and not expired, `email_verified` is true, `sub` and `email` exist and
   the nonce was issued by the server and not consumed yet (single use, TTL
   `NONCE_TTL_SECONDS`).
6. On success the backend creates a session, rotates the CSRF token and responds:

   ```json
   {
     "user": { "id": "...", "email": "...", "name": "...", "pictureUrl": "...", "role": "USER" },
     "csrfToken": "<per-session token>"
   }
   ```

   plus the session cookie (`__Host-ca_session` or `ca_session`).

7. The browser calls `GET /api/v1/auth/me` with credentials to restore the session,
   and signs out via `POST /api/v1/auth/logout`.
8. All `/api/v1/auth/*` responses carry `Cache-Control: no-store`, including error
   responses and the `204` from logout, so authentication data is never cached.

## Endpoints

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/v1/auth/nonce` | public | rate limited, `Cache-Control: no-store` |
| `POST` | `/api/v1/auth/google` | public | rate limited, origin-checked, `Cache-Control: no-store` |
| `GET` | `/api/v1/auth/me` | session | returns `{ user, csrfToken }`, `Cache-Control: no-store` |
| `POST` | `/api/v1/auth/logout` | session + CSRF | revokes the session, clears the cookie, 204, `Cache-Control: no-store` |

Every auth endpoint response includes `Cache-Control: no-store` (success, 401/403/503 and 204).

## Sessions and cookies

- Session token: 32 bytes from a CSPRNG, base64url encoded.
- Only the SHA-256 hash of the token is stored in `sessions.token_hash`.
- The CSRF token is derived per session; only its SHA-256 hash is stored in
  `sessions.csrf_token_hash`. The raw CSRF token is returned in the login and
  `/auth/me` response bodies and never in a cookie.
- Cookie name: `__Host-ca_session` when `COOKIE_SECURE=true` (production), otherwise `ca_session`.
- Attributes: `HttpOnly`, `SameSite=Lax`, `Path=/`, no `Domain`, `Secure` when secure,
  `Max-Age` equal to the absolute session TTL.
- Session validity: not revoked, `now < expires_at` (absolute TTL), `now < last_seen_at + idle TTL`
  (idle TTL must not exceed the absolute TTL) and the user is `ACTIVE`.
- `last_seen_at` is refreshed at most every 5 minutes.

## CSRF

- Every state-changing (non-safe) request must send the `X-CSRF-Token` header
  matching the session's CSRF token hash (constant-time comparison).
- Requests must also carry an `Origin` header exactly equal to `WEB_ORIGIN`;
  the origin guard rejects other origins before any handler runs.
- Public sign-in (`/auth/google`) relies on the single-use nonce plus the origin check.

### CSRF token derivation

The raw CSRF token is never stored or transmitted in a cookie. It is derived
deterministically from the random session token using HMAC-SHA256:

```ts
// backend/src/modules/auth/tokens.ts
export function deriveCsrfToken(sessionToken: string): string {
  return createHmac('sha256', sessionToken).update('career-agent:csrf:v1').digest('base64url');
}
```

**Why `/auth/me` can re-issue it after a page reload:** the session cookie
contains the opaque session token. On a valid authenticated request, the server
looks up the session by hashing that token, then re-derives the CSRF token with
the same HMAC. Because the derivation is deterministic and the session token is
available to the server only from the cookie, the browser can recover its CSRF
token by calling `/auth/me` without the server persisting the raw CSRF value.

**Why storing only a hash is still safe:** the database stores
`SHA-256(csrfToken)` in `sessions.csrf_token_hash`, never the raw CSRF token. A
database read alone cannot produce a valid `X-CSRF-Token` header. Verification
hashes the provided header value and compares it to the stored hash with a
constant-time comparison, so a stolen DB row is insufficient to forge CSRF
requests.

## Reload and sign-out flow

The CSRF token is in-memory only. After a page reload, the frontend calls
`GET /api/v1/auth/me`; the response's `csrfToken` is stored in memory and used
for subsequent non-GET requests. `loadSession()` in `src/api/session.js` performs
this bootstrap and returns the mapped user (or `null` for 401/network failures).

Sign-out uses `endSession()` in `src/api/session.js`:

- If no CSRF token is in memory, it first calls `GET /api/v1/auth/me` to obtain one.
- It then calls `POST /api/v1/auth/logout` with `X-CSRF-Token`.
- If that call returns 403 (for example, a stale token), it refreshes the token
  with `GET /api/v1/auth/me` and retries the logout once.
- The in-memory CSRF token is cleared in a `finally` block, whether the server
  confirmed the logout or not; the frontend then clears the local user state.

Neither the session token nor the CSRF token is written to `localStorage` or
`sessionStorage`.

## Audit log

`audit_logs` records the security events:

- `LOGIN_SUCCESS`, `LOGIN_FAILED`, `LOGOUT`, `ACCOUNT_CONFLICT`, `SESSION_LIMIT_REVOKED`.

Failures use the same generic client-facing message (`Sign-in failed`); the precise
reason goes only into the audit log and server logs.

## Configuration

| Variable | Default | Rules |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | required | non-empty; same value as the frontend `VITE_GOOGLE_CLIENT_ID`; not a secret |
| `COOKIE_SECURE` | true in production, false otherwise | required to be true in production |
| `SESSION_ABSOLUTE_TTL_DAYS` | `30` | integer 1–365 |
| `SESSION_IDLE_TTL_DAYS` | `7` | integer 1–90, must not exceed the absolute TTL |
| `MAX_SESSIONS_PER_USER` | `10` | integer 1–100 |
| `NONCE_TTL_SECONDS` | `300` | integer 30–900 |
| `AUTH_RATE_LIMIT_MAX` | `10` | integer |
| `AUTH_RATE_LIMIT_WINDOW_MS` | `60000` | integer |

## Error handling

- Auth failures return the standard error envelope with `UNAUTHORIZED` /
  `FORBIDDEN` and a generic message.
- If the nonce store (Redis) is unavailable during nonce issuance or sign-in,
  the API returns a `503` service-unavailable envelope without internals.

## Manual verification steps for a real Google sign-in

1. Set `GOOGLE_CLIENT_ID` in `backend/.env` (same client ID as the frontend
   `VITE_GOOGLE_CLIENT_ID`) and restart the backend.
2. Start the backend (`npm run start:dev` in `backend/`) and the frontend
   (`npm run dev` at the repository root).
3. Open `http://localhost:5173`, choose sign-in with Google.
4. Check the network tab: `GET /api/v1/auth/nonce` returns a nonce;
   `POST /api/v1/auth/google` returns the user plus `csrfToken` and sets the session cookie.
5. Inspect cookies in the browser devtools: the session cookie must be `HttpOnly`,
   `SameSite=Lax`, `Path=/`, no `Domain`, `Secure` in production and a `Max-Age`
   equal to the absolute TTL.
6. Confirm the `users` row exists and the `sessions` row stores only hashes.
7. Sign out and confirm the session is revoked and `/api/v1/auth/me` returns 401.
8. Repeat the sign-in and confirm the user row is updated (`lastLoginAt`) and a new
   session is created without duplicate users.

A real Google sign-in cannot be exercised automatically; the steps above are the
manual verification checklist for the operator.
