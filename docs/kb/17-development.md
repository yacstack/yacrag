---
title: Development
summary: How to run yacRag locally, run the tests, follow the coding conventions and rules, and add a migration, connector, environment variable or API route.
tags: [yacrag, development, testing, conventions]
language: en
---

# Development

## Prerequisites

- Node.js 22 or later (the Docker images use Node 24)
- pnpm 10 (`packageManager: pnpm@10.34.9`); never `npm`
- Docker, for the local databases, S3 and Keycloak
- For [scripts/smoke.sh](../../scripts/smoke.sh): `curl` and `python3`
- For the Git connector tests: `git`

## Local setup

```bash
pnpm install
pnpm db:up                 # Postgres, S3, Keycloak; with MySQL: pnpm db:up:mysql
cp .env.example .env       # dev values match docker-compose.dev.yml
pnpm dev                   # web, api, worker, mcp in watch mode
```

Then open http://localhost:3010. The API migrates both databases at start and creates the default workspace `Allgemein` (see [Configuration](03-configuration.md#first-start-default-workspace)).

Single apps: `pnpm dev:api`, `pnpm dev:worker`, `pnpm dev:mcp`, `pnpm dev:web`. Migrations without the API: `pnpm db:migrate`. Stop the services: `pnpm db:down`.

### Services in docker-compose.dev.yml

All ports are bound to `127.0.0.1`.

| Service                   | Image                                                                                      | Host port | Purpose                                            | Credentials                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------ | --------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `postgres`                | built from [docker/postgres](../../docker/postgres) (Postgres 18, pgvector, pg_textsearch) | 5433      | RAG database, pg-boss, app database (default)      | user `kb`, password `kb`, database `kb`                                                          |
| `mysql` (profile `mysql`) | `mysql:9.7`                                                                                | 3309      | Optional app database; needed for the app DB tests | root `root`; user `kb`/`kb`; database `kb_app`                                                   |
| `s3`                      | `chrislusf/seaweedfs`                                                                      | 8333      | S3                                                 | access key `kbaccess`, secret `kbsecret-dev-only` ([docker/s3/s3.json](../../docker/s3/s3.json)) |
| `keycloak`                | `quay.io/keycloak/keycloak:26.4` (`start-dev --import-realm`)                              | 8180      | IdP with the dev realm `kb`                        | admin console `admin`/`admin`                                                                    |

### Mails

`pnpm mail:up` starts [Mailpit](https://mailpit.axllent.org) from [docker-compose.mail.yml](../../docker-compose.mail.yml) (SMTP on 1025, inbox at http://localhost:8025, both bound to `127.0.0.1`). It joins the network of the dev stack, so run `pnpm db:up` first. Uncomment the block for local accounts in `.env`, and the mails of yacRag land there; Keycloak sends to it as well once its realm was imported with the current template. Nothing is delivered. `pnpm mail:down` stops it.

### App ports

| App                | Port |
| ------------------ | ---- |
| web                | 3010 |
| api                | 3011 |
| mcp                | 3012 |
| worker, sync-agent | none |

The web dev server forwards `/api/*` to `API_INTERNAL_URL` (default `http://localhost:3011`). The OIDC callback goes through the web proxy, because `.env.example` sets `API_PUBLIC_URL=http://localhost:3010`. Without the web app running, set `API_PUBLIC_URL=http://localhost:3011`.

### Logins in development

- **Local admin:** user `admin`, password from `ADMIN_PASSWORD` (dev: `dev-local-admin-password`), under "Admin password" on the login page. It is a super admin with access to everything.
- **Keycloak dev realm `kb`** ([docker/keycloak/realm-kb.json](../../docker/keycloak/realm-kb.json)):

| User    | Password | Groups                                                       |
| ------- | -------- | ------------------------------------------------------------ |
| `alice` | `alice`  | `kb-allgemein`, `kb-allgemein-admins`, `kb-mandanten-admins` |
| `bob`   | `bob`    | `kb-vertrieb`                                                |

| Client     | Type                                                       | Use                                                                                                            |
| ---------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `kb-web`   | confidential, secret `kb-web-dev-secret`                   | Web login; redirect URIs `http://localhost:3010/*`, `3011/*`, `3000/*`; mappers `groups` and audience `kb-web` |
| `kb-sync`  | confidential, service account, secret `kb-sync-dev-secret` | Group sync; realm-management roles `view-users`, `query-groups`, `query-users`                                 |
| `kb-agent` | public, device flow                                        | Sync agent login; audience mapper `kb-web`                                                                     |

With the `.env.example` seed values, `alice` lands in `Allgemein` as workspace admin and tenant admin. `bob` gets no workspace until someone maps `kb-vertrieb` (deny by default).

### Embeddings and LLM in development

`.env.example` uses `EMBEDDING_PROVIDER=hash` (no model) and `LLM_PROVIDER=none` (the chat answers extractively). For real results set `openai` or `openai-compatible` with the `EMBEDDING_*` and `LLM_*` variables. `EMBEDDING_DIMENSIONS` is fixed after the first migration; to change it, use a new schema. See [Configuration](03-configuration.md#ai-providers).

## Tests

```bash
pnpm typecheck
pnpm test                  # all packages; needs pnpm db:up:mysql
pnpm check                 # format:check, lint, typecheck, test
```

Run one package:

```bash
pnpm --filter @yacrag/db-rag test
pnpm --filter @yacrag/db-rag exec vitest run test/rag.test.ts   # one file
```

| Tests                                                                                                                                                                                                                                                        | Location                                                                                                                             | Needs                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App database repositories, both dialects                                                                                                                                                                                                                     | [packages/db-app/test/app.test.ts](../../packages/db-app/test/app.test.ts)                                                           | Postgres on 5433 and MySQL on 3309 (`TEST_PG_URL`, `TEST_MYSQL_ROOT_URL`). Creates a temporary schema and database, drops them afterwards.                                                                                                                                                                                                                                        |
| RAG store and hybrid retrieval                                                                                                                                                                                                                               | [packages/db-rag/test/rag.test.ts](../../packages/db-rag/test/rag.test.ts)                                                           | Postgres with the extensions on 5433 (`TEST_RAG_DATABASE_URL`); temporary schema `test_rag_<time>`, dimension 4                                                                                                                                                                                                                                                                   |
| Auth                                                                                                                                                                                                                                                         | [packages/auth/test/auth.test.ts](../../packages/auth/test/auth.test.ts)                                                             | Postgres on 5433 (`TEST_PG_URL`)                                                                                                                                                                                                                                                                                                                                                  |
| Connectors                                                                                                                                                                                                                                                   | [packages/connectors/test](../../packages/connectors/test)                                                                           | Temporary folders; the Git hardening tests run the `git` binary                                                                                                                                                                                                                                                                                                                   |
| Core: extraction, chunking, hardening                                                                                                                                                                                                                        | [packages/core/test](../../packages/core/test)                                                                                       | nothing                                                                                                                                                                                                                                                                                                                                                                           |
| Connector config schemas                                                                                                                                                                                                                                     | [packages/shared/test](../../packages/shared/test)                                                                                   | nothing                                                                                                                                                                                                                                                                                                                                                                           |
| First-start seed                                                                                                                                                                                                                                             | [packages/services/test/seed.test.ts](../../packages/services/test/seed.test.ts)                                                     | nothing (fake database)                                                                                                                                                                                                                                                                                                                                                           |
| Local accounts: mails, password rules                                                                                                                                                                                                                        | [mail.test.ts](../../packages/core/test/mail.test.ts), [local-accounts.test.ts](../../packages/services/test/local-accounts.test.ts) | nothing (own SMTP server in the test)                                                                                                                                                                                                                                                                                                                                             |
| Local accounts: tables, links, sessions; whole flows through the API                                                                                                                                                                                         | [local.test.ts](../../packages/auth/test/local.test.ts), [accounts.test.ts](../../apps/api/test/accounts.test.ts)                    | Postgres and MySQL (`pnpm db:up:mysql`), S3                                                                                                                                                                                                                                                                                                                                       |
| API integration: sign-in and CSRF, workspaces and knowledge bases (standard KB, colour), uploads and preview, push API rights, web sync with sitemap discovery, run details, removed pages, sync cancel, keep copy, built-in sources, invitations and resend | [apps/api/test](../../apps/api/test)                                                                                                 | Postgres on 5433 and S3 on 8333 (`pnpm db:up`). [harness.ts](../../apps/api/test/harness.ts) starts the real runtime in schemas `it_rag_<id>`/`it_app_<id>` and S3 prefix `it/<id>`, signs in as the local admin of `testConfig`, makes IdP people with `person()`, and runs the worker's job handlers (`h.jobs.sync`, `h.jobs.ingest`) by hand; everything is dropped afterwards |
| MCP server against spec 2026-07-28                                                                                                                                                                                                                           | [apps/mcp/test/mcp.test.ts](../../apps/mcp/test/mcp.test.ts)                                                                         | nothing (real Hono app and SDK, fake runtime)                                                                                                                                                                                                                                                                                                                                     |
| Web: i18n, Markdown                                                                                                                                                                                                                                          | `apps/web/src/lib/*.test.ts`                                                                                                         | nothing                                                                                                                                                                                                                                                                                                                                                                           |

End-to-end against a running API and worker (creates test data, so dev or test instance only):

```bash
ADMIN_PASSWORD=dev-local-admin-password scripts/smoke.sh
```

See [Repository](02-repository.md#smoke-test) for what it checks.

## Coding conventions

These are visible in the code; follow them in new code.

### Language and modules

- TypeScript, strict, ESM. Relative imports carry the `.ts` extension (`import { log } from './log.ts'`). Type-only imports use `import type` (`verbatimModuleSyntax`).
- Prettier: single quotes, width 120, trailing commas. ESLint: unused names must start with `_`.
- Code comments and identifiers are in English. Error messages for users and API error messages are German (for example `'Nicht gefunden'`).
- Comments refer to requirement and decision IDs (`FR-CON-14`, `NFR-12`, `D3`, `F`) from the internal requirements and design documents.

### Contracts: Zod in packages/shared

Request and response shapes are Zod schemas in [packages/shared/src](../../packages/shared/src) (`api.ts`, `document.ts`, `enums.ts`, `connector-config.ts`). Types are derived with `z.infer`. The API validates with the same schemas, and [apps/api/src/openapi.ts](../../apps/api/src/openapi.ts) builds the OpenAPI document from them with `z.toJSONSchema`. Enums are `as const` arrays plus `z.enum` (for example `SOURCE_TYPES`).

### Errors

[packages/services/src/errors.ts](../../packages/services/src/errors.ts) defines `ServiceError(status, code, message)` and the helpers `notFound()`, `forbidden(code?, message?)` and `badRequest(message)`. Services throw them; the API's `onError` turns them into `{ "error": code, "message": message }` with the status. Unknown errors become `500 internal` and are logged as `api.unhandled`. Body and query validation errors are `422 invalid` ([apps/api/src/http.ts](../../apps/api/src/http.ts)).

Stable codes in use include `not_found`, `forbidden`, `bad_request`, `invalid`, `unauthorized`, `invalid_token`, `csrf`, `scope_required`, `user_required`, `too_large`.

Connectors throw `SourceUnreachableError` (from [packages/core/src/types.ts](../../packages/core/src/types.ts)) when a source cannot be reached; it is never treated as a deletion.

### Logging

Use `log(level, msg, fields)` from [packages/core/src/log.ts](../../packages/core/src/log.ts). It writes one JSON line per entry (`t`, `level`, `msg`, fields). `msg` is a dotted event name (`api.started`, `seed.workspace`, `worker.waiting`). String and `Error` fields are scrubbed: e-mail addresses, `kb_sk_…` keys and bearer tokens are masked. Never log passwords, tokens or addresses. The level comes from `LOG_LEVEL`.

### UI texts (i18n)

Every visible text of the web app is in `defineMessages({ de: {…}, en: {…} })` in the file that shows it ([apps/web/src/lib/i18n.tsx](../../apps/web/src/lib/i18n.tsx)). Components read it with `useT(M)`, code outside components with `msg(M)`. The English object must have the same keys and types as the German one; a missing translation fails `pnpm typecheck`. A new language goes into `LOCALES`. Not translated: URLs, API error messages and content.

### Permissions in services

Services get the caller as a `Principal` and check access themselves with the helpers from `@yacrag/auth` (`hasScope`, `canRead`, `isWorkspaceAdmin`, `isTenantAdmin`, `workspaceIds`). Admin functions reject service keys with `403 user_required`. Write actions add an audit entry (`app.audit.add({ actor, actorType, action, target, details })`, actions like `workspace.create`).

## Rules that must not be broken

From the design document:

1. An instance knows exactly one tenant. No code distinguishes tenants or reads another schema.
2. RAG and jobs belong in the RAG backend (Postgres on the server; SQLite only for the planned single-user yacRag Local, never for `staging` or `productive`). Chunks, embeddings, sync state, the job queue and MCP tasks never go into the app database.
3. No joins and no transaction across both databases. They connect only through IDs and jobs.
4. App code uses only the `db-app` repositories. Every change to the app schema comes in both dialects.
5. The workspace filter is part of the SQL query, before ranking. Never filter afterwards.
6. Permissions come from `memberships` or from the service key's workspaces, never from token claims alone. This holds for web, REST and MCP.
7. Service keys see only the workspaces they are bound to and never reach an admin route. Only the local super admin has full access.
8. Unreachable is not a deletion. Only an explicit `delete` from the source deletes.
9. Keys and tokens never reach browser code. The session is an HttpOnly cookie; service keys are shown once when created.
10. `packages/shared` contains no Hono and no Node-only code.
11. Schemas are the public contract. Compare `/api/openapi.json` before and after every schema change.
12. No EXIF data in database, index or sidecars (FR-ATT-09).
13. The AI never creates a wiki page without a human click (FR-DOC-12).
14. No hard-coded UI text. Every visible text is in `defineMessages` with German and English.

### Guardrails for a second RAG backend

yacRag Local will run the RAG store, the job queue and the storage on SQLite and a local folder. So that the port does not grow with every feature:

- No SQL outside `packages/db-rag` and `packages/db-app`. Apps and services use `rt.rag`, `rt.docs`, `rt.retriever`, `rt.state`, `rt.push`, `rt.tasks`, `rt.jobs` and `rt.storage`, never a driver type (`pg`, `PoolClient`, `PgBoss`, `S3Client`).
- Jobs only through `JobQueue` (`send` with `singletonKey`/`startAfter`, `work`, `findJob`, `schedule`). Queue rules are data in `QUEUE_RULES`. No new pg-boss features.
- No new Postgres extensions or Postgres-only functions in RAG queries without a plan for the SQLite variant.
- Ranking logic in TypeScript ([fusion.ts](../../packages/db-rag/src/fusion.ts)), not in SQL. The SQL only delivers candidate lists, with the workspace filter inside (rule 5).
- New RAG features as methods on the Postgres stores; their public members are the contract (`DocumentStore`, `Retriever` … in [backend.ts](../../packages/db-rag/src/backend.ts)).
- Storage only through the `Storage` interface ([storage.ts](../../packages/core/src/storage.ts)); S3-specific code only in `S3Storage`.
- Paths through `node:path` and `os.tmpdir()`; no hard-coded `/tmp` or `/` separators. The code must run on Windows.
- Apps start through `startApi(rt)`, `startWorker(rt, …)`, `startMcp(rt)`; `main.ts` only builds the runtime and handles signals.

## How to

### Add a migration

RAG database ([packages/db-rag/src/migrations.ts](../../packages/db-rag/src/migrations.ts)):

1. Append an entry to `RAG_MIGRATIONS` with the next ID (`0003_<name>`) and an `sql` function. Never edit an applied migration.
2. Keep it backwards compatible: `ADD COLUMN IF NOT EXISTS` as nullable or with a default; no rename or drop in the same step.
3. If the SQL needs the embedding dimension, take it from the `dims` argument of the `sql` function (as `0001_base` does for `halfvec(${dims})`).
4. Update the stores in `documents.ts` / `state.ts` and the shared types if needed. A new public store method becomes part of the backend contract (see the guardrails above).
5. Extend [packages/db-rag/test/rag.test.ts](../../packages/db-rag/test/rag.test.ts) and run it against Postgres on 5433.

App database ([packages/db-app/src/migrations.ts](../../packages/db-app/src/migrations.ts)):

1. Append an `AppMigration` to `APP_MIGRATIONS` with the next ID (today the last is `0007_personal_keys`).
2. Write `statements(d)` for both dialects. Use the type map `T[d]` (`id`, `json`, `ts`, `bool`, `serial`, `text`, `mediumtext`) and, for new MySQL tables, the `ENGINE=InnoDB … utf8mb4_0900_ai_ci` tail. Where the syntax differs (for example `ALTER COLUMN … TYPE` vs `MODIFY`), branch on `d`.
3. Keep it backwards compatible: new columns `NULL`, no rename or drop in the same step. One statement per array entry, since progress is recorded per statement.
4. Add or change the repository in [repos.ts](../../packages/db-app/src/repos.ts) with portable SQL (`?` placeholders, `upsertSql`, `bool()`, `json()`).
5. Run `pnpm db:up:mysql` and `pnpm --filter @yacrag/db-app test`. The schema comparison test must pass for both dialects.

Migrations run when the API starts, or with `pnpm db:migrate`.

### Add a connector

1. Add the type to `SOURCE_TYPES` in [packages/shared/src/enums.ts](../../packages/shared/src/enums.ts).
2. Add a Zod config schema to [packages/shared/src/connector-config.ts](../../packages/shared/src/connector-config.ts) and register it in `CONNECTOR_CONFIG_SCHEMAS`. Validate strictly (URLs `http(s)` only, absolute paths without `..`); unknown keys are dropped. Add cases to [packages/shared/test/connector-config.test.ts](../../packages/shared/test/connector-config.test.ts).
3. Create `packages/connectors/src/<type>.ts` with a class that implements `Connector` from [packages/core/src/types.ts](../../packages/core/src/types.ts): `id`, `type`, `mode` (`snapshot` or `delta`), `listChanges(cursor, { full, signal })`, `fetchDocument(ref)` and optionally `test()`.
   - Throw `SourceUnreachableError` (with `reauth = true` for expired credentials) when the source cannot be reached.
   - Respect the document size limit (`maxDocumentBytes`, see [limits.ts](../../packages/connectors/src/limits.ts)).
   - Put no source-specific logic into `core`.
4. Export it from [packages/connectors/src/index.ts](../../packages/connectors/src/index.ts) and add a `case` to `buildConnector()`. Secrets arrive decrypted as `Record<string, string>`.
5. Add the type to `CREATABLE` and its form fields (config and secret fields) in [apps/web/src/lib/admin-connectors.ts](../../apps/web/src/lib/admin-connectors.ts), with German and English texts.
6. Add tests in [packages/connectors/test](../../packages/connectors/test).

See [Connectors](06-connectors.md).

### Add an environment variable

1. Add it to the `Env` schema in [packages/core/src/config.ts](../../packages/core/src/config.ts). Use `opt` for optional strings, `num(default)` with `.pipe(z.number()…)` for bounded numbers, `bool` for flags, `z.enum` for choices. Give a default where one makes sense and a JSDoc comment.
2. If it depends on other variables, add a check in `loadConfig()` that pushes to `problems`.
3. If it is required, add a value to `testConfig()`.
4. Read it through `Config` (`rt.c.<NAME>` in services and apps), not through `process.env`. The web app and the sync agent are the exception: they do not load `Config`.
5. Add it with a comment and a dev value to [.env.example](../../.env.example) and to [Configuration](03-configuration.md).

### Add an API route

1. Define request and response schemas in [packages/shared/src/api.ts](../../packages/shared/src/api.ts) if the route takes or returns structured data.
2. Put the logic into a service in [packages/services/src](../../packages/services/src) (or a new method on `AdminService`, `WikiService`, `ChatService`, `PushService`). Check access there: `hasScope` for service key scopes, `human()`/`tenantAdmin()` patterns or `isWorkspaceAdmin` for roles. Throw `ServiceError` helpers. Write an audit entry for every change.
3. Register the route in the matching Hono router: content routes in [apps/api/src/routes-content.ts](../../apps/api/src/routes-content.ts), administration in [apps/api/src/routes-admin.ts](../../apps/api/src/routes-admin.ts), `/api/me…` in [apps/api/src/app.ts](../../apps/api/src/app.ts). Use the helpers from [http.ts](../../apps/api/src/http.ts): `who(c)` for the caller (401 if none), `body(c, Schema)` and `query(c, Schema)` for validation (422), `uuid()` for ID parameters (404 if malformed).
4. The middleware in `app.ts` already resolves service keys, IdP tokens and the session cookie, and enforces the `X-KB-Request` header for cookie-authenticated `POST`, `PUT`, `PATCH`, `DELETE`.
5. If the route is meant for integrations (service keys, other systems), add it to [openapi.ts](../../apps/api/src/openapi.ts). Compare `/api/openapi.json` before and after (rule 11).
6. Call it from the web app through `api()` / `apiFetch()` in [apps/web/src/lib/api.ts](../../apps/web/src/lib/api.ts), which adds `X-KB-Request: 1` to changing calls. If MCP needs the same function, call the same service from [apps/mcp/src/server.ts](../../apps/mcp/src/server.ts); there is no second logic path.
7. Run `scripts/smoke.sh` if the change touches login, push, wiki, search or chat.

See [REST API](11-rest-api.md).
