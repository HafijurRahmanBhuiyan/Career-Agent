# Career profile

Phase 4 replaces the browser-only Career Profile (`localStorage`) with a
server-persisted profile owned by the signed-in user. The UI is unchanged; the
only new visible behaviour is that the profile follows the user across browsers.

## Endpoints

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/v1/profile` | session | Returns the profile, or an empty profile with `version: 0` |
| `PUT` | `/api/v1/profile` | session + Origin + CSRF | Atomically replaces the whole profile |

Both endpoints return the same shape and send `Cache-Control: no-store`:

```json
{
  "profile": {
    "background": "STUDENT",
    "fullName": "",
    "headline": "",
    "contactEmail": "",
    "phone": "",
    "location": "",
    "linkedinUrl": "",
    "githubUrl": "",
    "summary": "",
    "achievements": "",
    "referencesText": "",
    "hiddenSections": [],
    "skills": [],
    "languages": [],
    "education": [],
    "experience": [],
    "projects": [],
    "certifications": [],
    "activities": [],
    "publications": []
  },
  "version": 0
}
```

`PUT` requires `Content-Type: application/json`, an `Origin` header exactly
equal to `WEB_ORIGIN`, and `X-CSRF-Token` matching the current session. It uses
the same error envelope as every other API:

```json
{
  "error": {
    "code": "CONFLICT",
    "message": "Profile version conflict",
    "requestId": "..."
  }
}
```

OpenAPI is generated from the controller and DTO decorators at `/api/docs` and
`/api/docs-json` when Swagger is enabled.

## Ownership and scoping

- The user id always comes from the validated session (`@CurrentUser()`), never
  from the request body.
- Every read and write is filtered by that `user_id`. A body containing
  `userId`, `role` or any other unknown property is rejected by the global
  validation pipe.
- Client-supplied entry `id` fields are also rejected; ids are server-owned.
- Deleting a user cascades to every profile table.

## Replace-all and optimistic concurrency

`PUT` replaces the entire profile: fields, child rows and their order. The
request must include `version` and every top-level field: `background`,
`fullName`, `headline`, `contactEmail`, `phone`, `location`, `linkedinUrl`,
`githubUrl`, `summary`, `achievements`, `referencesText`, `hiddenSections`,
`skills`, `languages`, `education`, `experience`, `projects`, `certifications`,
`activities` and `publications`. Empty values must be sent explicitly to clear a
field or list. Entry-level fields remain optional.

| Request | Behaviour |
| --- | --- |
| `version: 0` and no profile row | Creates the profile at version `1` |
| `version: 0` and a row exists | `409 CONFLICT` |
| `version` matches the stored row | Updates and increments to `version + 1` |
| `version` is stale or the row is missing | `409 CONFLICT` |
| A required top-level field is missing, or `version` is missing/not a non-negative integer | `400 VALIDATION_ERROR` with field details; no data changes |

The version check uses a conditional `UPDATE ... WHERE user_id = ? AND version = ?`
inside the same transaction as the child-row replacement, so two simultaneous
saves cannot both succeed. The response profile is read with its child rows
inside the write transaction, which uses a 5000 ms `maxWait` and 15000 ms
`timeout`. The loser receives `409 CONFLICT` and must reload.

## Validation

Strings are trimmed and `\r\n` is normalised to `\n`. NUL characters are
rejected. Unknown fields are rejected at every nesting level.

| Field | Rule |
| --- | --- |
| `background` | `STUDENT`, `PROFESSIONAL` or `RESEARCH` |
| `fullName`, `headline`, `location` | at most 200 characters |
| `contactEmail` | empty string or valid email, at most 254 characters |
| `phone` | at most 200 characters |
| `linkedinUrl`, `githubUrl` | empty string or `http`/`https` URL, at most 500 characters |
| `summary` | at most 3000 characters |
| `achievements` | at most 4000 characters |
| `referencesText` | at most 2000 characters |
| `hiddenSections` | array of allowed section names, no duplicates required |
| `skills` | at most 100, each at most 60 characters, case-insensitive de-duplication |
| `languages` | at most 20, each at most 80 characters |
| `education` | at most 15 entries |
| `experience` | at most 30 entries |
| `projects` | at most 40 entries |
| `certifications` | at most 40 entries |
| `activities` | at most 30 entries |
| `publications` | at most 60 entries |

Allowed `hiddenSections` values: `summary`, `education`, `experience`,
`projects`, `skills`, `certifications`, `activities`, `achievements`,
`languages`, `publications`, `references`.

### Education

- `level`: `SSC`, `O_LEVEL`, `HSC`, `A_LEVEL`, `DIPLOMA`, `BACHELOR`, `MASTER`,
  `MBA` or `PHD`.
- `passingYear`: integer `1950`–`2100` or `null`; the database has a matching
  `education_year_range` CHECK constraint.
- `resultScale`: `CGPA_4`, `CGPA_5`, `PERCENTAGE`, `CLASS_DIVISION` or `null`.
- `resultValue`:
  - `SSC`/`HSC` results must be numeric from `0` to `5` when provided.
  - `O_LEVEL`/`A_LEVEL` results are free text (for example `5A*`).
  - `CGPA_4` must be numeric from `0` to `4`, `CGPA_5` from `0` to `5`,
    `PERCENTAGE` from `0` to `100`; `CLASS_DIVISION` is free text.
  - Board and overseas levels store `resultScale: null` regardless of the
    submitted scale.
- `thesis`: at most 4000 characters.

### Experience

- `employmentType`: `FULL_TIME`, `PART_TIME`, `INTERNSHIP`, `FREELANCE` or
  `CONTRACT`.
- `startMonth`, `endMonth`: `YYYY-MM` or `null`.
- `endMonth` must not be earlier than `startMonth` unless `isCurrent` is true.
  Current roles are stored with `endMonth: null`; the database enforces
  `experiences_dates_ordered`.
- `description`: at most 4000 characters.

### Other entries

- Projects: `name` and `url` are validated like the corresponding top-level
  text/URL fields; `techStack` and `description` allow up to 4000 characters.
- Certifications, activities and publications are stored in `profile_items` as
  JSON keyed by kind; their fields are length-limited the same way as the
  equivalent profile text.
- A child entry is dropped by the service when it has no user-entered content
  (text, passing year or month) beyond enum defaults.
- Child order is the array order of the request (`sort_order`).
- Skills are trimmed, blanks removed, and case-insensitive duplicates removed
  (first spelling wins). A unique `(user_id, name_key)` index backs this.

Before a save, the frontend trims LinkedIn, GitHub/portfolio and project links.
For a non-empty URL with no scheme it adds `https://`; existing schemes are
preserved so invalid schemes such as `javascript:` are rejected by the API.
Validation errors appear as a single field-specific save notice. The same
notice is repeated at most once every 30 seconds while saves keep failing; a
different validation message appears immediately. A successful save resets the
reminder window. Validation failures do not trigger automatic retries, and
local profile data remains available for correction.

## Privacy

- No profile text is logged. Request logging captures method, path, status,
  request id and timing only; cookies and authorization headers are redacted.
- The API only returns the caller's profile. There is no admin or public read.
- Responses are not cached by the frontend, and the database stores nothing
  outside PostgreSQL.

## Frontend integration

- `src/api/profile.js` is a pure adapter between the API enums/field names and
  the existing frontend shape (`D` in `src/lib/constants.js`). It assigns client
  ids from server ids and strips client ids before saving.
- `src/api/profileSync.js` owns the save behaviour:
  - load once on mount, share concurrent loads, and keep completed loads from
    overwriting local edits after an effect remount; then debounce edits for
    1500 ms;
  - serialize saves so only one request is in flight;
  - send the current `version` and adopt the returned version;
  - on `409`, reload the server profile and show the existing toast;
  - show field-specific validation details for `400 VALIDATION_ERROR` without
    retrying automatically; the next edit schedules the next save;
  - retry network/5xx failures with exponential backoff, notifying once per
    failure streak;
  - flush pending edits with `keepalive` when the page is hidden or unloaded;
  - import the legacy `ca:<email>` `localStorage` value only when the server
    profile is empty and version `0`, then delete the key only after a
    successful save. Invalid legacy data is left in place and reported.
- `src/api/useProfile.js` connects the adapter and sync layer to React state.
- `src/pages/Shell.js` renders the existing pages after load and an in-place
  neutral loading/error placeholder while the profile is unavailable. No other
  UI, styles, copy or markup changed.

## Database

Migration `20261204090008_add_profile` adds the enums `ProfileBackground`,
`EducationLevel`, `ResultScale`, `EmploymentType` and `ProfileItemKind`, plus:

- `profiles` (one row per user, `user_id` primary key, `version`)
- `education`, `experiences`, `projects` (one row per entry, ordered by `sort_order`)
- `profile_items` (certification/activity/publication JSON)
- `profile_skills` (unique `(user_id, name_key)`)
- `profile_languages`

Every child table has a `user_id` foreign key to `users` with `ON DELETE CASCADE`
and an index on `(user_id, sort_order)`. See `docs/database.md`.
