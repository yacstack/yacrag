---
title: Repository layout and tooling
summary: How the yacRag pnpm monorepo is organised, what each app and package does, which package may depend on which, and the tooling around it.
tags: [yacrag, repository, monorepo, tooling]
language: en
---

# Repository layout and tooling

yacRag is a TypeScript monorepo managed with pnpm workspaces (decision A2). It runs on Node.js 22 or later and uses ESM only. Use `pnpm`, never `npm`.

## Top-level layout

| Path                     | Content                                                                                                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/`                  | Runnable programs: `api`, `web`, `mcp`, `worker`, `sync-agent`                                                                                                                               |
| `packages/`              | Shared libraries: `shared`, `core`, `db-rag`, `db-app`, `auth`, `connectors`, `services`                                                                                                     |
| `ee/`                    | Package `@yacrag/ee`: the SharePoint connector and the direct sign-in with Entra ID, see [The ee/ folder](#the-ee-folder)                                                                    |
| `docker/`                | `app.Dockerfile` (api, worker, mcp), `web.Dockerfile`, `postgres/` (Postgres 18 with pgvector and pg_textsearch), `keycloak/realm-kb.json` (dev realm), `s3/s3.json` (SeaweedFS credentials) |
| `scripts/`               | `build-app.mjs` (esbuild bundle per Node app), `smoke.sh` (end-to-end check)                                                                                                                 |
| `docs/`                  | `PRD.md` (requirements), `ARCHITECTURE.md` (architecture and rules, German), `prototype/` (HTML UI prototype), `kb/` (this documentation)                                                    |
| `docker-compose.dev.yml` | Local services for development, see [Development](17-development.md)                                                                                                                         |
| `docker-compose.yml`     | One tenant stack for operation, see [Operations](16-operations.md)                                                                                                                           |
| `.env.example`           | All configuration variables with dev values, see [Configuration](03-configuration.md)                                                                                                        |

The workspace members are declared in [pnpm-workspace.yaml](../../pnpm-workspace.yaml): `apps/*`, `packages/*` and `ee`. Every package is named `@yacrag/<folder>` and is private.

## Apps

| App                                      | Package              | Port              | Purpose                                                                                                                                                         |
| ---------------------------------------- | -------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [apps/api](../../apps/api)               | `@yacrag/api`        | 3011 (`API_PORT`) | Hono REST API: login, search, documents, wiki, push API, chat streaming (SSE), drafts, administration, OpenAPI under `/api/docs`. Runs the migrations at start. |
| [apps/web](../../apps/web)               | `@yacrag/web`        | 3010              | TanStack Start UI (React 19, Vite, Tailwind CSS 4, shadcn/ui). Never touches a database; forwards `/api/*` to the API.                                          |
| [apps/mcp](../../apps/mcp)               | `@yacrag/mcp`        | 3012 (`MCP_PORT`) | MCP server (Streamable HTTP under `/mcp`): tools, skills, tasks.                                                                                                |
| [apps/worker](../../apps/worker)         | `@yacrag/worker`     | none              | pg-boss consumer: connector syncs, ingest, group sync, clean-up, retention, tasks. Runs text extraction in worker threads.                                      |
| [apps/sync-agent](../../apps/sync-agent) | `@yacrag/sync-agent` | none              | CLI `yacrag-agent` that pushes a local folder or Obsidian vault into a source of type `agent`.                                                                  |

Entry points: each Node app starts from `src/main.ts`. The API has a second entry, [apps/api/src/migrate.ts](../../apps/api/src/migrate.ts), which only runs the migrations (`pnpm db:migrate`).

The worker bundle is started twice: once as the app and once per extraction thread. [apps/worker/src/main.ts](../../apps/worker/src/main.ts) checks a flag in `workerData` to decide which role it plays, so the image needs only one file.

Details: [Web app](13-web-app.md), [MCP](12-mcp.md), [Worker and jobs](14-worker-and-jobs.md), [Sync agent](15-sync-agent.md), [REST API](11-rest-api.md).

## Packages

| Package                                              | Purpose                                                                                                                                                                                                                                     | Main files                                                                                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [packages/shared](../../packages/shared/src)         | The contract between all apps: Zod schemas, enums and derived types. Only Zod, no Node-only code, no Hono. Used by the web app and the sync agent too.                                                                                      | `api.ts` (request/response schemas), `document.ts` (standard attributes), `enums.ts`, `languages.ts`, `connector-config.ts` (config schema per source type) |
| [packages/core](../../packages/core/src)             | Core interfaces and the ingest pipeline: `Connector`, `Extractor`, `OcrEngine`, `Chunker`, `Embedder`, `Tagger`, `LlmProvider`. Also configuration, S3 access, logging, crypto, limits.                                                     | `config.ts`, `types.ts`, `pipeline.ts`, `extract.ts`, `extract-pool.ts`, `chunk.ts`, `ai.ts`, `storage.ts`, `log.ts`, `crypto.ts`                           |
| [packages/db-rag](../../packages/db-rag/src)         | RAG backend: documents, chunks, sync state, push status, MCP tasks, hybrid retriever, job queue. Interfaces (`RagBackend`, store types, `JobQueue`) with the Postgres implementation behind them (hand-written SQL with `pg`, pg-boss).     | `backend.ts`, `types.ts`, `client.ts`, `migrations.ts`, `documents.ts`, `state.ts`, `retriever.ts`, `fusion.ts`, `jobs.ts`                                  |
| [packages/db-app](../../packages/db-app/src)         | App database (Postgres or MySQL): repositories in portable SQL, dialect adapter, migrations per dialect.                                                                                                                                    | `sql.ts`, `repos.ts`, `migrations.ts`, `index.ts` (`createAppDb`)                                                                                           |
| [packages/auth](../../packages/auth/src)             | Session cookie, local admin, login throttle, OIDC through better-auth (stateless), group sync (Keycloak Admin API), the `IdpProvider` interface, bearer token check (JWKS), service keys, personal keys, `Principal`.                       | `session.ts`, `oidc.ts`, `bearer.ts`, `groups.ts`, `keys.ts`, `principal.ts`, `sync.ts`                                                                     |
| [packages/connectors](../../packages/connectors/src) | One file per source type: `folder`, `git`, `s3`, `bookstack`, `web`, `moodle`, `webdav`; plus `storage-prefix.ts` for the platform's own S3 sources (push API, sync agent, wiki). `buildConnector()` in `index.ts` picks the class by type. | `index.ts`, one file per type, `http.ts`, `limits.ts`                                                                                                       |
| [packages/services](../../packages/services/src)     | Application logic shared by API, MCP and worker: runtime wiring, search, wiki, push, chat and drafts, research, administration, first-start seed, service errors.                                                                           | `runtime.ts`, `search.ts`, `wiki.ts`, `push.ts`, `chat.ts`, `research.ts`, `admin.ts`, `seed.ts`, `errors.ts`                                               |

Library packages have no build step. Their `package.json` exports `./src/index.ts` directly; the apps bundle them (see [Build](#build)).

## The ee/ folder

[ee/](../../ee/src) holds the two functions that sit outside the core: the SharePoint connector ([sharepoint.ts](../../ee/src/sharepoint.ts)) and the direct sign-in with Microsoft Entra ID ([entra.ts](../../ee/src/entra.ts)). Everything else, including the sign-in with Keycloak, is in `apps/` and `packages/`.

The folder has its own license, the [yacRag Enterprise License](../../ee/LICENSE): free up to 10 users per organization and for public universities. Everything outside it is under the [GNU AGPL v3.0](../../LICENSE). See [LICENSING.md](../../LICENSING.md).

- Dependencies point one way: `ee/` imports the core packages, no core package imports `ee/`. ESLint enforces it.
- The core knows only interfaces: `ConnectorFactory` and `PushCapable` in [packages/connectors](../../packages/connectors/src), `IdpProvider` in [idp.ts](../../packages/auth/src/idp.ts).
- `api`, `worker` and `mcp` each load the folder in one file, `src/ee.ts`, and pass it to `createRuntime()`. Services read it as `rt.ext` and `rt.idp`.

The core also installs, builds and runs without the folder; the CI job `core-only` in [check.yml](../../.github/workflows/check.yml) builds it that way. Either delete `ee/` or build with `YACRAG_WITHOUT_EE=1` (environment variable of `docker compose build`, build argument of [app.Dockerfile](../../docker/app.Dockerfile)). In such a build:

- `AUTH_PROVIDER=entra` stops the start with a message. Keycloak and local accounts work.
- SharePoint is missing in the source wizard; the API answers `422 ee_required`.
- SharePoint sources that already exist stay and say so on their page. They are not synced, their documents stay searchable and nothing is deleted.

## Dependency graph

The graph below shows the imports between workspace packages as they are in the code today.

```mermaid
flowchart TD
  web[apps/web] --> shared
  agent[apps/sync-agent] --> shared
  api[apps/api] --> services
  api & mcp & worker -. src/ee.ts .-> ee
  ee --> connectors & auth & core & shared
  mcp[apps/mcp] --> services
  worker[apps/worker] --> services
  services --> auth & dbrag[db-rag] & dbapp[db-app] & core & connectors
  connectors --> core & shared
  auth --> dbapp & core & shared
  core --> shared
  dbrag --> shared
  dbapp --> shared
```

Note: the design document shows the apps depending only on `services`. In the code the apps also import lower packages directly: `apps/api` imports `auth`, `connectors`, `core`, `db-app`, `db-rag` and `shared`; `apps/mcp` imports `auth`, `core`, `db-rag` and `shared`; `apps/worker` imports `auth`, `connectors`, `core`, `db-rag` and `shared`. No package imports an app, and no lower package imports `services`.

### Rules behind the graph

These rules come from the design document, section "Repository".

| Rule                                                                                                                | Why                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `packages/shared` stays pure: only Zod and types, no Hono, no Node-only code.                                       | The web app (browser) and the sync agent import it.                                                     |
| The web app never accesses a database. It is a client of the API; its server forwards `/api/*` unchanged.           | Keys and tokens never reach browser code; the session stays a first-party HttpOnly cookie.              |
| API, MCP and worker share their logic through `packages/services`.                                                  | One search path, one wiki path, one permission path.                                                    |
| SQL for the app database lives only in `packages/db-app`. All app code goes through its repositories.               | The app database is Postgres or MySQL (D3). SQL outside the package would work for one dialect only.    |
| Postgres specifics (pgvector, pg_textsearch, advisory locks, arrays) live only in `packages/db-rag`.                | The RAG database is always Postgres (D1); keeping the special SQL in one place keeps the rest portable. |
| Connectors know the core only through the `Connector` interface. The core has no source-specific logic (FR-CON-01). | New sources need no change in the pipeline.                                                             |

Note: two places in the apps run SQL directly: the health check in [apps/api/src/app.ts](../../apps/api/src/app.ts) (`SELECT 1` on both databases) and one `SELECT external_id, version FROM documents` in [apps/worker/src/jobs.ts](../../apps/worker/src/jobs.ts). Neither uses Postgres-only features or the app database's tables.

## Tooling

### pnpm workspace and root scripts

[package.json](../../package.json) pins `pnpm@10.34.9` and `node >= 22`. Root scripts:

| Script                                        | Command                                          | Purpose                                       |
| --------------------------------------------- | ------------------------------------------------ | --------------------------------------------- |
| `dev`                                         | `pnpm --parallel --filter "./apps/*" dev`        | All apps in watch mode                        |
| `dev:api`, `dev:worker`, `dev:mcp`, `dev:web` | `pnpm --filter @yacrag/<app> dev`                | One app in watch mode                         |
| `start:web`                                   | `pnpm --filter @yacrag/web start`                | Built web app                                 |
| `build`                                       | `pnpm -r build`                                  | Build every package that has a `build` script |
| `typecheck`                                   | `pnpm -r typecheck`                              | `tsc` in every package                        |
| `test`                                        | `pnpm -r test`                                   | Vitest in every package                       |
| `lint`                                        | `eslint .`                                       | Lint the whole repo                           |
| `format` / `format:check`                     | `prettier --write .` / `prettier --check .`      | Format                                        |
| `check`                                       | `format:check && lint && typecheck && test`      | Everything before a commit                    |
| `db:up`                                       | `docker compose -f docker-compose.dev.yml up -d` | Dev services                                  |
| `db:up:mysql`                                 | same with `--profile mysql`                      | Dev services plus MySQL                       |
| `db:down`                                     | `docker compose -f docker-compose.dev.yml down`  | Stop dev services                             |
| `db:migrate`                                  | `pnpm --filter @yacrag/api migrate`              | Run migrations without starting the API       |

Per app, `dev` runs `tsx watch --env-file-if-exists=../../.env src/main.ts` (the web app runs Vite on port 3010 with the same `.env`). So the root `.env` is loaded in development.

### TypeScript

[tsconfig.base.json](../../tsconfig.base.json) is shared by all Node packages: target ES2023, `module`/`moduleResolution` `NodeNext`, `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `allowImportingTsExtensions`, `noEmit`. Imports between files use the `.ts` extension (for example `import { log } from './log.ts'`). Each package's `tsconfig.json` extends the base and includes `src` (packages also `test`).

The web app has its own [tsconfig.json](../../apps/web/tsconfig.json): `moduleResolution: bundler`, JSX, DOM libs, path alias `@/*` → `./src/*`, plus `noUnusedLocals` and `noUnusedParameters`. A missing UI translation is a type error here (see [Development](17-development.md#ui-texts-i18n)).

### ESLint and Prettier

- [eslint.config.js](../../eslint.config.js): ESLint 9 flat config with `@eslint/js` recommended and `typescript-eslint` recommended. Unused variables are errors unless they start with `_`. Ignored: `dist`, `.output`, `node_modules`, `docs`, `drizzle`, `routeTree.gen.ts`. Scripts in `scripts/**/*.mjs` get `console` and `process` as globals.
- [.prettierrc.json](../../.prettierrc.json): single quotes, print width 120, trailing commas, semicolons. [.prettierignore](../../.prettierignore) skips `node_modules`, `dist`, `.output`, `pnpm-lock.yaml`, `docs/prototype`, `**/drizzle`.

### Vitest

Every package has `"test": "vitest run --passWithNoTests"`. Tests live in `test/` next to `src/` in packages and in `apps/mcp/test`; the web app keeps `*.test.ts` files in `src/` and has its own [vitest.config.ts](../../apps/web/vitest.config.ts) so Vitest does not load the TanStack Start plugin. Some tests need Postgres and MySQL; see [Development](17-development.md#tests).

### Build

[scripts/build-app.mjs](../../scripts/build-app.mjs) is the `build` script of `api`, `worker`, `mcp` and `sync-agent`. It bundles `src/main.ts` with esbuild into `dist/main.js`:

- `bundle: true`, `platform: node`, `format: esm`, `target: node22`, source maps, linked legal comments.
- All workspace packages and npm dependencies are inside the bundle. Only `pg-native`, `cloudflare:sockets`, `fsevents`, `@aws-sdk/signature-v4-crt` and `aws-crt` stay external (optional or native, never loaded).
- `YACRAG_WITHOUT_EE=1` or a missing `ee/` folder replaces `ee/` with an empty module, see [The ee/ folder](#the-ee-folder).
- A banner defines `require`, `__filename` and `__dirname`, because some dependencies still use them in ESM.

So the runtime image needs no `node_modules` ([docker/app.Dockerfile](../../docker/app.Dockerfile)). The web app builds with `vite build` into `.output/` ([docker/web.Dockerfile](../../docker/web.Dockerfile)).

### Smoke test

[scripts/smoke.sh](../../scripts/smoke.sh) checks a running API and worker end to end. It creates test data, so use it only against a dev or test instance.

```bash
API=http://localhost:3011 ADMIN_USER=admin ADMIN_PASSWORD=dev-local-admin-password scripts/smoke.sh
```

It needs `curl` and `python3`. Steps: health check, local admin login, create a workspace and a service key, push a Markdown file, check that a service key gets `403` on an admin route, create a wiki space and page, check `If-Match` handling (`428`, `412`, `200`), wait until the push is `indexed`, search for the pushed document and the wiki page, check workspace isolation with a second key, and check that the chat stream ends with `event: done`.
