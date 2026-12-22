---
title: Configuration
summary: Every environment variable yacRag reads, with format, default, whether it is required, which app uses it, and the validation rules applied at start.
tags: [yacrag, configuration, environment, operations]
language: en
---

# Configuration

An instance is configured only through environment variables (NFR-09). One instance serves one tenant (decision F), so no variable names a tenant: the URLs point at the tenant's own database schema, bucket and identity provider.

The source of truth is the Zod schema `Env` in [packages/core/src/config.ts](../../packages/core/src/config.ts). `loadConfig()` reads it in the API, the worker and the MCP server. The web app, the sync agent, the test suites and the scripts read a few variables of their own with `process.env`; they are listed [further down](#variables-outside-loadconfig).

In development all apps load the root `.env` (`--env-file-if-exists=../../.env`). Copy [.env.example](../../.env.example) to `.env`; its values match `docker-compose.dev.yml`. In Docker Compose every app gets `.env` through `env_file`.

## How loading and validation work

`loadConfig()` first parses the environment with Zod, then runs cross-field checks. It collects every problem and throws one error that lists all of them (`Invalid configuration: - …`). The process does not start with an invalid configuration.

Value helpers used in the schema:

| Helper                  | Accepts                            | Result                                                       |
| ----------------------- | ---------------------------------- | ------------------------------------------------------------ |
| `opt` (optional string) | any string                         | an empty string counts as not set                            |
| `num(default)`          | a number as string                 | empty or missing gives the default; the value must be finite |
| `bool`                  | `true`, `false`, `1`, `0` or empty | `true` only for `true` or `1`; any other text is an error    |

Cross-field rules in `loadConfig()`:

1. `ADMIN_USER` and `ADMIN_PASSWORD` must be set together or not at all.
2. `ADMIN_PASSWORD` must have at least 16 characters and must not be a placeholder: `changeme`, `change-me`, `password`, `secret`, `admin`, `todo`, `xxx`, `<password>` (compared case-insensitively).
3. If `AUTH_PROVIDER` is not `none`: `AUTH_CLIENT_ID` and `AUTH_CLIENT_SECRET` are required.
4. `AUTH_PROVIDER=keycloak` requires `AUTH_ISSUER`.
5. `AUTH_PROVIDER=entra` requires `AUTH_TENANT_ID`, and it must name one tenant: `common`, `organizations` and `consumers` are refused.
6. `AUTH_PROVIDER=none` without a local admin is refused ("No login configured"). An instance always needs at least one way to log in.
7. `EMBEDDING_PROVIDER=hash` is refused when `APP_STAGE` is `staging` or `productive`. The hash embedder is for development only.
8. `TRANSCRIPTION_PROVIDER=openai-compatible` requires `TRANSCRIPTION_BASE_URL`.
9. `SMTP_HOST` requires `MAIL_FROM`, and `MAIL_FROM` must contain a valid address.
10. `SMTP_USER` and `SMTP_PASSWORD` must be set together or not at all. With a password, `SMTP_SECURITY=none` is refused when `APP_STAGE` is `staging` or `productive`.
11. `SIGNUP_EMAIL_DOMAINS` requires `LOCAL_ACCOUNTS=true` and `SMTP_HOST`, and every entry must be a domain.

[packages/core/src/config.ts](../../packages/core/src/config.ts) also exports `testConfig()`, a valid configuration for tests (Postgres on `127.0.0.1:5433`, `EMBEDDING_DIMENSIONS=64`, `APP_STAGE=test`).

## Variables read by loadConfig

Column "Used by" names the apps whose code reads the value. API, worker and MCP all run `loadConfig()`, so the required variables must be set for all three.

### Instance

| Variable        | Purpose                                                                                                                                                                                                                                                   | Format / values                        | Default  | Required | Used by       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------- | -------- | ------------- |
| `APP_STAGE`     | Stage of the instance. In `dev` and `test` the S3 bucket is created at start if missing. `staging` and `productive` refuse the hash embedder.                                                                                                             | `dev`, `test`, `staging`, `productive` | `dev`    | no       | all (runtime) |
| `EDITION`       | Edition of the instance; the web app reads it from `GET /api/auth/config`. `local` (yacRag Local: one person, SQLite) is planned.                                                                                                                         | `server`                               | `server` | no       | all (runtime) |
| `INSTANCE_NAME` | Display name of the instance: login page, sidebar, MCP server name, OpenAPI title (`/api/docs`), OIDC client. The super admin can override it under Settings → General → Instance (setting `instanceName`); OpenAPI title and OIDC client keep this value | text                                   | `Rag`    | no       | api, mcp      |
| `LOG_LEVEL`     | Lowest log level written                                                                                                                                                                                                                                  | `debug`, `info`, `warn`, `error`       | `info`   | no       | all           |

The instance name is set only in the environment (`.env`, or the environment variables in Coolify); the administration shows it read-only. After a change, restart `api`, and `mcp` for the MCP server name. The web app reads it from `GET /api/auth/config`. Browser tab titles do not use it: they always end in "yacrag" (`APP_NAME` in [page-title.ts](../../apps/web/src/lib/page-title.ts)).

### Databases

| Variable           | Purpose                                                                       | Format / values                                                                                                                                                                    | Default | Required | Used by          |
| ------------------ | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | -------- | ---------------- |
| `RAG_DATABASE_URL` | RAG database and pg-boss (always Postgres 18 with pgvector and pg_textsearch) | `postgres://user:pass@host:port/db?schema=<schema>`; alternatively `?options=-c search_path=<schema>`. Schema name must match `^[a-z_][a-z0-9_]*$`; without one, `public` is used. | none    | yes      | api, worker, mcp |
| `APP_DATABASE_URL` | App database (decision D3)                                                    | `postgres://…/db?schema=<schema>` or `mysql://…/<database>`. MySQL options: `?ssl=require` (verify CA), `?ssl=skip-verify`, `?allowPublicKeyRetrieval=true` (local dev only).      | none    | yes      | api, worker, mcp |

Example from `.env.example`:

```bash
RAG_DATABASE_URL=postgres://kb:kb@127.0.0.1:5433/kb?schema=tenant_dev
APP_DATABASE_URL=postgres://kb:kb@127.0.0.1:5433/kb?schema=tenant_dev_app
# APP_DATABASE_URL=mysql://kb:kb@127.0.0.1:3309/kb_app?allowPublicKeyRetrieval=true
```

With Postgres as app database both URLs may point at the same database, even the same schema; the code still opens two separate connections. The dialect is chosen once at installation and cannot be switched later. See [Data model](04-data-model.md).

### S3 storage

| Variable                                                                                                           | Purpose                                                                                                                                                                                                           | Format / values | Default                              | Required        | Used by          |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------ | --------------- | ---------------- |
| `STORAGE_DRIVER`                                                                                                   | Backend of the platform storage. A local folder for yacRag Local is planned.                                                                                                                                      | `s3`            | `s3`                                 | no              | all              |
| `S3_ENDPOINT`                                                                                                      | Endpoint of an S3-compatible store; empty means the AWS default                                                                                                                                                   | URL             | not set                              | no              | all              |
| `S3_REGION`                                                                                                        | Region for the S3 client                                                                                                                                                                                          | text            | `us-east-1`                          | no              | all              |
| `S3_BUCKET`                                                                                                        | Bucket of the tenant                                                                                                                                                                                              | text            | none                                 | yes             | all              |
| `S3_PREFIX`                                                                                                        | Key prefix inside the bucket; every key the platform writes is below it                                                                                                                                           | text            | empty                                | no              | all              |
| `S3_ACCESS_KEY`                                                                                                    | Access key                                                                                                                                                                                                        | text            | none                                 | yes             | all              |
| `S3_SECRET_KEY`                                                                                                    | Secret key                                                                                                                                                                                                        | text            | none                                 | yes             | all              |
| `S3_FORCE_PATH_STYLE`                                                                                              | Path-style URLs (needed for SeaweedFS, MinIO)                                                                                                                                                                     | `bool`          | `false`                              | no              | all              |
| `S3_CREATE_BUCKET`                                                                                                 | Create `S3_BUCKET` at start if missing (always on in `dev`/`test`); retried for about 30 s                                                                                                                        | `bool`          | `false`                              | no              | api, worker, mcp |
| `S3_MIGRATE_FROM_BUCKET`                                                                                           | Moving the platform storage: the API copies every object under the old prefix into the current storage before it serves; same relative keys, objects with the same size are skipped, the old storage is only read | text            | not set                              | no              | api              |
| `S3_MIGRATE_FROM_ENDPOINT`, `S3_MIGRATE_FROM_REGION`, `S3_MIGRATE_FROM_PREFIX`, `S3_MIGRATE_FROM_FORCE_PATH_STYLE` | Where the old storage is                                                                                                                                                                                          | as `S3_*`       | not set, `us-east-1`, empty, `false` | no              | api              |
| `S3_MIGRATE_FROM_ACCESS_KEY`, `S3_MIGRATE_FROM_SECRET_KEY`                                                         | Keys of the old storage; required when `S3_MIGRATE_FROM_BUCKET` is set                                                                                                                                            | text            | not set                              | with the bucket | api              |

### Login and identity provider

| Variable                  | Purpose                                                                                                                 | Format / values                                      | Default  | Required                       | Used by          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------- | ------------------------------ | ---------------- |
| `AUTH_PROVIDER`           | IdP type for OIDC login, bearer tokens and group sync; `entra` needs a build with [ee/](02-repository.md#the-ee-folder) | `keycloak`, `entra`, `none`                          | `none`   | no                             | api, worker, mcp |
| `AUTH_ISSUER`             | Keycloak realm URL, e.g. `http://localhost:8180/realms/kb`                                                              | URL                                                  | not set  | for `keycloak`                 | api, worker, mcp |
| `AUTH_CLIENT_ID`          | OIDC client of the web app; also an accepted token audience                                                             | text                                                 | not set  | if provider ≠ `none`           | api, worker, mcp |
| `AUTH_CLIENT_SECRET`      | Secret of that client                                                                                                   | text                                                 | not set  | if provider ≠ `none`           | api, worker      |
| `AUTH_TENANT_ID`          | Entra tenant GUID                                                                                                       | one tenant, not `common`/`organizations`/`consumers` | not set  | for `entra`                    | api, worker, mcp |
| `AUTH_SYNC_CLIENT_ID`     | Keycloak: service-account client for the Admin REST API (group sync). Entra: falls back to `AUTH_CLIENT_ID`.            | text                                                 | not set  | for Keycloak group sync        | worker, api      |
| `AUTH_SYNC_CLIENT_SECRET` | Secret of the sync client. Entra: falls back to `AUTH_CLIENT_SECRET`.                                                   | text                                                 | not set  | for Keycloak group sync        | worker, api      |
| `AUTH_GROUPS_CLAIM`       | Claim that carries the groups in ID and access tokens                                                                   | text                                                 | `groups` | no                             | api, mcp         |
| `ADMIN_USER`              | Local super admin (break-glass, FR-IAM-13)                                                                              | text                                                 | not set  | together with `ADMIN_PASSWORD` | api              |
| `ADMIN_PASSWORD`          | Password of the local admin                                                                                             | ≥ 16 characters, no placeholder                      | not set  | together with `ADMIN_USER`     | api              |

Keycloak group sync runs only if `AUTH_ISSUER`, `AUTH_SYNC_CLIENT_ID` and `AUTH_SYNC_CLIENT_SECRET` are all set ([packages/auth/src/groups.ts](../../packages/auth/src/groups.ts)). Details: [Auth and permissions](10-auth-and-permissions.md).

### Local accounts and outgoing mail

Accounts with e-mail address and password. Setup: [Local accounts with e-mail and password](../howtos/local-accounts.md).

| Variable               | Purpose                                                                                                                 | Format / values                              | Default    | Required                      | Used by          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------- | ----------------------------- | ---------------- |
| `LOCAL_ACCOUNTS`       | Accounts with e-mail address and password, next to or instead of an identity provider                                   | `bool`                                       | `false`    | no                            | api, worker, mcp |
| `SIGNUP_EMAIL_DOMAINS` | Domains whose addresses may register themselves; empty = invitations only. Subdomains count only if listed.             | comma-separated domains                      | empty      | no                            | api              |
| `SMTP_HOST`            | Mail server for invitations and password resets of local accounts; empty = no mails, super admins get the links to copy | host name                                    | not set    | for self-registration         | api              |
| `SMTP_PORT`            | Its port                                                                                                                | 1 to 65535                                   | `587`      | no                            | api              |
| `SMTP_SECURITY`        | `starttls` insists on encryption, `tls` encrypts from the start (port 465), `none` sends in plain text                  | `starttls`, `tls`, `none`                    | `starttls` | no                            | api              |
| `SMTP_USER`            | User at the mail server                                                                                                 | text                                         | not set    | together with `SMTP_PASSWORD` | api              |
| `SMTP_PASSWORD`        | Its password                                                                                                            | text                                         | not set    | together with `SMTP_USER`     | api              |
| `MAIL_FROM`            | Sender of the mails                                                                                                     | `yacRag <noreply@example.com>` or an address | not set    | with `SMTP_HOST`              | api              |

### Sessions and secrets

| Variable             | Purpose                                                                                                                             | Format / values                                                                                                                                     | Default                                         | Required | Used by               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | -------- | --------------------- |
| `BETTER_AUTH_SECRET` | HMAC key of the session cookie `kb_session` and secret of better-auth                                                               | ≥ 32 characters                                                                                                                                     | none                                            | yes      | api (all validate it) |
| `SESSION_HOURS`      | Session lifetime of the local admin, local accounts and OIDC sessions                                                               | number, 1 to 8                                                                                                                                      | `8`                                             | no       | api                   |
| `TRUSTED_PROXY_HOPS` | Reverse proxies in front of the web app that append to `X-Forwarded-For`; the login throttle skips that many entries from the right | integer, 0 to 5                                                                                                                                     | `0` (`docker-compose.yml` sets `1` for the API) | no       | api                   |
| `SECRETS_KEY`        | AES-256-GCM key for connector secrets in the app database (NFR-06)                                                                  | ≥ 32 characters. 64 hex characters are used as the raw key; base64 that decodes to 32 bytes is used as is; any other string is hashed with SHA-256. | none                                            | yes      | api, worker           |

Generate both secrets with `openssl rand -hex 32`. Changing `ADMIN_PASSWORD` and `BETTER_AUTH_SECRET` and redeploying ends all sessions. Changing `SECRETS_KEY` makes stored connector secrets unreadable.

### Public addresses and ports

| Variable               | Purpose                                                                                                                                                                                                                                                                                                                        | Format / values | Default                 | Required | Used by       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | ----------------------- | -------- | ------------- |
| `SOURCE_OWN_ADDRESSES` | More addresses of the platform's own server (IPs or CIDR ranges, comma or space separated), besides what the hosts of `PUBLIC_URL`, `API_PUBLIC_URL` and `MCP_PUBLIC_URL` resolve to. Sources of workspace admins reach them only on ports 80 and 443 ([06-connectors.md](06-connectors.md#public-addresses-only-publiconly)). | text            | empty                   | no       | api, worker   |
| `PUBLIC_URL`           | Address of the web app. Used for redirects after login, as base of the URI of indexed wiki pages, as trusted origin for better-auth, and for the `Secure` flag of the session cookie (`https://`).                                                                                                                             | URL             | `http://localhost:3010` | no       | api, worker   |
| `API_PUBLIC_URL`       | Public address of the API: better-auth base URL (OIDC callback), OpenAPI `servers`, accepted token audience                                                                                                                                                                                                                    | URL             | `http://localhost:3011` | no       | api, mcp      |
| `MCP_PUBLIC_URL`       | Public address of the MCP server: accepted token audience; shown to users under "My access"                                                                                                                                                                                                                                    | URL             | `http://localhost:3012` | no       | api, mcp, web |
| `API_PORT`             | Listen port of the API                                                                                                                                                                                                                                                                                                         | number          | `3011`                  | no       | api           |
| `MCP_PORT`             | Listen port of the MCP server                                                                                                                                                                                                                                                                                                  | number          | `3012`                  | no       | mcp           |

The web app forwards `/api`, so in a normal setup `API_PUBLIC_URL` equals `PUBLIC_URL` (`.env.example` sets both to `http://localhost:3010`). Without the web app running in development, use `API_PUBLIC_URL=http://localhost:3011`.

### First start (default workspace)

These four variables are read by `seedDefaults()` in [packages/services/src/seed.ts](../../packages/services/src/seed.ts). The API runs it after the migrations.

| Variable                        | Purpose                                                                                                                                                                                                                                     | Format / values                      | Default     | Required | Used by |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------- | -------- | ------- |
| `DEFAULT_WORKSPACE`             | Name of the workspace created at first start. Empty (or only spaces) turns seeding off.                                                                                                                                                     | text                                 | `Allgemein` | no       | api     |
| `DEFAULT_WORKSPACE_GROUP`       | IdP group mapped to that workspace as `member`                                                                                                                                                                                              | group name; Entra: object ID or name | not set     | no       | api     |
| `DEFAULT_WORKSPACE_ADMIN_GROUP` | IdP group mapped to that workspace as workspace `admin`                                                                                                                                                                                     | as above                             | not set     | no       | api     |
| `TENANT_ADMIN_GROUP`            | IdP group mapped to the tenant role `tenant_admin` (no workspace). Skipped if an identical mapping already exists.                                                                                                                          | as above                             | not set     | no       | api     |
| `SUPERADMIN_EMAILS`             | Addresses with the role `superadmin`, applied at every API start; removing an address removes the role. Only accounts whose IdP marks the address as verified get it. See [Auth](10-auth-and-permissions.md#invitations-and-e-mail-grants). | comma-separated e-mails              | empty       | no       | api     |
| `INVITE_CREATE_ACCOUNTS`        | Invitations create missing Keycloak accounts and send Keycloak's invite mail, through the sync client (needs `manage-users`)                                                                                                                | `true`, `false`                      | `true`      | no       | api     |

Behaviour:

- The seed runs only while the instance has no workspace at all. Once an admin has created or deleted workspaces, these variables have no effect; changes go through the administration.
- After creating the mappings, the seed re-applies all mappings to users who already logged in, so they get access at once.
- It writes the audit entry `workspace.seed` and the log line `seed.workspace`.
- Without any of the group variables the workspace exists but nobody sees it until someone adds a group mapping (deny by default, FR-IAM-12).

### Platform docs in the wiki

At every start the API imports the Markdown files of `DOCS_WIKI_DIR` into a wiki space ([docs-wiki.ts](../../packages/services/src/docs-wiki.ts), see [Wiki](09-wiki.md#platform-documentation)). The Docker image ships `docs/kb` at `/app/docs/kb`, and `docker-compose.yml` sets the path for the api service.

| Variable              | Purpose                                                                                                              | Format / values | Default                                           | Required | Used by |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------- | -------- | ------- |
| `DOCS_WIKI_DIR`       | Folder with the doc files. Empty turns the import off.                                                               | path            | not set (compose: `/app/docs/kb`)                 | no       | api     |
| `DOCS_WIKI_SPACE`     | Name of the wiki space; its slug is derived from it                                                                  | text            | `Plattform-Doku`                                  | no       | api     |
| `DOCS_WIKI_WORKSPACE` | Workspace (by name) that holds the space                                                                             | text            | `DEFAULT_WORKSPACE`                               | no       | api     |
| `DOCS_WIKI_REPO_URL`  | Links into the code point here, e.g. `https://github.com/<org>/<repo>/blob/prod`. Without it they become plain text. | URL             | not set (compose: the yacRag repo, branch `prod`) | no       | api     |

### License notice

| Variable          | Purpose                                                                                                                                                                                                              | Format / values | Default                              | Required | Used by |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------ | -------- | ------- |
| `SOURCE_CODE_URL` | Address of the source code of the running version. The sidebar and the sign-in page link it for everyone, as section 13 of the AGPL asks for. Whoever runs a modified version sets the address of the modified code. | http(s) URL     | `https://github.com/yacstack/yacrag` | no       | api     |

### AI providers

| Variable                      | Purpose                                                                                                                                                                                                                                         | Format / values                       | Default                                     | Required | Used by          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------- | -------- | ---------------- |
| `LLM_PROVIDER`                | Chat, summaries, tagging. `none`: the chat answers extractively from the sources.                                                                                                                                                               | `openai`, `openai-compatible`, `none` | `none`                                      | no       | api, worker, mcp |
| `LLM_BASE_URL`                | Base URL of the LLM API. For `openai-compatible` without a value: `http://localhost:11434/v1`.                                                                                                                                                  | URL                                   | not set                                     | no       | all              |
| `LLM_API_KEY`                 | API key of the LLM provider                                                                                                                                                                                                                     | text                                  | not set                                     | no       | all              |
| `LLM_MODEL`                   | Model name. Default of the chat until an admin sets another under Settings → Chat models; always used for keywords, summaries and analytics.                                                                                                    | text                                  | `gpt-4.1-mini`                              | no       | all              |
| `EMBEDDING_PROVIDER`          | Embeddings. `hash` is a deterministic stand-in without a model, for development only.                                                                                                                                                           | `openai`, `openai-compatible`, `hash` | `hash`                                      | no       | all              |
| `EMBEDDING_BASE_URL`          | Base URL of the embedding API. For `openai-compatible` without a value: `http://localhost:11434/v1`.                                                                                                                                            | URL                                   | not set                                     | no       | all              |
| `EMBEDDING_API_KEY`           | API key                                                                                                                                                                                                                                         | text                                  | not set                                     | no       | all              |
| `EMBEDDING_MODEL`             | Embedding model                                                                                                                                                                                                                                 | text                                  | `text-embedding-3-small`                    | no       | all              |
| `EMBEDDING_DIMENSIONS`        | Vector size of the `halfvec` column                                                                                                                                                                                                             | integer 2 to 4000                     | `1536`                                      | no       | all              |
| `RERANK_PROVIDER`             | Reranking after the hybrid search: `http` sends the candidates to a cross-encoder (`POST {base}/rerank`, Cohere format: LiteLLM, Jina, vLLM, Infinity) and orders the hits by its relevance. If the call fails, the fused order stays.          | `http`, `none`                        | `none`                                      | no       | api, mcp, worker |
| `RERANK_BASE_URL`             | Base URL of the rerank API                                                                                                                                                                                                                      | URL                                   | `LLM_BASE_URL`                              | no       | api, mcp, worker |
| `RERANK_API_KEY`              | API key                                                                                                                                                                                                                                         | text                                  | `LLM_API_KEY`                               | no       | api, mcp, worker |
| `RERANK_MODEL`                | Rerank model, e.g. a LiteLLM model of type rerank                                                                                                                                                                                               | text                                  | not set (required for `http`)               | no       | api, mcp, worker |
| `RERANK_MIN_SCORE`            | Relevance (0–1) a hit needs after reranking; 0 keeps every hit                                                                                                                                                                                  | number                                | `0`                                         | no       | api, mcp, worker |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Tracing with OpenTelemetry (OTLP over HTTP, e.g. Langfuse, SigNoz, a collector). Without a value nothing is traced. The exporter also reads the other standard `OTEL_EXPORTER_OTLP_*` variables, e.g. `OTEL_EXPORTER_OTLP_HEADERS` for a token. | URL                                   | not set                                     | no       | api, mcp, worker |
| `OTEL_SERVICE_NAME`           | Service name in the traces                                                                                                                                                                                                                      | text                                  | `yacrag-api`, `yacrag-mcp`, `yacrag-worker` | no       | api, mcp, worker |
| `OTEL_RECORD_AI_CONTENT`      | Also record prompts, documents and answers in the spans. They hold what people asked and what their documents say: leave off unless the tracing backend may store that.                                                                         | `true`, `false`                       | `false`                                     | no       | api, mcp, worker |
| `OCR_PROVIDER`                | OCR and image description. `vision` uses the LLM provider; it has no effect while `LLM_PROVIDER=none`.                                                                                                                                          | `vision`, `none`                      | `none`                                      | no       | worker           |
| `VISION_MODEL`                | Model for `vision`                                                                                                                                                                                                                              | text                                  | `LLM_MODEL`                                 | no       | worker           |
| `TRANSCRIPTION_PROVIDER`      | Speech to text for audio and video (`mp3`, `mp4`) over `POST {base}/audio/transcriptions` in OpenAI format (OpenAI, LiteLLM, faster-whisper servers). `none`: media are indexed without text.                                                   | `openai`, `openai-compatible`, `none` | `none`                                      | no       | worker           |
| `TRANSCRIPTION_BASE_URL`      | Base URL of the transcription API, e.g. the LiteLLM proxy (`https://litellm.example.com/v1`). For `openai` without a value: `https://api.openai.com/v1`.                                                                                        | URL                                   | not set (required for `openai-compatible`)  | no       | worker           |
| `TRANSCRIPTION_API_KEY`       | API key                                                                                                                                                                                                                                         | text                                  | not set                                     | no       | worker           |
| `TRANSCRIPTION_MODEL`         | Transcription model, e.g. a LiteLLM model of type `audio_transcription`                                                                                                                                                                         | text                                  | `whisper-1`                                 | no       | worker           |

`EMBEDDING_DIMENSIONS` is fixed after the first migration. The RAG migration stores it in `rag_meta` and refuses to start if the value later differs: a model change needs a re-embed, not a silent mismatch. See [Data model](04-data-model.md).

### Ingest limits

All four are used by the worker ([apps/worker/src/app.ts](../../apps/worker/src/app.ts)).

| Variable                  | Purpose                                                                                                                      | Format / values       | Default | Required |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------- | -------- |
| `MAX_DOCUMENT_MB`         | Largest document a source may deliver (download, file, object). Larger ones are skipped with an error in the processing log. | number, 1 to 1024     | `25`    | no       |
| `EXTRACT_WORKERS`         | Number of extraction threads. `0` extracts in the main process.                                                              | integer, 0 to 16      | `2`     | no       |
| `EXTRACT_TIMEOUT_SECONDS` | Time limit per document in a thread                                                                                          | number, 5 to 3600     | `120`   | no       |
| `EXTRACT_MEMORY_MB`       | Heap limit per extraction thread                                                                                             | integer, 128 to 16384 | `1024`  | no       |

The push API and sync agent uploads have their own fixed limit of 25 MB (`PUSH_MAX_BYTES` in [packages/shared/src/api.ts](../../packages/shared/src/api.ts)).

### Jobs

| Variable                       | Purpose                                                                                                                                                                              | Format / values  | Default | Required | Used by  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- | ------- | -------- | -------- |
| `GROUP_SYNC_MINUTES`           | Interval of the group sync job (cron `*/N * * * *`)                                                                                                                                  | integer, 1 to 59 | `15`    | no       | worker   |
| `RATE_LIMIT_SEARCH_PER_MINUTE` | Searches per person or key and minute (web search, MCP `search`); above it 429 `rate_limited` with `Retry-After`. `0` = no limit. Counted in memory per process (api and mcp apart). | number           | `60`    | no       | api, mcp |
| `RATE_LIMIT_CHAT_PER_MINUTE`   | Chat answers and research per person or key and minute (web chat, MCP `research` and `start_research`). `0` = no limit.                                                              | number           | `20`    | no       | api, mcp |
| `CHAT_RETENTION_DAYS`          | Fallback retention for chat history                                                                                                                                                  | number           | `30`    | no       | worker   |

Note: the retention job uses the instance setting `chatRetentionDays` and only falls back to `CHAT_RETENTION_DAYS` if that is missing. The settings service always fills `chatRetentionDays` with its default of 30 ([packages/services/src/admin.ts](../../packages/services/src/admin.ts)), so in the current code `CHAT_RETENTION_DAYS` has no effect. Change the retention in the administration settings instead.

## Variables outside loadConfig

### Web app (`apps/web`)

The web app does not call `loadConfig()`.

| Variable            | Purpose                                                                                        | Default                 | Where                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------- |
| `API_INTERNAL_URL`  | Where the web server forwards `/api/*`                                                         | `http://localhost:3011` | [apps/web/src/routes/api/$.ts](../../apps/web/src/routes/api/$.ts); Compose sets `http://api:3011` |
| `MCP_PUBLIC_URL`    | Served to the browser as `mcpUrl` by `/web-config.json` for the MCP guides; `null` if not set  | not set                 | [apps/web/src/routes/web-config[.]json.ts](../../apps/web/src/routes/web-config[.]json.ts)         |
| `WEB_PORT` / `PORT` | Port of the built server; `scripts/start.mjs` sets `PORT` from `WEB_PORT` if `PORT` is not set | `3010`                  | [apps/web/scripts/start.mjs](../../apps/web/scripts/start.mjs)                                     |

The web Docker image sets `PORT=3010` and `HOST=0.0.0.0`. In development Vite always uses port 3010 (`--strictPort`).

### Sync agent (`apps/sync-agent`)

| Variable          | Purpose                                                                        | Default     |
| ----------------- | ------------------------------------------------------------------------------ | ----------- |
| `KB_SERVER`       | Default for `--server`                                                         | not set     |
| `KB_CONNECTOR`    | Default for `--connector`                                                      | not set     |
| `KB_KEY`          | Default for `--key` (service key with `ingest:write`)                          | not set     |
| `KB_ISSUER`       | Default for `--issuer` (device flow login)                                     | not set     |
| `XDG_CONFIG_HOME` | Base folder of the stored login: `<XDG_CONFIG_HOME>/kb-agent/credentials.json` | `~/.config` |

See [Sync agent](15-sync-agent.md).

### Tests and scripts

| Variable                       | Purpose                                                  | Default                              | Where                                        |
| ------------------------------ | -------------------------------------------------------- | ------------------------------------ | -------------------------------------------- |
| `TEST_PG_URL`                  | Postgres for app DB and auth tests                       | `postgres://kb:kb@127.0.0.1:5433/kb` | `packages/db-app/test`, `packages/auth/test` |
| `TEST_MYSQL_ROOT_URL`          | MySQL root connection for app DB tests                   | `mysql://root:root@127.0.0.1:3309`   | `packages/db-app/test`                       |
| `TEST_RAG_DATABASE_URL`        | Postgres for RAG tests                                   | `postgres://kb:kb@127.0.0.1:5433/kb` | `packages/db-rag/test`                       |
| `API`                          | API address for the smoke test                           | `http://localhost:3011`              | [scripts/smoke.sh](../../scripts/smoke.sh)   |
| `ADMIN_USER`, `ADMIN_PASSWORD` | Local admin for the smoke test; the password is required | `admin` / none                       | [scripts/smoke.sh](../../scripts/smoke.sh)   |

The Git connector starts `git` with `GIT_TERMINAL_PROMPT=0` and `GIT_LITERAL_PATHSPECS=1` added to the environment ([packages/connectors/src/git.ts](../../packages/connectors/src/git.ts)). These are set, not read.

### Docker Compose only

[docker-compose.yml](../../docker-compose.yml) interpolates a few variables that the code never reads:

| Variable                                                                | Purpose                                            | Default                      |
| ----------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------- |
| `POSTGRES_PASSWORD`                                                     | Password of the bundled Postgres                   | none, required               |
| `POSTGRES_USER`, `POSTGRES_DB`                                          | User and database of the bundled Postgres          | `kb`, `kb`                   |
| `MYSQL_ROOT_PASSWORD`, `MYSQL_DATABASE`, `MYSQL_USER`, `MYSQL_PASSWORD` | Bundled MySQL (profile `mysql`)                    | empty, `kb_app`, `kb`, empty |
| `WEB_BIND`, `MCP_BIND`                                                  | Host address for the published ports 3010 and 3012 | `127.0.0.1`                  |

See [Operations](16-operations.md).

## Adding a variable

See [Development: add an environment variable](17-development.md#add-an-environment-variable).
