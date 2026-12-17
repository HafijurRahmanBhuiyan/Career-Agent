# LinkedIn connection and posts (verified 2026-12-17)

Career Agent connects one LinkedIn member account, saves local text drafts, and publishes only after the member confirms the exact saved text in the approval modal. It requests only `openid profile w_member_social`: OIDC scopes identify the member and `w_member_social` permits member-authored posts. It does not request `email`, `r_member_social`, organization permissions, or any feed-read permission. It never reads the feed, messages, or existing posts.

## Verified LinkedIn facts

The official [authorization code guide](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow) documents `GET https://www.linkedin.com/oauth/v2/authorization` and `POST https://www.linkedin.com/oauth/v2/accessToken`. The authorization request uses `response_type=code`, `client_id`, exact `redirect_uri`, `state`, and a URL-encoded, space-delimited `scope`. The token exchange is `application/x-www-form-urlencoded` and includes `grant_type=authorization_code`, `code`, `client_id`, `client_secret`, and `redirect_uri`. The response has `expires_in`; LinkedIn currently documents access tokens as lasting 60 days. Programmatic refresh tokens are available only to a limited set of partners; standard self-serve apps do not receive them. The standard web authorization guide does not document PKCE parameters; PKCE appears in LinkedIn's native-client guide, so this web flow does not send PKCE.

The [OIDC discovery document](https://www.linkedin.com/.well-known/openid-configuration) identifies issuer `https://www.linkedin.com`, authorization endpoint `https://www.linkedin.com/oauth/v2/authorization`, token endpoint `https://www.linkedin.com/oauth/v2/accessToken`, and userinfo endpoint `https://api.linkedin.com/v2/userinfo`. OIDC `profile` permits `GET /v2/userinfo`; its relevant response fields are `sub`, `name`, and `picture`. `sub` is persisted as `provider_account_id`; name is the display name and an HTTPS picture is retained as the avatar. A present callback `iss` must equal the discovery issuer.

The [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api?view=li-lms-2026-11) uses `POST https://api.linkedin.com/rest/posts`, requires `LinkedIn-Version: YYYYMM` and `X-Restli-Protocol-Version: 2.0.0`, and returns `201` with the post URN in `x-restli-id`. Text posts send `author` (`urn:li:person:{sub}`), escaped `commentary`, `visibility: PUBLIC`, `distribution.feedDistribution: MAIN_FEED`, `lifecycleState: PUBLISHED`, and `isReshareDisabledByAuthor: false`. The API's error table includes 400 field errors, 401, 403, 404, 409, 422, 429 and 5xx; errors have structured codes. `FIELD_LENGTH_TOO_LONG` is documented for commentary beyond its allowed maximum, but the public Posts API docs do not state its numeric value. Career Agent therefore applies its required 3,000-character limit without claiming that this is LinkedIn's numeric provider limit. Posts API documentation does not publish an exact member daily post quota; LinkedIn says endpoint/member daily limits vary by app and are visible in the Developer Portal analytics. Career Agent adds a shared Redis limit of five publish attempts per user per hour by default.

The current recent Marketing API version verified on this date is `202611` (active, latest in the [version migration table](https://learn.microsoft.com/en-us/linkedin/marketing/versioning?view=li-lms-2026-11)). `LINKEDIN_API_VERSION` is configurable and validated as six digits. The [little text format](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format?view=li-lms-2026-11) reserves and requires escaping every instance of: `" | { } @ [ ] ( ) < > # \\ * _ ~`. Career Agent prefixes each reserved character with a backslash so mentions, hashtags, templates, parentheses, URLs, and other user text remain literal. It does not add mention or hashtag templates.

LinkedIn documents post URLs as `https://www.linkedin.com/feed/update/{post-URN}/`. No self-serve OAuth token revocation endpoint is documented for this flow, so disconnect deletes the local encrypted token and does not attempt revocation. LinkedIn's general API limits are per endpoint and reset at midnight UTC; exact Posts API member quotas are available to each app in Developer Portal Analytics, not in public docs. The older UGC Posts docs describe a maximum daily share limit and duplicate rejection as HTTP 422, but publish no numeric daily quota and the current Posts API documents generic `UNPROCESSABLE_ENTITY`; the implementation only classifies a duplicate when the structured provider `code` explicitly indicates duplicate content.

## Connection and app setup

Configure `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` in the backend secret store. Both are required together. The exact app redirect URI is `${WEB_ORIGIN}/api/v1/integrations/linkedin/callback`; register the deployment's literal expanded URI in the LinkedIn Developer Portal. Non-production tests may override `LINKEDIN_OAUTH_BASE_URL` and `LINKEDIN_API_BASE_URL`; production rejects those overrides.

Create a LinkedIn developer app, associate it with the required company page, add a public privacy-policy URL to the app details, then request the **Sign In with LinkedIn using OpenID Connect** and **Share on LinkedIn** products. The second product provides `w_member_social`. Product access and app verification/approval are controlled by LinkedIn. The privacy policy must explain the member data accessed, token storage, publishing behavior, disconnect, and retention.

## Approval and publishing state machine

`DRAFT` and `FAILED` can be edited or explicitly approved. Approval stores `approved_hash = content_hash`, a timestamp, and the new version. Editing different text returns the post to `DRAFT` and clears approval and error data. Only a version-matched `APPROVED` post whose approval hash equals its current normalized content hash can atomically enter `PUBLISHING`. That conditional update is the single-use gate; a concurrent or repeated call that loses it never calls LinkedIn. `PUBLISHING` becomes `PUBLISHED` only after HTTP 201 and a valid `x-restli-id`, otherwise it becomes `FAILED` with a fixed code and consumes approval. A `PUBLISHING` record older than two minutes is lazily changed to `FAILED / PUBLISH_UNCERTAIN` when listed or read by publish.

Network failures, timeouts, and 5xx responses have unknown outcomes: Career Agent records `PUBLISH_UNCERTAIN`, does not retry, and asks the member to check their LinkedIn profile before trying again. A new attempt needs a fresh approval. A LinkedIn 401 or locally expired `expires_in` marks the connection `NEEDS_REAUTH`; standard self-serve refresh is not available, so reconnect is required. Disconnect removes the encrypted connection but keeps local history. Deleting a local `PUBLISHED` row does not delete the live LinkedIn post.

The frontend stores drafts only on the server. It shows the exact saved text and the posting account in the approval modal. Closing the modal performs no write. The confirm action approves, then publishes using the version returned by approval.

## API version maintenance

At least once per year, review LinkedIn's Marketing API version table and release notes. Move `LINKEDIN_API_VERSION` to a currently active `YYYYMM` version, inspect every intervening change that affects Posts API, and run the fake-provider and real LinkedIn app smoke checks before deployment. Update the default in config and this document with the verification date. Never send an inactive or malformed version; LinkedIn may return 426 with a structured `code` such as `NONEXISTENT_VERSION`.

Official references (reviewed 2026-12-17):

- [OAuth authorization code flow](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow)
- [Sign In with LinkedIn using OIDC](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2)
- [OIDC discovery metadata](https://www.linkedin.com/.well-known/openid-configuration)
- [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api?view=li-lms-2026-11)
- [Little text format](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format?view=li-lms-2026-11)
- [Marketing API versioning](https://learn.microsoft.com/en-us/linkedin/marketing/versioning?view=li-lms-2026-11)
- [LinkedIn API rate limits](https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits)
- [Programmatic refresh tokens](https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens)
