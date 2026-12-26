# Background jobs

Assistant conversations are synchronous HTTP requests, not background jobs. The per-user in-flight lock and request rate limit are shared through Redis. The graph has a bounded recursion limit and calls `AiService.generate` with the batch request and total timeout settings, additionally bounded by `ASSISTANT_TOTAL_TIMEOUT_MS`. No assistant task rows or worker jobs are created.

Phase 9 adds a BullMQ queue named `repo-analysis`, a separately runnable Nest application-context worker, durable task rows and a task-status API. Queue payloads contain only `{ taskRunId }`; the worker reloads ownership, the synced repository row and the active GitHub connection from PostgreSQL, decrypting the GitHub token only while processing. Explicitly requested repository ids need to belong to the user but do not need to be selected; omitting ids still targets selected repositories. The API readiness endpoint stays independent of Redis queue health. Task status responses include a queue health boolean.

## Verified BullMQ and Redis behavior

Checked against the official BullMQ documentation on **2026-12-13**. The pinned package is `bullmq` **6.7.11** (latest release shown by the changelog on 2026-12-13). The implementation uses the plain `Queue` and `Worker` APIs with a small Nest wrapper; it does not depend on `@nestjs/bullmq`.

- Queue defaults use `attempts: 3` and exponential backoff. BullMQ recommends throwing an `Error` for retryable failures; permanent failures use `UnrecoverableError`.
- Completed jobs are retained for at most one hour and 200 jobs; failed jobs for one day. Retention makes queue inspection useful while keeping Redis bounded.
- Workers detect stalled jobs and can return them to waiting; BullMQ 2 and newer no longer require a separate `QueueScheduler` for stalled-job recovery.
- `Worker.close()` stops taking new jobs and waits for active jobs. The worker process handles SIGINT and SIGTERM, closes the worker, then closes Redis and Nest connections.
- Worker Redis connections require `maxRetriesPerRequest: null`. The producer uses a bounded request retry count so an unavailable Redis can fail the HTTP enqueue request instead of hanging.
- BullMQ recommends Redis `maxmemory-policy noeviction`; eviction can remove queue keys and break queue state. Configure Redis persistence and memory capacity for the deployment.
- Queue data is stored in Redis and is not encrypted by BullMQ. Do not put credentials, source files, prompts, or model output in job payloads.

Sources: [BullMQ changelog](https://docs.bullmq.io/changelog), [retrying failed jobs](https://docs.bullmq.io/guide/retrying-failing-jobs), [stalled jobs](https://docs.bullmq.io/guide/jobs/stalled), [graceful shutdown](https://docs.bullmq.io/guide/workers/graceful-shutdown), [production guidance](https://docs.bullmq.io/guide/going-to-production).

## Running and scaling

Run the API and worker as separate processes:

```bash
cd backend
npm run start:dev
npm run start:worker:dev
```

Production scripts are `npm run start:prod` and `npm run start:worker:prod`; `npm run start:worker` is the Nest CLI worker entry. `RUN_WORKER_IN_API=true` starts a worker in the API process for local development only. Set it to false in deployments that run a separate worker. `WORKER_CONCURRENCY` controls per-process concurrency (1–10); add worker processes to scale independently. All instances must use the same `TASK_QUEUE_PREFIX` and Redis database.

The queue uses task UUIDs as job ids, making repeated enqueue attempts idempotent. Retryable Gmail network/5xx/rate-limit and AI unavailable/rate-limit/timeout failures retry with exponential delay. GitHub 401, unavailable repositories, missing AI configuration, AI usage limits and invalid AI output are permanent. Task rows record status, progress, attempt number and a fixed error code. A worker-start sweep fails `RUNNING` rows whose corresponding queue job no longer exists, so orphaned rows do not remain active indefinitely.

Gmail sync: the `gmail-sync` BullMQ queue runs the `GmailProcessor` worker, which reads messages via the read-only Gmail API, classifies career-related emails using AI, and stores validated metadata in PostgreSQL. The worker respects per-connection Redis locks during processing. AI errors use `AI_NOT_CONFIGURED`, `AI_LIMIT_REACHED`, `AI_UNAVAILABLE` or `AI_INVALID_RESPONSE`; Gmail and Google token endpoint failures use `GMAIL_ACCESS_DENIED` or `UPSTREAM_UNAVAILABLE`. AI failures do not retry the whole BullMQ task. Gmail transient failures can retry. Partial AI results are retained and failed Gmail ids remain eligible for a later sync. The latest run's content-free `{ added, failed, skipped }` counts are stored in `email_sync_states` and returned by Gmail status.

Deferred: a recurring scheduler for tasks stranded by Redis loss after worker startup, operator retry/cancel APIs, queue dashboards, distributed rate limiting and workload-specific queues beyond repository analysis. The readiness endpoint deliberately remains a database/Redis infrastructure check and does not depend on this queue.
