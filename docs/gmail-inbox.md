# Gmail career inbox (Phase 11)

Verified against official Google docs on **2026-12-20**.

## Verified Google/Gmail facts

- OAuth web server flow (Google Identity): authorization endpoint `https://accounts.google.com/o/oauth2/v2/auth`; token endpoint `https://oauth2.googleapis.com/token` (or discovery `token_endpoint`); revoke endpoint `https://oauth2.googleapis.com/revoke`. Use `access_type=offline` to receive a refresh token for offline access; use `prompt=consent` to force the consent screen when you need to ensure a refresh token is returned. The token response includes `access_token`, `expires_in`, `token_type`; `refresh_token` is returned only when consent was granted for offline access (and can be omitted on later grants). `invalid_grant` can indicate an expired/revoked refresh token, token limit, password change/session revocation, or testing-app 7-day expiry. PKCE (S256) is supported for web server flows; this implementation uses `state` + PKCE S256. The granted `scope` in the token response must be checked because users can decline/uncheck granular permissions.
- Granular consent: Google may return a subset of requested scopes; the app must verify required scopes were granted before storing/using tokens. Missing required scope => do not store connection; revoke issued token and return fixed flash.
- OIDC userinfo: `https://openidconnect.googleapis.com/v1/userinfo` (or discovered userinfo endpoint) returns user identity claims including `sub` and, when `email` scope is granted and available, `email`/`email_verified` (exact fields depend on scopes/claims). We request `openid email` and read `sub` + `email`.
- Gmail scopes (Gmail API scopes page): `https://www.googleapis.com/auth/gmail.readonly` is a **restricted** scope ("Read all resources and their metadata—no write operations"). `https://www.googleapis.com/auth/gmail.metadata` is also restricted and allows metadata access but not message body; `messages.list` supports `q` generally, while metadata scope is intended for headers/metadata workflows. Decision: use `gmail.readonly` (restricted) because we need search/filtering and controlled body extraction for classification; we never use write scopes.
- Gmail API methods used (REST v1): `users.messages.list` (`GET /gmail/v1/users/{userId}/messages`) supports `q`, `maxResults`, `pageToken`, `labelIds`, `includeSpamTrash`. `users.messages.get` supports `format=metadata` with repeated `metadataHeaders` and `format=full` (parsed payload body parts, base64url encoded). `users.getProfile` returns `emailAddress`, `messagesTotal`, `threadsTotal`, `historyId`. `users.history.list` uses `startHistoryId`, supports `historyTypes` (including `messageAdded`), `maxResults`, `pageToken`; returns `404` when `startHistoryId` is too old/invalid for history (app must fall back to full resync window).
- Quota/backoff: Gmail API uses quota units per method (per Google docs; list/get/profile/history are lightweight compared to send/modify but still quota-counted). Handle `429`/`5xx` with exponential backoff and honor `Retry-After` when present. Do not retry permanent 4xx (except transient cases explicitly handled).
- Gmail web message link format: `https://mail.google.com/mail/u/0/#all/<messageId>` (message id in Gmail web UI URL fragment) is used for opening a message; only message/thread ids are used, no sensitive query data.
- Restricted scope/testing mode notes: Gmail restricted scopes require OAuth verification and security assessment for public production apps; in testing mode refresh tokens expire after 7 days and consent is limited to test users. This phase is designed for local/personal/test use until verification is completed.
- RFC 9207 issuer: Google may include `iss` in authorization response; verify exact expected issuer when present. If mismatched, fail with fixed flash and do not exchange/store.

## Implementation decisions

- Scopes requested: `openid email https://www.googleapis.com/auth/gmail.readonly`.
- Reuse Phase 8 OAuth primitives (`oauth_state`, flash, encrypted token storage, audit). Add `GMAIL` provider support.
- `provider_account_id` = Google `sub`; `provider_login` = mailbox email.
- Store refresh/access tokens encrypted; access token refreshed under Redis per-connection lock.
- If granted scope is missing `gmail.readonly`: revoke token, store nothing, flash `scope_missing`.
- If no refresh token returned: revoke best-effort, store nothing, flash `no_refresh_token`.
- Raw email bodies/snippets/attachments are never stored. Only validated classification fields are stored.
- Non-career message IDs are remembered in Redis set `gmail:seen:<connectionId>` (30-day TTL) to avoid repeated AI cost.
- Each sync stores only the latest run's counts on `email_sync_states`: added career messages, AI classification failures, and skipped candidates (scorer exclusions or AI replies marked non-career). Failed AI ids remain unseen for a later history sync. `last_synced_at` advances when candidate processing completes, including partial runs; `last_error_code` is reserved for a run that fails as a whole.
- `GMAIL_INCLUDE_JOB_ALERTS` defaults to `false`. Sender and subject rules for recommendation digests, job alerts and newsletters run before full-message fetch and AI classification. A strong personal event in the subject or snippet (such as an application update, interview, assessment, offer, or next steps) overrides the exclusion. Set the flag to `true` to include recommendation alerts for users who want them.
- AI classification uses `AiService.generate` feature `email-classify`, temperature 0, maxTokens 700, low reasoning effort.
- Sync runs as BullMQ `gmail-sync` job in the existing worker process; API enqueues task id only.

## Security/data minimization

Stored: Gmail message id/thread id, sender name/address, subject, received date, category, company (grounded), summary, importantDates, action flags, handled, provider/model metadata, timestamps. Not stored: body, snippet, attachments, headers beyond those needed, OAuth tokens in plaintext, prompts/model output.

Sent to AI: sender display name/address, subject, received date, capped plain-text body (max `GMAIL_BODY_CHARS`), today's date. Never sent: other headers, Gmail IDs, attachment names/data, OAuth tokens.

## Candidate query

Deterministic scoring excludes recommendation alerts such as “new jobs for you”, “recommended jobs” and LinkedIn `jobalerts-noreply` mail before fetching message bodies. Personal application events from the same sender remain candidates. Job recommendations, alerts, digests, marketing and newsletters are not career-related events.

Default query constant (documented in code): `newer_than:${days}d -category:social -in:spam -in:trash (subject:(interview OR application OR applied OR offer OR assessment OR "coding challenge" OR "next steps" OR candidate OR recruiter OR hiring OR position OR role OR vacancy OR shortlisted OR regret OR unfortunately OR "thank you for applying") OR from:(greenhouse.io OR lever.co OR workablemail.com OR workable.com OR smartrecruiters.com OR icims.com OR myworkday.com OR ashbyhq.com OR linkedin.com OR indeed.com OR glassdoor.com))`

## Grounding/validation

- Parse JSON (plain/fenced), retry once on invalid JSON.
- `isCareerRelated=false` => skip/store nothing, mark seen.
- Category must be enum.
- A date grounded in email text without a stated time is stored as `YYYY-MM-DD`; date values display in UTC without an invented time. Timed dates retain their timestamp.
- Company kept only if present in sender/subject/body (case-insensitive).
- Summary/actionText sentences containing digits/URL/email not present in source are dropped; control chars/HTML/markdown links stripped.
- importantDates kept only when `dateText` appears verbatim in source (normalized whitespace/case) and has label; `iso` kept only when parseable, within -1y..+2y of today, and day+month evidence appears in dateText.
- Empty summary after cleaning => fixed neutral category fallback.

## Verification / security assessment

Public launch with Gmail restricted scope requires Google OAuth app verification and restricted-scope security assessment (annual CASA for applicable restricted scopes). Testing mode/personal use does not replace verification for public users; testing-mode refresh tokens expire in 7 days.
