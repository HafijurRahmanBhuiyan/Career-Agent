# Integrations

For LinkedIn OAuth, post drafts, explicit publishing approval, token lifetime, and verified provider behavior, see [LinkedIn](linkedin.md).

## Gmail inbox (Phase 11 verified 2026-12-20)

Career Agent connects through Gmail's OAuth 2.0 web server flow. The browser visits `GET https://accounts.google.com/o/oauth2/v2/auth`; the backend exchanges the temporary code at `POST https://oauth2.googleapis.com/token` (or the discovered `token_endpoint`). The authorization request includes the registered callback URI, a cryptographically random `state`, and PKCE S256 (`code_challenge` and `code_challenge_method=S256`). Google docs PKCE for OAuth 2.0. The callback URI is exactly `${WEB_ORIGIN}/api/v1/integrations/gmail/callback`; in local development the Vite proxy forwards that path to the backend. Authorization requests must include `access_type=offline` and `prompt=consent` to ensure a refresh token is returned. Codes expire after ten minutes. `Accept: application/json` requests the JSON token response. The exchange includes the PKCE verifier and redirect URI. Google may return a subset of requested scopes; the app must verify required scopes were granted before storing/using tokens. Missing `gmail.readonly` scope => do not store connection; revoke issued token and return fixed flash.

The app requests scope `openid email https://www.googleapis.com/auth/gmail.readonly`. This restricted scope allows message listing, metadata extraction, and classification without write operations. `messages.list` supports arbitrary `q` queries. `messages.get` with `format=metadata` retrieves headers (From, Subject, Date) and snippet; `format=full` retrieves the full parsed payload. The app never uses write scopes (send/modify/labels/archive). Revocation uses the refresh token when present, falling back to the access token; it stays best-effort.

Google may include the RFC 9207 `iss` authorization-response parameter. The expected issuer is `${GOOGLE_OAUTH_BASE_URL}/oauth` (or discovered issuer); the backend compares a present value exactly and consumes the OAuth state before returning `issuer_mismatch` on a mismatch, without exchanging the code.

The backend identifies the account with `GET /v1/userinfo` (or discovered userinfo endpoint), reading `sub` and `email`. If the same `sub` is already connected to another user, reject with `account_in_use`. If no refresh token is returned, revoke best-effort and flash `no_refresh_token`.

The first integration is read-only and limited to message listing/classification. A future implementation could offer private repository access through an explicit permission flow; that is outside this phase.

| Error code | Meaning |
| --- | --- |
| `INTEGRATION_NOT_CONFIGURED` | Server OAuth credentials are absent. |
| `INTEGRATION_NOT_CONNECTED` | Connect Gmail before syncing. |
| `INTEGRATION_REAUTH_REQUIRED` | Gmail access expired; reconnect. |
| `UPSTREAM_UNAVAILABLE` | Google or the safe outbound request failed. |
| `GMAIL_ACCESS_DENIED` | User denied access or revoked consent. |

OAuth tokens are encrypted using the existing AES-256-GCM keyring with record-bound context `oauth-token:<userId>:<connectionId>`. Redis stores only hashed OAuth state keys and short-lived one-time flash results. The callback requires the matching signed-in session, consumes state once, and always redirects to the fixed `${WEB_ORIGIN}/#inbox` URL. Status responses expose connection state and public account metadata but never tokens.

The callback reads only `code`, `state`, `error`, `error_description`, `error_uri`, and `iss`; each must be a single string of at most 512 characters. Repeated known parameters and oversized values produce `invalid_state`; unknown parameters are ignored. Validation, exchange, and unexpected handler failures do not produce a JSON callback response: the browser receives the same fixed 302 redirect, with the result available through the one-time status flash. Logs contain only the request ID and fixed flash code. Callback flash codes are `connected`, `access_denied`, `invalid_state`, `exchange_failed`, `scope_missing`, `no_refresh_token`, `account_in_use`, and `upstream_unavailable`.

Official references:
- [Gmail API scopes](https://developers.google.com/gmail/api/scopes)
- [OAuth 2.0 for Web Server Applications](https://developers.google.com/identity/protocols/oauth2/web-server)
- [OAuth 2.0 PKCE](https://tools.ietf.org/html/rfc7636)
- [RFC 9207 Authorization Server Metadata](https://www.rfc-editor.org/rfc/rfc9207)

See [authorization](authorization.md), [secret storage](secrets.md), and [database](database.md) for ownership and persistence rules.

## GitHub public repositories (verified 2026-12-12)

Career Agent connects through GitHub's OAuth App web application flow. The browser visits `GET https://github.com/login/oauth/authorize`; the backend exchanges the temporary code at `POST https://github.com/login/oauth/access_token`. The authorization request includes the registered callback URI, a cryptographically random `state`, and PKCE S256 (`code_challenge` and `code_challenge_method=S256`). GitHub documents PKCE for OAuth Apps on github.com. The callback URI is exactly `${WEB_ORIGIN}/api/v1/integrations/github/callback`; in local development the Vite proxy forwards that path to the backend. Codes expire after ten minutes. `Accept: application/json` requests the JSON token response. The exchange includes the PKCE verifier and redirect URI. GitHub may return access-token expiry and refresh-token fields for expiring-token grants; GitHub's documentation says newly registered apps will be required to use expiring user tokens starting 2027-01-05.

The app requests **no scope**. That limits a first grant to public data and avoids private repository or write access. GitHub may retain scopes granted earlier, so the backend checks the token response and immediately revokes and rejects a grant with any scope other than empty or `read:user`. It never calls GitHub write endpoints, except the OAuth token revocation endpoint during disconnect or rejection of an over-scoped grant.

GitHub may include the RFC 9207 `iss` authorization-response parameter. The expected issuer is `${GITHUB_OAUTH_BASE_URL}/login/oauth` (for GitHub.com: `https://github.com/login/oauth`); the backend compares a present value exactly and consumes the OAuth state before returning `issuer_mismatch` on a mismatch, without exchanging the code. The parameter remains optional for compatibility with callbacks created before GitHub's rollout. GitHub's [authentication discovery documentation](https://docs.github.com/en/apps/github-authentication-discovery-endpoints) identifies the GitHub.com issuer as `https://github.com/login/oauth` (verified 2026-12-12). GitHub's community report [#192143](https://github.com/orgs/community/discussions/192143), dated April 10, 2026 and answered by GitHub staff on April 15, reports the same exact callback value and rollout.

The backend identifies the account with `GET https://api.github.com/user` and reads public repositories with `GET https://api.github.com/user/repos?visibility=public&affiliation=owner&sort=pushed&per_page=100&page=N`, following the `Link` header for at most three pages. A token without user scopes can access public user and repository data; the authenticated-user endpoint identifies the token owner. API calls send `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2026-03-10`, and `User-Agent: CareerAgent/1.0`. GitHub's REST API communicates primary rate limits through `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Used`, and `X-RateLimit-Reset`; secondary limits may respond with 403 or 429. Rate exhaustion is returned as `UPSTREAM_UNAVAILABLE`, without exposing provider response text.

Disconnect and rejection of an over-scoped grant use `DELETE https://api.github.com/applications/{client_id}/grant`, authenticated with the OAuth app client id and secret using HTTP Basic authentication and the access token in the JSON body. Revocation is best-effort on user disconnect; local data is deleted regardless.

Create a GitHub OAuth App in its developer settings. Set its authorization callback URL to the exact value `${WEB_ORIGIN}/api/v1/integrations/github/callback` for the deployment (for local development: `http://localhost:5173/api/v1/integrations/github/callback`). Configure `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` only in the backend secret store. Non-production fake-server URL overrides are available for tests; URL overrides are rejected in production.

OAuth tokens are encrypted using the existing AES-256-GCM keyring with record-bound context `oauth-token:<userId>:<connectionId>`. Redis stores only hashed OAuth state keys and short-lived one-time flash results. The callback requires the matching signed-in session, consumes state once, and always redirects to the fixed `${WEB_ORIGIN}/#github` URL. Status responses expose connection state and public account metadata but never tokens.

The callback reads only `code`, `state`, `error`, `error_description`, `error_uri`, and `iss`; each must be a single string of at most 512 characters. Repeated known parameters and oversized values produce `invalid_state`; unknown parameters are ignored. Validation, exchange, and unexpected handler failures do not produce a JSON callback response: the browser receives the same fixed 302 redirect, with the result available through the one-time status flash. Logs contain only the request ID and fixed flash code. Callback flash codes are `connected`, `access_denied`, `invalid_state`, `exchange_failed`, `scope_too_broad`, `account_in_use`, `upstream_unavailable`, and `issuer_mismatch`.

The first integration is read-only and limited to public repositories. A future GitHub App could offer private repository access through an explicit, narrower installation permission flow; that is outside this phase.

| Error code | Meaning |
| --- | --- |
| `INTEGRATION_NOT_CONFIGURED` | Server OAuth credentials are absent. |
| `INTEGRATION_NOT_CONNECTED` | Connect GitHub before syncing. |
| `INTEGRATION_REAUTH_REQUIRED` | GitHub rejected the stored token; reconnect. |
| `UPSTREAM_UNAVAILABLE` | GitHub or the safe outbound request failed. |
| `RATE_LIMITED` | The per-user connection or sync request limit was reached. |

See [authorization](authorization.md), [secret storage](secrets.md), and [database](database.md) for ownership and persistence rules.

### Official references

- [Authorizing OAuth Apps, state, PKCE, code exchange, scopes, and expiring tokens](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)
- [Get the authenticated user](https://docs.github.com/en/rest/users/users#get-the-authenticated-user)
- [List repositories for the authenticated user](https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user)
- [REST API rate limits and headers](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
- [Revoke OAuth application grants or tokens](https://docs.github.com/en/rest/apps/oauth-applications)
