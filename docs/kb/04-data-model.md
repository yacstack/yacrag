---
title: Data model
summary: The two databases of an instance (RAG database on Postgres, app database on Postgres or MySQL), their tables, how migrations run, the pg-boss schema and the S3 key layout.
tags: [yacrag, data-model, database, migrations, storage]
language: en
---

# Data model

An instance keeps its data in three places: the RAG database, the app database and an S3 bucket or prefix. Each belongs to exactly one tenant (decision F); there is no tenant ID in any table.

|               | RAG database                                                                                                     | App database                                                                                                                                                                              | S3                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Technology    | Postgres 18 with pgvector 0.8.7 and pg_textsearch 1.6.1, always (D1)                                             | Postgres 18 or MySQL ≥ 9 (D3); MariaDB is not supported                                                                                                                                   | any S3-compatible store                                                 |
| Configured by | `RAG_DATABASE_URL`                                                                                               | `APP_DATABASE_URL`                                                                                                                                                                        | `S3_*`                                                                  |
| Code          | [packages/db-rag](../../packages/db-rag/src)                                                                     | [packages/db-app](../../packages/db-app/src)                                                                                                                                              | [packages/core/src/storage.ts](../../packages/core/src/storage.ts)      |
| Holds         | Documents, chunks, embeddings, tags, sync state and runs, processing log, push status, MCP tasks, pg-boss queues | Users, workspaces, group mappings, memberships, connectors and encrypted secrets, service and personal keys, wiki structure and versions, chats, drafts, preferences, settings, audit log | Wiki page originals and files, drafts, pushed files, sync agent uploads |

The rule for where data goes (ARCHITECTURE.md, "Datenhaltung"): if search or a job needs it in the same transaction, it belongs in Postgres.

```mermaid
flowchart LR
  subgraph APP[App database: Postgres or MySQL]
    workspaces --- memberships
    workspaces --- group_mappings
    connectors
    wiki_spaces --- wiki_pages --- wiki_page_versions
    workspaces --- knowledge_bases
    chats --- chat_messages
    drafts --- draft_versions
  end
  subgraph RAG[RAG database: Postgres]
    documents --- chunks
    documents --- document_tags
    sync_state
    sync_runs
    processing_log
    push_items
    mcp_tasks
    boss[("pg-boss schema")]
  end
  subgraph S3[S3 under S3_PREFIX]
    wiki["wiki/…"]
    drafts3["drafts/…"]
    api["api/…"]
    agent["agent/…"]
  end
  connectors -. "id = documents.connector_id" .-> documents
  workspaces -. "copied into workspace_ids" .-> chunks
  wiki_page_versions -. s3_key .-> wiki
  draft_versions -. s3_key .-> drafts3
  push_items -. "workspace_id + external_id" .-> api
```

Dotted lines are references by ID only. There are no foreign keys, joins or transactions across the two databases.

## Rules that shape the model

From the design document:

- **No joins and no transaction across both databases.** Search reads the caller's allowed workspaces from the app database and passes them as a parameter into the RAG query.
- **Sync state and documents live together in Postgres.** Cursor, documents and chunks are written in one transaction, so an interrupted run resumes cleanly.
- **Clean-up through jobs.** When a workspace or connector is deleted in the app database, a pg-boss `cleanup` job removes the matching RAG rows and S3 objects. The job is idempotent and retried until it succeeds.
- **One repository code, two dialects.** Repositories in `db-app` write portable SQL; migrations exist per dialect.
- **The dialect choice is final.** There is no tool to move an app database from one dialect to the other.
- **RAG and jobs never go into the app database.** Chunks, embeddings, sync state, pg-boss and MCP tasks are Postgres only.

## RAG database

Connection: [client.ts](../../packages/db-rag/src/client.ts). The schema comes from `?schema=<name>` or `?options=-c search_path=<name>` in `RAG_DATABASE_URL`; default `public`. Every pool connection sets `search_path=<schema>,public`, because the extensions `vector` and `pg_textsearch` are installed in `public`. Schema names must match `^[a-z_][a-z0-9_]*$`.

Tables from [migrations.ts](../../packages/db-rag/src/migrations.ts):

| Table            | Key columns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Purpose                                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kb_migrations`  | `id`, `applied_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Applied RAG migrations                                                                                                                                                                                    |
| `rag_meta`       | `key`, `value`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Instance facts; today `embedding_dims`                                                                                                                                                                    |
| `documents`      | `id` (uuid), `parent_id`, `connector_id`, `external_id` (unique with `connector_id`), `source` (jsonb), `source_type`, `path`, `title`, `summary`, `language`, `mime_type`, `filetype`, `author` (jsonb), `version`, `ts`, `valid_until`, `refs` (jsonb), `keywords` (text[]), `metatags` (jsonb), `workspace_ids` (uuid[]), `document_type`, `status`, `content_hash`, `chunking` (jsonb), `manual` (jsonb), `processing_status`, `processing_message`, `extractor`, `embedding_model`, `chunk_count` | One row per source document with its standard attributes. `parent_id` links a child (for example an image sidecar) to its document, with cascading delete.                                                |
| `chunks`         | `id`, `document_id`, `ord`, `content`, `context`, `position` (jsonb), `language`, `ts_config`, copies of `workspace_ids`, `connector_id`, `source_type`, `path`, `filetype`, `document_type`, `status`, `ts`, `tags` (text[]), `embedding` (`halfvec(n)`), `embedding_model`                                                                                                                                                                                                                           | Searchable pieces of a document with the position for citations                                                                                                                                           |
| `document_tags`  | `document_id`, `concept`, `origin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Keywords per document (`concept` holds the keyword) and where they came from: `source`, `auto` (AI), `manual`                                                                                             |
| `sync_state`     | `connector_id` (PK), `cursor`, `status`, `started_at`, `finished_at`, `added`, `updated`, `deleted`, `failed`, `skipped_runs`, `message`, `checked`, `expected`, `push`                                                                                                                                                                                                                                                                                                                                | Current state of each connector's sync, including live progress. `push` (JSON): Graph subscriptions of a SharePoint source with push (`id`, `resource`, `clientState`, `expiresAt`), `checkedAt`, `error` |
| `sync_runs`      | `id`, `connector_id`, `started_at`, `finished_at`, `status`, counters, `message`                                                                                                                                                                                                                                                                                                                                                                                                                       | History of sync runs for the dashboard                                                                                                                                                                    |
| `processing_log` | `id`, `at`, `connector_id`, `external_id`, `document_id`, `level`, `message`                                                                                                                                                                                                                                                                                                                                                                                                                           | Per-document processing messages (FR-ING-06)                                                                                                                                                              |
| `push_items`     | `workspace_id` + `external_id` (PK), `status`, `content_hash`, `job_id`, `document_id`, `message`, `target` (`dokumente`, `medien`, `wiki`, `api` for items from before targets), `ref` (wiki page ID), `updated_at`                                                                                                                                                                                                                                                                                   | Status of documents sent through the push API (`pending`, `indexed`, `skipped`, `blocked`, `failed`)                                                                                                      |
| `mcp_tasks`      | `id`, `owner`, `kind`, `status`, `status_message`, `input`, `result`, `error`, `cancel_requested`, `job_id`, `ttl_ms`, timestamps                                                                                                                                                                                                                                                                                                                                                                      | Long-running MCP tasks, bound to their owner (FR-MCP-08/09)                                                                                                                                               |

Important details:

- **Filter fields are copied onto `chunks`** (`workspace_ids`, `source_type`, `filetype`, `document_type`, `status`, `language`, `ts`, `tags`), so the workspace filter runs in the same query before ranking (FR-SEA-04, FR-ATT-08).
- **`workspace_ids` is a copy** of the mapping source → workspace from the app database. When the mapping changes, a `cleanup` job of kind `connector-workspaces` updates documents and chunks ([documents.ts](../../packages/db-rag/src/documents.ts) `setWorkspaces`). Removing a workspace deletes documents left without any workspace.
- **Manual attributes survive re-import.** Fields changed by hand are kept in `documents.manual`; `upsert()` prefers them over new values from the source (FR-ATT-03).
- **Embeddings are `halfvec`** with the dimension from `EMBEDDING_DIMENSIONS`. The migration stores the dimension in `rag_meta`; a later start with another value fails. A model change means re-embedding.
- **Indexes:** GIN on `workspace_ids` and `tags`, HNSW on `embedding` (`halfvec_cosine_ops`), and one partial BM25 index per text search configuration: `chunks_bm25_<config>` on `content` with `WHERE ts_config = '<config>'`. The configurations come from `ALL_TS_CONFIGS` in [packages/shared/src/languages.ts](../../packages/shared/src/languages.ts); languages without a configuration use `simple`.
- **Sync lock:** one run per connector through `pg_try_advisory_lock(hashtext('kb_sync_<connectorId>'))` on a dedicated connection ([state.ts](../../packages/db-rag/src/state.ts)). Callers get an opaque `SyncLock` handle with `release()`, no database connection. Runs left as `running` by a stopped worker are marked `error` at the next start.
- **Retriever:** [retriever.ts](../../packages/db-rag/src/retriever.ts) builds one vector list and one BM25 list per configuration in use, fuses them with Reciprocal Rank Fusion (k = 60) in TypeScript ([fusion.ts](../../packages/db-rag/src/fusion.ts)), and keeps the top 2 of each list. It sets `hnsw.iterative_scan = relaxed_order` so filtered queries find enough rows. See [Search](07-search.md).

Note: ARCHITECTURE.md lists separate tables `document_references` and `document_metatags`. In the code, references and original metadata are the jsonb columns `documents.refs` and `documents.metatags`. ARCHITECTURE.md also does not list `rag_meta`, `kb_migrations`, `sync_runs` and `push_items`.

### pg-boss schema

pg-boss stores its queues in the RAG database, in the schema `<schema>_boss`, where `<schema>` is the tenant schema from `RAG_DATABASE_URL` ([jobs.ts](../../packages/db-rag/src/jobs.ts)). pg-boss creates this schema itself. Tenants sharing a Postgres server therefore stay apart.

Queues: `sync-tick`, `sync`, `ingest`, `group-sync`, `cleanup`, `retention`, `task`, plus `dead-letter` (kept 30 days). See [Worker and jobs](14-worker-and-jobs.md).

Note: ARCHITECTURE.md names the schema `pgboss`; the code uses `<schema>_boss`.

## App database

Connection: [sql.ts](../../packages/db-app/src/sql.ts). The scheme of `APP_DATABASE_URL` picks the dialect:

- `postgres://` or `postgresql://`: `pg` pool with `search_path=<schema>` from `?schema=` (default `public`).
- `mysql://`: `mysql2` pool, time zone UTC. Optional `?ssl=require`, `?ssl=skip-verify`, `?allowPublicKeyRetrieval=true`.

The adapter hides the dialect differences: repositories write `?` placeholders (converted to `$1, $2 …` for Postgres), `upsertSql()` produces `ON CONFLICT … DO UPDATE` or `… AS new ON DUPLICATE KEY UPDATE`, `bool()` reads MySQL `0/1`, `json()` tolerates JSON as text. Column types are mapped per dialect in [migrations.ts](../../packages/db-app/src/migrations.ts):

| Logical type | Postgres      | MySQL                   |
| ------------ | ------------- | ----------------------- |
| id           | `varchar(36)` | `varchar(36)`           |
| json         | `jsonb`       | `json`                  |
| timestamp    | `timestamptz` | `datetime(3)`           |
| boolean      | `boolean`     | `tinyint(1)`            |
| serial       | `bigserial`   | `bigint AUTO_INCREMENT` |
| long text    | `text`        | `mediumtext`            |

MySQL tables use InnoDB with `utf8mb4` and `utf8mb4_0900_ai_ci`.

Tables:

| Table                | Key columns                                                                                                                                                                                                                                                                                                                                         | Purpose                                                                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kb_app_migrations`  | `id`, `step`, `applied_at`                                                                                                                                                                                                                                                                                                                          | Applied app migrations, per statement                                                                                                              |
| `users`              | `id` (stable ID from `oid`/`sub`, `account:<id>` for local accounts, or `local:admin`), `name`, `email`, `method`, `created_at`, `last_login_at`, `disabled`                                                                                                                                                                                        | People who logged in                                                                                                                               |
| `workspaces`         | `id`, `name`, `description`, `instructions`, `created_at`                                                                                                                                                                                                                                                                                           | Team areas, the unit of access. `instructions` are added to the chat system prompt.                                                                |
| `group_mappings`     | `id`, `idp_group`, `workspace_id`, `workspace_role`, `tenant_role`                                                                                                                                                                                                                                                                                  | IdP group → workspace role (`member`, `admin`) or tenant role (`tenant_admin`, `workspace_creator`)                                                |
| `user_groups`        | `user_id`, `idp_group`, `synced_at`                                                                                                                                                                                                                                                                                                                 | IdP groups of a user from login or group sync                                                                                                      |
| `memberships`        | `user_id`, `workspace_id`, `role`, `synced_at`                                                                                                                                                                                                                                                                                                      | Result of the mapping; read on every request                                                                                                       |
| `user_tenant_roles`  | `user_id`, `role`                                                                                                                                                                                                                                                                                                                                   | Tenant roles of a user                                                                                                                             |
| `connectors`         | `id` (up to 64 chars), `name`, `type`, `config`, `secrets_enc`, `workspace_ids`, `schedule_minutes`, `chunking`, `chunking_rules`, `paused`, `color`, `keep_copy`, `webhook_hash`, `created_at`                                                                                                                                                     | Sources. Secrets are AES-256-GCM encrypted with `SECRETS_KEY`. `webhook_hash` is the SHA-256 of the source's webhook token (null = no webhook).    |
| `service_keys`       | `id`, `name`, `prefix`, `hash` (SHA-256, unique), `workspace_ids`, `all_workspaces`, `scopes`, `expires_at`, `created_by`, `last_used_at`, `revoked_at`                                                                                                                                                                                             | Service keys `kb_sk_…`; only the hash is stored                                                                                                    |
| `personal_keys`      | `id`, `user_id`, `name`, `prefix`, `hash`, `expires_at`, `last_used_at`, `revoked_at`                                                                                                                                                                                                                                                               | Personal MCP keys `kb_pk_…`                                                                                                                        |
| `email_grants`       | `id`, `email`, `workspace_id` + `workspace_role` or `tenant_role`, `source` (`invite`, `config`), `invited_by`, `created_at`, `account` (`local`, `idp`: kind of account the invitation is for)                                                                                                                                                     | Invitations and instance roles by e-mail, applied at login and group sync next to the group mappings                                               |
| `auth_users`         | `id`, `name`, `email` (unique), `email_verified`, `image`, timestamps                                                                                                                                                                                                                                                                               | Local accounts; `users.id` is `account:<id>`                                                                                                       |
| `auth_accounts`      | `id`, `user_id`, `account_id`, `provider_id`, `password` (scrypt hash), unused token columns, timestamps                                                                                                                                                                                                                                            | Password of a local account                                                                                                                        |
| `auth_sessions`      | `id`, `user_id`, `token` (unique), `expires_at`, `ip_address`, `user_agent`, timestamps                                                                                                                                                                                                                                                             | Sessions of local accounts; the session cookie names the row                                                                                       |
| `auth_verifications` | `id`, `identifier` (hash of the token), `value`, `expires_at`, timestamps                                                                                                                                                                                                                                                                           | Open links for invitations and new passwords                                                                                                       |
| `knowledge_bases`    | `id`, `workspace_id`, `name`, `source_ids` (JSON, connector IDs without the built-in wiki), `wiki_space_ids` (JSON), `folders` (JSON `[{sourceId, path}]`, folders of sources with their subtree), `color`, `analytics`, `title` (shown top left while active), `accent_light`, `accent_dark` (primary colour per theme while active), `created_at` | Knowledge bases: named parts of a workspace, used by the chat chips and `filters.kbIds`; deleted with the workspace                                |
| `wiki_spaces`        | `id`, `workspace_id`, `name`, `slug` (unique per workspace)                                                                                                                                                                                                                                                                                         | Wiki spaces                                                                                                                                        |
| `wiki_folders`       | `space_id` + `path`                                                                                                                                                                                                                                                                                                                                 | Folders that exist on their own, so a folder can be empty                                                                                          |
| `wiki_pages`         | `id`, `space_id`, `path` (unique per space), `title`, `version`, `etag`, `updated_at`, `updated_by`, `deleted_at`                                                                                                                                                                                                                                   | Current state of each page; `etag` backs `If-Match`                                                                                                |
| `wiki_page_versions` | `page_id` + `version`, `path`, `title`, `s3_key`, `author`, `created_at`, `deleted`                                                                                                                                                                                                                                                                 | Every saved version; the text is in S3                                                                                                             |
| `wiki_links`         | `from_page_id` + `target`, `to_page_id`                                                                                                                                                                                                                                                                                                             | `[[Wikilinks]]` and backlinks                                                                                                                      |
| `chats`              | `id`, `user_id`, `title`, `pinned`, `workspace_id`, timestamps                                                                                                                                                                                                                                                                                      | Chats; `workspace_id` null means all workspaces                                                                                                    |
| `chat_messages`      | `id`, `chat_id`, `role`, `content`, `citations`, `created_at`, `rating`, `feedback_comment`, `rated_at`, `analytics`, `kb_ids`, `category`                                                                                                                                                                                                          | Messages with cited sources; answers with rating, analytics flag, chosen knowledge bases and analytics category                                    |
| `drafts`             | `id`, `user_id`, `chat_id`, `title`, `version`, `wiki_page_id`, `adopted_version`, `workspace_id`, `updated_at`, `expires_at`                                                                                                                                                                                                                       | AI drafts; kept 30 days after the last change (`DRAFT_DAYS`)                                                                                       |
| `draft_versions`     | `draft_id` + `version`, `s3_key`, `created_at`                                                                                                                                                                                                                                                                                                      | Draft versions; the text is in S3                                                                                                                  |
| `preferences`        | `user_id`, `data`                                                                                                                                                                                                                                                                                                                                   | User preferences, for example `uiLanguage`                                                                                                         |
| `settings`           | `name`, `value`                                                                                                                                                                                                                                                                                                                                     | Instance settings; key `instance` holds document types, chunking, metatag blocklist, chat retention; key `mcpSkills` the tenant skills (FR-MCP-07) |
| `audit_log`          | `id`, `at`, `actor`, `actor_type`, `action`, `target`, `details`                                                                                                                                                                                                                                                                                    | Every write action                                                                                                                                 |
| `auth_handoff`       | `id`, `data`, `expires_at`                                                                                                                                                                                                                                                                                                                          | Short-lived handoff between OIDC callback and session start, so both may hit different API instances                                               |

Access goes only through the repositories bundled by `createAppDb()` in [index.ts](../../packages/db-app/src/index.ts): `users`, `workspaces`, `mappings`, `memberships`, `connectors`, `keys`, `personalKeys`, `wiki`, `chats`, `drafts`, `preferences`, `settings`, `audit`, `handoff`, `concepts`, `localAccounts`.

The tables `auth_*` belong to better-auth ([local.ts](../../packages/auth/src/local.ts) maps its names to them). [local.test.ts](../../packages/auth/test/local.test.ts) compares them with what the installed version expects, so an update that needs another column fails the test, not the sign-in.

Note: ARCHITECTURE.md lists sessions and skills as app data. Only local accounts have a sessions table (`auth_sessions`). For everyone else the session is a signed cookie, and only `auth_handoff` touches the database during login. There is no skills table either: the MCP skills are files in code ([apps/mcp/src/skills.ts](../../apps/mcp/src/skills.ts)).

## Migrations

Both databases migrate when the API starts ([apps/api/src/main.ts](../../apps/api/src/main.ts) → `createRuntime(config, { migrate: true })` in [runtime.ts](../../packages/services/src/runtime.ts)):

1. RAG migrations (`migrateRag`).
2. App migrations (`app.migrate()`).
3. First-start seed (`seedDefaults`, see [Configuration](03-configuration.md#first-start-default-workspace)).

The worker and the MCP server never migrate. In Docker Compose they wait until the API is healthy; the worker also retries its start up to 30 times. `pnpm db:migrate` runs steps 1 and 2 alone ([apps/api/src/migrate.ts](../../apps/api/src/migrate.ts)).

|             | RAG                                                                                     | App                                                                                                                         |
| ----------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| List        | `RAG_MIGRATIONS` in [db-rag/src/migrations.ts](../../packages/db-rag/src/migrations.ts) | `APP_MIGRATIONS` in [db-app/src/migrations.ts](../../packages/db-app/src/migrations.ts)                                     |
| Form        | One SQL string per migration; `{{dims}}` filled from `EMBEDDING_DIMENSIONS`             | A list of statements per migration, generated per dialect                                                                   |
| Bookkeeping | `kb_migrations` (id)                                                                    | `kb_app_migrations` (id and number of statements done)                                                                      |
| Lock        | `pg_advisory_lock(hashtext('kb_migrate_rag_<schema>'))`                                 | Postgres: `pg_advisory_xact_lock`; MySQL: `GET_LOCK('kb_migrate_app', 60)`                                                  |
| Transaction | Each migration in its own transaction                                                   | MySQL DDL is not transactional, so each statement is recorded as it succeeds and a failed run resumes at the next statement |
| Before      | Creates the schema and the extensions `vector` and `pg_textsearch` in `public`          | Postgres: creates the schema                                                                                                |

Current migrations:

| Database | ID                            | Change                                                                                                                                  |
| -------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| RAG      | `0001_base`                   | All RAG tables and indexes                                                                                                              |
| RAG      | `0002_sync_progress`          | `sync_state.checked`, `sync_state.expected`                                                                                             |
| RAG      | `0003_sync_push`              | `sync_state.push`                                                                                                                       |
| RAG      | `0005_push_target`            | `push_items.target`, `push_items.ref`                                                                                                   |
| App      | `0001_base`                   | All base tables                                                                                                                         |
| App      | `0002_connector_ids`          | `connectors.id` to `varchar(64)` for `wiki-<uuid>` and `api-<uuid>`                                                                     |
| App      | `0003_connector_color`        | `connectors.color`                                                                                                                      |
| App      | `0004_wiki_folders`           | `wiki_folders`                                                                                                                          |
| App      | `0005_chat_workspace`         | `chats.workspace_id`, `drafts.workspace_id`                                                                                             |
| App      | `0006_workspace_instructions` | `workspaces.instructions`                                                                                                               |
| App      | `0007_personal_keys`          | `personal_keys`                                                                                                                         |
| App      | `0008_email_grants`           | `email_grants`, `users.email_verified`                                                                                                  |
| App      | `0009_knowledge_bases`        | `knowledge_bases`                                                                                                                       |
| App      | `0010_kb_folders_webhooks`    | `knowledge_bases.folders`, `connectors.webhook_hash`                                                                                    |
| App      | `0015_drop_taxonomy`          | Removes the tenant role `taxonomist` from `user_tenant_roles`, `group_mappings`, `email_grants`; `concepts` stays until a later release |
| App      | `0016_kb_branding`            | `knowledge_bases.title`, `accent_light`, `accent_dark`                                                                                  |
| App      | `0020_local_accounts`         | `auth_users`, `auth_sessions`, `auth_accounts`, `auth_verifications`, `email_grants.account`                                            |

Rules:

- **Backwards compatible.** The old container keeps running while the new one migrates. Add columns as nullable; never rename or drop in the same step that ships code depending on it.
- **Both dialects.** Every app migration exists for Postgres and MySQL. The test "both dialects have the same schema" in [packages/db-app/test/app.test.ts](../../packages/db-app/test/app.test.ts) compares tables and columns of both.
- **Own schema only.** Each instance migrates only its own schema or database (NFR-12).

Note: the comment in `db-app/src/migrations.ts` names `test/schema.test.ts` for the dialect comparison; the test is in `test/app.test.ts`.

## Schema per tenant

Tenants can share a database server but never a schema:

- Postgres: one schema per tenant, selected with `?schema=` in each URL. The extensions are installed once per database ([docker/postgres/init.sql](../../docker/postgres/init.sql)) and found through `public` on the search path. The pg-boss schema is `<schema>_boss`.
- MySQL: one database per tenant (the database name in the URL).
- With Postgres as app database, the RAG and app URLs may name the same schema or different ones; `.env.example` uses `tenant_dev` and `tenant_dev_app`.

## S3 layout

[Storage](../../packages/core/src/storage.ts) prefixes every key with `S3_PREFIX` (if set). Keys below are relative to that prefix. In `dev` and `test` the bucket is created at start if it does not exist.

| Key                                                                  | Written by                                                             | Content                                                                                                                                                               |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wiki/<spaceId>/<pageId>/v<version>.md`                              | [services/src/wiki.ts](../../packages/services/src/wiki.ts)            | One Markdown file with frontmatter per page version; `wiki_page_versions.s3_key` points at it                                                                         |
| `wiki/<spaceId>/files/<name>`                                        | wiki.ts                                                                | Files uploaded into a wiki space                                                                                                                                      |
| `drafts/<userId>/<draftId>/v<version>.md`                            | [services/src/chat.ts](../../packages/services/src/chat.ts)            | Draft versions; characters outside `A-Za-z0-9_.-` in the user ID become `_`                                                                                           |
| `api/<workspaceId>/<base64url(externalId)>/file` and `…/meta.json`   | [services/src/push.ts](../../packages/services/src/push.ts)            | Files pushed before the push API got targets (read and deleted only)                                                                                                  |
| `uploads/<workspaceId>/<base64url(name)>/file` and `…/meta.json`     | [services/src/push.ts](../../packages/services/src/push.ts)            | Files uploaded in the web app and files from the push API (`target` `dokumente`/`medien`); `meta.json` holds `uploadedBy`, who may replace or delete it               |
| `agent/<connectorId>/<base64url(externalId)>/file` and `…/meta.json` | [apps/api/src/routes-content.ts](../../apps/api/src/routes-content.ts) | Uploads from the sync agent                                                                                                                                           |
| `copies/<connectorId>/<segment>/file` and `…/meta.json`              | [apps/worker/src/indexer.ts](../../apps/worker/src/indexer.ts)         | Copies of a source's originals when `keepCopy` is on. The segment is the base64url external ID, or `=` plus its SHA-256 when that would be longer than 600 characters |

The key helpers are in [packages/connectors/src/storage-prefix.ts](../../packages/connectors/src/storage-prefix.ts) (`pushKeys`, `encodeId`) and [packages/connectors/src/index.ts](../../packages/connectors/src/index.ts) (`pushPrefix`, `agentPrefix`). The external ID is base64url-encoded so it fits in one key segment, even with `/`.

The platform reads these prefixes back through connectors, like any other source:

- `StoragePrefixConnector` lists `<prefix>/*/file` for the sources `api-<workspaceId>` and agent sources.
- `WikiConnector` reads the current version of each page for the source `wiki-<workspaceId>`.

Clean-up: deleting a workspace removes `wiki/<spaceId>/` for its spaces; the `cleanup` job deletes `api/<workspaceId>/` or `agent/<connectorId>/` when the connector is removed; the `retention` job deletes expired drafts and their S3 keys.

Image sidecars of the S3 source are written into the source bucket next to the image as `<key>.md` ([packages/connectors/src/s3.ts](../../packages/connectors/src/s3.ts)), not into the platform prefix.

Note: the comment in `storage.ts` also lists uploads and skills as S3 content. The code has no key layout for either.
