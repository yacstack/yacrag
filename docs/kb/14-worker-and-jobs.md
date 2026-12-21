---
title: Worker and background jobs
summary: What the worker app starts, every pg-boss queue with its trigger, handler, retries and dead letter, the cron schedules, and how sync, ingest, group sync, cleanup, retention, re-tagging and research tasks run.
tags: [yacrag, worker, jobs, pg-boss]
language: en
---

# Worker and background jobs

`apps/worker` is the background process of a tenant stack. It has no HTTP port. It consumes every pg-boss queue and owns the cron schedules. All jobs live in Postgres (the RAG database), independent of the app database dialect (decision D1/D3).

| Part                                           | File                                                 |
| ---------------------------------------------- | ---------------------------------------------------- |
| Entry, extraction thread switch                | [main.ts](../../apps/worker/src/main.ts)             |
| Start-up, queue consumers, shutdown            | [app.ts](../../apps/worker/src/app.ts)               |
| Job handlers                                   | [jobs.ts](../../apps/worker/src/jobs.ts)             |
| Connector building, single-document indexing   | [indexer.ts](../../apps/worker/src/indexer.ts)       |
| Queue names, job types, retry rules, schedules | [jobs.ts](../../packages/db-rag/src/jobs.ts)         |
| Lock, sync state, tasks                        | [state.ts](../../packages/db-rag/src/state.ts)       |
| Runtime (DBs, storage, models, job queue)      | [runtime.ts](../../packages/services/src/runtime.ts) |

## What the worker starts

1. **Entry** ([main.ts](../../apps/worker/src/main.ts)). esbuild bundles the app into one file, `dist/main.js`. When that file runs as a worker thread with `{ kbExtractThread: true }` in `workerData`, it serves text extraction (`serveExtractWorker`). Otherwise it starts the worker app. The image needs no second entry file.
2. **Runtime** ([app.ts](../../apps/worker/src/app.ts)). `createRuntime(config, { supervise: true, schedule: true, poolSize: 10 })` opens the RAG backend and app database (RAG pool size 10), the storage, embedder, LLM, OCR engine and the job queue (`rt.jobs`). The worker does not migrate; the API does that at start. If the runtime fails (schema not there yet), the worker retries every 2 seconds, up to 30 times, then exits.
3. **Job queue**. Services and apps only see the `JobQueue` interface ([jobs.ts](../../packages/db-rag/src/jobs.ts): `send`, `work`, `findJob`, `schedule`, `stop`); the queue rules are data in `QUEUE_RULES`. On Postgres it runs on pg-boss (`PgBossJobQueue`, created by `rag.createJobQueue`), in the schema `<rag schema>_boss`, so tenants that share a Postgres server stay apart. With `supervise` and `schedule` on, this process does pg-boss maintenance and cron. `ensureQueues` creates the queues from `QUEUE_RULES`; `ensureSchedules` registers the cron schedules from `scheduleRules()`. API and MCP also create a job queue, but only to send jobs (no supervision, no schedules).
4. **Extraction pool**. With `EXTRACT_WORKERS > 0` (default 2) an `ExtractPool` runs text extraction in worker threads with `EXTRACT_TIMEOUT_SECONDS` (120) and `EXTRACT_MEMORY_MB` (1024) per document. With `0`, extraction runs in-process. See [05-ingest-pipeline.md](05-ingest-pipeline.md#extraction-threads).
5. **Consumers**. `startWorker(rt)` registers one `rt.jobs.work` per queue (table below); each handler gets one job. `startWorker` returns `stop()`, so one process can also host API, worker and MCP on one runtime.
6. **Shutdown**. On `SIGTERM` or `SIGINT` the worker stops the job queue gracefully (10-second timeout), closes both databases and terminates the extraction threads.

The log line `worker.started` lists the queues and the number of extraction threads.

## Queues

Queue names come from `QUEUES` in [jobs.ts](../../packages/db-rag/src/jobs.ts).

| Queue         | Trigger                                                                                                                                 | What it does                                                                                                                                                                   | Local concurrency | Expiry | Retries                 | Dead letter |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- | ------ | ----------------------- | ----------- |
| `sync-tick`   | Cron `* * * * *` (every minute)                                                                                                         | Recovers stale runs; queues `sync` jobs for due sources                                                                                                                        | default           | 60 s   | 0 (policy `singleton`)  | no          |
| `sync`        | `sync-tick` (`trigger: schedule`); admin creates a source or starts a sync (`manual`); source webhook or Graph notification (`webhook`) | One sync run of one source; a `webhook` run that finds the source busy queues itself again 30 s later                                                                          | 3                 | 2 h    | 2, delay 60 s, backoff  | yes         |
| `ingest`      | Wiki page saved or deleted; push API `PUT`/`DELETE`; sync agent `PUT`/`DELETE`                                                          | Index or delete one document right away                                                                                                                                        | 4                 | 30 min | 5, delay 10 s, backoff  | yes         |
| `group-sync`  | Cron every `GROUP_SYNC_MINUTES` (default 15); `POST /api/admin/group-sync`                                                              | IdP groups → workspace memberships                                                                                                                                             | default           | 15 min | 1 (policy `singleton`)  | no          |
| `cleanup`     | Workspace deleted, source deleted, source workspaces changed                                                                            | Removes or relabels data in the RAG DB and S3                                                                                                                                  | default           | 60 min | 10, delay 30 s, backoff | yes         |
| `retention`   | Cron `17 3 * * *` (once a day, 03:17)                                                                                                   | Deletes old chats, expired drafts, and expired sessions and links of local accounts                                                                                            | default           | 30 min | 1 (policy `singleton`)  | no          |
| `task`        | MCP `research` / `start_research`, `reindex`, `retag`, `sync_source`; `POST /api/admin/retag`                                           | Long tasks: research, re-tag, re-index, bulk import (sync)                                                                                                                     | 2                 | 2 h    | 0                       | yes         |
| `push`        | Cron `41 */6 * * *`; a SharePoint source with push created or changed                                                                   | Creates, renews (under 3 days left) and removes Graph subscriptions of SharePoint sources; state in `sync_state.push` ([06-connectors.md](06-connectors.md#webhooks-and-push)) | default           | 15 min | 2, delay 60 s, backoff  | no          |
| `dead-letter` | Jobs of `sync`, `ingest`, `cleanup`, `task` after their last retry                                                                      | Not consumed; kept 30 days                                                                                                                                                     | -                 | -      | -                       | -           |

Failed jobs end in `dead-letter` after their retries (FR-ING-06). Per-document errors also go to `processing_log`, so they are visible in the admin source detail even when the job itself succeeds.

Every handler is idempotent, because pg-boss may deliver a job again after a crash.

## Schedules

`ensureSchedules(boss, GROUP_SYNC_MINUTES)` in [jobs.ts](../../packages/db-rag/src/jobs.ts):

| Schedule     | Cron                                                    | Source          |
| ------------ | ------------------------------------------------------- | --------------- |
| `sync-tick`  | `* * * * *`                                             | fixed           |
| `group-sync` | `*/N * * * *`, N = `GROUP_SYNC_MINUTES` clamped to 1-59 | env, default 15 |
| `retention`  | `17 3 * * *`                                            | fixed           |
| `push`       | `41 */6 * * *`                                          | fixed           |

pg-boss keeps one schedule per name, so restarting the worker does not add duplicates. Per-source sync intervals are not pg-boss schedules: `sync-tick` checks them every minute (see below).

## sync-tick and sync

**sync-tick** ([jobs.ts](../../apps/worker/src/jobs.ts), `syncTick`):

1. `recoverStale()`: every `sync_state` row still `running` whose advisory lock is free belongs to a dead or restarted worker. It is set to `error` with "Lauf abgebrochen (Worker beendet oder neu gestartet)", in `sync_state` and `sync_runs`.
2. For each source: skip it if `paused`, or if it is `wiki` or `api`. With `scheduleCron`, it is due when a fire time of the expression (time zone: setting `scheduleTimezone`) lies after the last start and is not in the future. Without, skip it if `scheduleMinutes <= 0`; it is due when the last run started at least `scheduleMinutes` ago. Never run = due. A due source gets a `sync` job with `singletonKey = connectorId`.

**sync** (`sync`), FR-CON-10 to FR-CON-15:

1. Load the source; if it is gone, end.
2. Take the advisory lock for the source. If busy: count a skipped run ("übersprungen, Lauf aktiv") and end.
3. Mark the run `running`, build the connector, read cursor and stored versions, run `listChanges`, index changed documents, delete what the source deleted (or, after a full listing, what it no longer lists), store the cursor, finish with counters.
4. The run is aborted after 2 hours minus one minute (`SYNC_TIMEOUT_SECONDS - 60`).

Error handling:

| Error                                                                                              | Status                                           | Retry                                                                               |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `SourceUnreachableError`                                                                           | `unreachable`, or `reauth_required`              | No retry; waits for the next schedule. Nothing is deleted (FR-CON-09)               |
| Cancelled by an admin („Abbrechen“, `sync_state.cancel_requested`, read with every progress write) | `cancelled`, message „Abgebrochen“               | No retry, no delete sweep, cursor unchanged; the next scheduled run starts normally |
| Any other error                                                                                    | `error`                                          | Rethrown: up to 2 retries with backoff, then dead letter                            |
| A single document fails                                                                            | Run stays `ok`, `failed` counter, processing log | -                                                                                   |

The whole run, step by step, is in [05-ingest-pipeline.md](05-ingest-pipeline.md).

## ingest

`ingest` indexes one document without waiting for a schedule (FR-WIK-06, FR-CON-16).

- The job carries `connectorId`, `externalId` and `op` (`upsert` or `delete`).
- If the source does not exist yet and its ID is `wiki-<ws>` or `api-<ws>`, the worker creates the built-in source (if the workspace exists).
- `delete`: deletes the document; for push items also the `push_items` row.
- `upsert`: builds the connector and runs `Indexer.indexOne` (fetch, pipeline, one transaction).
- Push items: the result is written to `push_items` as `indexed`, `skipped` or `failed`, which `GET /api/push/<ws>/status/<externalId>` returns. A failure is not retried.
- Wiki and agent items: a failure is rethrown, so pg-boss retries up to 5 times, then dead letter.

Wiki saves send the job with `singletonKey = <connectorId>:<pageId>`, so repeated saves of one page do not pile up.

Note: `ingest` jobs do not take the per-source advisory lock; only `sync` runs do.

## group-sync

FR-IAM-06, FR-IAM-08. `createGroupSource` picks the IdP:

| `AUTH_PROVIDER` | Needs                                                           | Reads                                          |
| --------------- | --------------------------------------------------------------- | ---------------------------------------------- |
| `keycloak`      | `AUTH_ISSUER`, `AUTH_SYNC_CLIENT_ID`, `AUTH_SYNC_CLIENT_SECRET` | Keycloak Admin REST API with a service account |
| `entra`         | `AUTH_TENANT_ID`; sync client, else the login client            | Microsoft Graph `transitiveMemberOf` per user  |

Without a group source the job ends with "no group source". Otherwise, for every user who logged in through OIDC, it reads the groups and applies the group mappings to `memberships`. A user the IdP no longer knows loses everything. For every user who lost all access, the job cancels their open MCP tasks ("Zugriff entzogen"). A failure for one user is counted and logged; the job goes on. See [10-auth-and-permissions.md](10-auth-and-permissions.md).

## cleanup

There are no joins or transactions across the two databases, so deletions in the app database are followed up by this job in the RAG database and S3. It is retried up to 10 times until it succeeds.

| Job kind               | Sent by                                                                                          | Does                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `connector-deleted`    | Source deleted; workspace deleted (for sources left without workspace, and its built-in sources) | Deletes all documents of the source (chunks and tags cascade) and its `sync_state`; deletes the S3 prefix `api/<ws>/` for push sources, else `agent/<connectorId>/`, and `copies/<connectorId>/` |
| `connector-copies`     | `keepCopy` switched off                                                                          | Deletes `copies/<connectorId>/`                                                                                                                                                                  |
| `workspace-deleted`    | Workspace deleted                                                                                | Removes the workspace from `workspace_ids` of all documents and chunks; deletes documents left without any workspace                                                                             |
| `connector-workspaces` | Workspaces of a source changed                                                                   | Sets `workspace_ids` on all documents and chunks of the source (FR-ADM-04)                                                                                                                       |

## retention

FR-CHT-10, FR-DOC-05.

- Deletes chats (and their messages) whose `updated_at` is older than the retention period. The period is `chatRetentionDays` from the instance settings (Administration → Settings, 1-3650 days, default 30).
- Deletes drafts whose expiry has passed, with their S3 files. A draft expires 30 days after its last change (`DRAFT_DAYS`).
- Deletes expired sessions and links of [local accounts](10-auth-and-permissions.md#local-accounts).

Note: The code reads `settings.chatRetentionDays ?? CHAT_RETENTION_DAYS`. The settings defaults (`SETTINGS_DEFAULTS` in [admin.ts](../../packages/services/src/admin.ts)) always contain 30, so the environment variable `CHAT_RETENTION_DAYS` has no effect. The design document lists it as the retention setting.

Note: The queue comment in [jobs.ts](../../packages/db-rag/src/jobs.ts) says "expired drafts and chat uploads"; the handler deletes old chats and expired drafts.

## task: research, re-tag and re-index

`task` jobs belong to rows in `mcp_tasks` (RAG DB). The row is created before the job is sent, so every API or MCP instance can answer `tasks/get` (FR-MCP-08/09). The handler only runs a task whose status is still `working`. A finished task (`completed`, `failed`, `cancelled`) is never changed again, so a cancel during the last step wins.

| Kind       | Started by                                                                                          | What the worker does                                                                                                                                                                       |
| ---------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `research` | MCP tool `research` (tasks extension) or `start_research` ([tasks.ts](../../apps/mcp/src/tasks.ts)) | Limits the stored workspace list to the owner's current access, runs `research()` from `packages/services`, stores the result. If the task was cancelled meanwhile, the result is dropped. |
| `retag`    | `POST /api/admin/retag` or MCP `retag` by a tenant admin (FR-TAX-05)                                | For every source (or the one in `input.connectorId`): checks for cancel, writes progress "i/n: name", runs a full sync with `trigger: 'task'`.                                             |
| `reindex`  | MCP `reindex` (one source: its admins; all sources: tenant admins)                                  | Same as `retag`                                                                                                                                                                            |
| `sync`     | MCP `sync_source` by an admin of the source (bulk import)                                           | Full sync of `input.connectorId` with `trigger: 'manual'`: not forced, unchanged versions are skipped.                                                                                     |

A forced run (`trigger: 'task'`) ignores the version check, so every document is fetched and processed again: extraction, chunking, embeddings and tags. That is how AI keywords, document types or changed chunking reach existing documents. Each source run takes the normal advisory lock; a source that is busy is skipped for that task.

The result of `reindex`, `retag` and `sync` is `{ sources, runs: [{ connectorId, name, added, updated, deleted, failed }] }` (or `skipped` for a busy source). A task that waits for its confirmation (`input_required`, MCP elicitation) has no job yet; its job is queued only when the client confirms ([12-mcp.md](12-mcp.md#admin-runs-as-tasks)).

Errors set the task to `failed` with the message; `task` jobs are not retried.

Note: Re-indexing a single source from the admin UI is a full sync (`?full=true`, trigger `manual`), which is not forced and skips unchanged versions, like the `sync` task; "Apply and reindex" after a chunking change forces it (`reindex: true`).

## Monitoring

- Administration → Sync and the source detail page read `sync_state` (status, live counters every 2 s, skipped runs), `sync_runs` (last 20) and `processing_log` (last 100).
- Structured JSON log lines from the worker include `worker.started`, `worker.waiting`, `sync.done`, `sync.failed`, `sync.stale_recovered`, `index.failed`, `ingest.no_connector`, `groups.synced`, `retention.done` and `boss.error`.
- The pg-boss tables in `<schema>_boss` hold jobs, schedules and the `dead-letter` queue. Operations details: [16-operations.md](16-operations.md).
