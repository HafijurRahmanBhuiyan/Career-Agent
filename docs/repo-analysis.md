# GitHub repository analysis

Phase 9 analyzes public GitHub repositories synced to the user's account in a background worker. A user can analyze any of their synced repositories whether it is currently selected or not; explicit `repoIds` are resolved by `user_id` and repository identity. When `repoIds` is omitted, the API keeps the existing default of all selected repositories. Foreign and unknown ids return 404 without creating tasks. Only a grounded summary is returned. It does not write to GitHub or to the user's profile or CV. Analysis source text, prompts and model output are not persisted in task rows, Redis payloads, usage records, API errors or application logs. The stored analysis contains the validated result, languages, commit SHA, provider/model metadata, file count and truncation flag.

## Verified GitHub REST behavior

The endpoints and response behavior below were checked against the official GitHub REST documentation on **2026-12-13**.

- `GET /repos/{owner}/{repo}/commits?per_page=1` without a branch/ref uses the default branch; one request obtains the head commit SHA used to pin the remaining reads.
- `GET /repos/{owner}/{repo}/languages` returns language names with byte counts, not percentages. Percentages are derived locally.
- `GET /repos/{owner}/{repo}/readme?ref={sha}` returns the README content and `size`; the content is Base64 encoded and the response reports `encoding`.
- `GET /repos/{owner}/{repo}/git/trees/{sha}?recursive=1` returns the recursive tree and a `truncated` flag. GitHub documents a limit of 100,000 entries or 7 MB; a truncated tree remains usable as a partial result and is recorded as such.
- A file fetched through `GET /repos/{owner}/{repo}/contents/{path}?ref={sha}` includes its size, Base64 content and encoding for ordinary files.
- Requests send `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2026-03-10`, a User-Agent and the user token. Redirects are not followed. Only the configured safe GitHub API host is allowed.
- Primary and secondary rate limits can appear as HTTP 403 or 429. `X-RateLimit-Remaining`, `X-RateLimit-Reset`, and `Retry-After` are the documented indicators; the worker retries transient rate-limit responses with backoff.

Sources: [repository endpoints](https://docs.github.com/en/rest/repos/repos), [contents and README](https://docs.github.com/en/rest/repos/contents), [Git trees](https://docs.github.com/en/rest/git/trees), [commits](https://docs.github.com/en/rest/commits/commits), [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).

## Selection, limits and privacy

The worker reads the default-branch head, language byte counts, README (up to 30 KB), recursive tree and deterministic allowlisted files. It prefers README, project manifests/configuration, GitHub Actions workflows and obvious entry points. It skips lockfiles, generated/minified files, dependency/build/vendor directories, binary extensions and files containing NUL bytes. Paths resembling `.env*`, private keys, credentials, or secrets are excluded. Defaults cap analysis at 12 files, 40,000 bytes per file and 120,000 bytes total; the tree and GitHub JSON responses also have hard response-size limits. `ANALYSIS_MAX_FILES`, `ANALYSIS_MAX_FILE_BYTES`, and `ANALYSIS_MAX_TOTAL_BYTES` configure these limits.

Before the AI call, the worker redacts private-key blocks, GitHub token prefixes (`ghp_`, `gho_`, related `gh*` tokens and `github_pat_`), AWS access key ids (`AKIA`), `sk-` tokens, `xox` tokens, Google API keys (`AIza`), JWT-like strings, and values on lines whose key contains `SECRET`, `TOKEN`, `PASSWORD` or `KEY`. Content is explicitly framed as untrusted data in the prompt and is never treated as instructions.

The worker derives languages, dependency names, tooling flags and a shallow directory outline before generation. It asks the configured AI provider for a bounded JSON response and validates it against those signals and source text. Unsupported technologies are removed; unsupported numeric claims, URLs and email addresses are removed from features/highlights. Summary and architecture keep supported sentences while dropping only sentences with unsupported numbers, URLs or email addresses. Output fields are length-limited and stripped of HTML-like tags, markdown links and control characters. Invalid JSON/schema and provider-reported truncation get one in-job retry; an empty validated summary fails with `AI_INVALID_RESPONSE`. Failure diagnostics include only a reason, finish reason and output token count, never model text.

Reasoning models can use much of their output-token allowance for hidden reasoning, leaving a truncated or empty JSON response. `ANALYSIS_MAX_OUTPUT_TOKENS` defaults to 6000 (valid range 500–16000); the worker retries once with a brief instruction when the provider signals truncation or validation finds invalid JSON/schema. For JSON output, a non-reasoning model is more reliable.

## What is read and what is not

The worker reads the README (up to 30 KB), dependency manifests and configuration, a few obvious entry files, GitHub's language byte counts converted to percentages, and a two-level directory outline capped at 80 entries. If there is no README and no manifest or entry file was readable, it falls back to a partial source sample of up to five shallow, larger text files. Supported extensions include Python, JavaScript/TypeScript, Java/Kotlin, Go, Rust, C/C++, C#, PHP, Ruby, Swift, Dart, HTML/CSS/SCSS, SQL, shell and Jupyter notebooks. Test/spec, dependency, build, generated, minified, binary and secret-like files are excluded. The sample is capped at 20 KB per file and 60 KB total; notebooks contribute only code-cell sources and markdown-cell text, never outputs. These results are marked as truncated and `sourceSampleOnly`.

For this fallback, technologies are grounded in GitHub language data, imports visible in the sample, file extensions and file names. The prompt explicitly treats the sample as partial and asks for conservative descriptions. The worker does not send the repository's full source code. Normal analysis defaults cap selection at 12 files, 40,000 bytes per file and 120,000 bytes total; secret-like text is redacted before any AI request. A single unreadable file is skipped and never fails the whole analysis.

Deeper analysis could read more allowlisted files or summarize selected directories in separate calls. That increases GitHub and AI requests, token cost, latency and the amount of repository text crossing to the AI provider, which also increases the chance that an overlooked secret reaches a provider. Any expansion should retain path/size limits and redaction, and should be covered by privacy tests.

Head and tree lookups are required. An empty repository gets `REPO_EMPTY`; 404, redirects and other permanent repository failures get `REPO_UNAVAILABLE`. If no README, manifest or entry file can be read, the task fails permanently with `INSUFFICIENT_CONTENT`. Rate limits, server errors, timeouts and network errors retry; optional README/language/file 4xx responses are treated as unavailable content, except authentication and exhausted rate limits.

`task_runs.ref_id` intentionally has no foreign key. Deleting a repository cascades its `repo_analyses` row but leaves historical task rows. A queued task whose repository was deleted is processed once and ends as `FAILED` with `REPO_UNAVAILABLE`; deleting the user cascades both task and analysis rows.

Analysis requires an active GitHub connection and a usable AI provider. The request is limited per user and active tasks are capped. Duplicate active requests for one repository reuse its task. An unchanged head SHA reuses the stored result unless the user forces re-analysis. The UI polls only while tasks are queued/running and does not store analysis text in browser storage.
