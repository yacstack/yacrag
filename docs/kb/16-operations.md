---
title: Operations and deployment
summary: How a tenant stack is built, configured, exposed and deployed (Docker Compose, Coolify), with health checks, first-start steps and known pitfalls.
tags: [yacrag, operations, deployment, coolify, docker]
language: en
---

# Operations and deployment

One tenant = one stack (decision F). All tenants run the same images; only the environment differs. The stack is defined in [docker-compose.yml](../../docker-compose.yml).

## The stack

| Service    | Image / build                                                                                                                            | Port (in the network) | Public             | Notes                                                                                                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `postgres` | [docker/postgres/Dockerfile](../../docker/postgres/Dockerfile): Postgres 18 + pgvector 0.8.7 + pg_textsearch 1.6.1, compiled from source | 5432                  | no                 | RAG DB, pg-boss, and optionally the app DB. Volume `pgdata`. Requires `POSTGRES_PASSWORD`.                                                                                                       |
| `api`      | [docker/app.Dockerfile](../../docker/app.Dockerfile) with `APP=api`                                                                      | 3011                  | only through `web` | Runs the migrations and the first-start seed. Health check `GET /api/health`.                                                                                                                    |
| `worker`   | same Dockerfile, `APP=worker` (adds `git`)                                                                                               | –                     | no                 | Waits until `api` is healthy. Volume `work` at `/tmp/yacrag-work`. Health check: heartbeat file `/tmp/yacrag-worker-heartbeat`, touched every 30 s while the database answers, at most 90 s old. |
| `mcp`      | same Dockerfile, `APP=mcp`                                                                                                               | 3012                  | yes, own domain    | Waits for `api`. Health check `GET /health` returns `{ ok: true }`.                                                                                                                              |
| `web`      | [docker/web.Dockerfile](../../docker/web.Dockerfile)                                                                                     | 3010                  | yes, main domain   | Gets `API_INTERNAL_URL=http://api:3011` and forwards `/api/*` there. Health check `GET /api/health` through that proxy.                                                                          |
| `mysql`    | `mysql:9.7`, profile `mysql`                                                                                                             | 3306                  | no                 | Only if the app DB should be MySQL.                                                                                                                                                              |
| `s3`       | SeaweedFS, profile `s3`                                                                                                                  | 8333                  | no                 | Only for installs without external S3.                                                                                                                                                           |

All Node images are `node:24-bookworm-slim` with `tini` as PID 1. API, worker and MCP are bundled by [scripts/build-app.mjs](../../scripts/build-app.mjs) (esbuild) into one `dist/main.js` without `node_modules`. The web app ships its self-contained `.output/`.

Version: [scripts/build-info.mjs](../../scripts/build-info.mjs) writes `build-info.json` (version from `package.json`, commit, build time) next to `main.js`. The commit comes from the build argument `SOURCE_COMMIT` (passed through by `docker-compose.yml`; in Coolify enable "Include Source Commit in Build") or else from `.git` in the build context; without either it stays empty. The API serves it at `GET /api/build`, and the web app shows it at the bottom of the sidebar.

Memory limits: every service has `mem_limit`, overridable per variable: `POSTGRES_MEM_LIMIT` (2g), `API_MEM_LIMIT` (1g), `WORKER_MEM_LIMIT` (3g), `MCP_MEM_LIMIT` (512m), `WEB_MEM_LIMIT` (512m), `MYSQL_MEM_LIMIT` (1g), `S3_MEM_LIMIT` (512m). The worker needs `EXTRACT_WORKERS` × `EXTRACT_MEMORY_MB` plus about 1 GB for its main process; raise `WORKER_MEM_LIMIT` together with those. A container that hits its limit is killed by the kernel (OOM) and restarted by Docker.

Start order: `postgres` (healthy) → `api` (migrates, seeds, healthy) → `worker`, `mcp`, `web`.

```bash
cp .env.example .env                        # fill in the tenant's values
docker compose up -d --build                # Postgres as app DB
docker compose --profile mysql up -d --build
docker compose --profile s3 up -d --build
```

With the `s3` profile the stack runs SeaweedFS (`chrislusf/seaweedfs:4.56`) without a published port. Its one S3 identity is written at start from `S3_ACCESS_KEY` and `S3_SECRET_KEY`, the same keys the apps use, so no key file lives in the repository ([docker/s3/s3.json](../../docker/s3/s3.json) is for `docker-compose.dev.yml` only). Settings: `S3_ENDPOINT=http://s3:8333`, `S3_FORCE_PATH_STYLE=true`, `S3_CREATE_BUCKET=true`, a bucket name of your choice, `COMPOSE_PROFILES=s3` where the platform cannot pass `--profile` (Coolify). Health check: `GET /healthz`. Data lives in the volume `s3data` on this host only: back it up.

## Domains, ports and DNS

Only two things are exposed:

| Domain (example)            | Service:port | Purpose                                                                                              |
| --------------------------- | ------------ | ---------------------------------------------------------------------------------------------------- |
| `https://kb.example.de`     | `web:3010`   | UI and the whole REST API under `/api/*` (including `/api/docs`, the push API and the OIDC callback) |
| `https://mcp.kb.example.de` | `mcp:3012`   | MCP endpoint `/mcp` for AI clients                                                                   |

The API does not need its own domain. The browser must reach login, session cookie and API on one origin: that keeps the cookie first-party, avoids CORS, and lets the OIDC callback land on the UI domain. External clients (push scripts, sync agent, curl) use `https://kb.example.de/api/...` as well. Postgres, MySQL and the worker are never exposed.

Matching environment:

```
PUBLIC_URL=https://kb.example.de
API_PUBLIC_URL=https://kb.example.de      # same as PUBLIC_URL, because web forwards /api
MCP_PUBLIC_URL=https://mcp.kb.example.de
```

The reverse proxy must set `X-Forwarded-For` to the browser address and drop what the browser sent (Traefik does this unless told to trust forwarded headers). The local-admin login throttle skips `TRUSTED_PROXY_HOPS` entries from the right to find the browser: the compose file sets 1 for the API (one reverse proxy in front of `web`). Set it to 0 if `web` is exposed without a proxy (`WEB_BIND`), else a caller could choose its own throttle key. Details: [Auth and permissions](10-auth-and-permissions.md). The `ports:` bindings in the compose file listen on `127.0.0.1` only, which is fine behind Traefik/Coolify because the proxy reaches the containers over the Docker network.

DNS: one A (or CNAME) record per public domain pointing at the host that runs the proxy.

## Configuration

Everything is configured through environment variables; the full list is in [Configuration](03-configuration.md) and [.env.example](../../.env.example). For production, check these first:

| Variable                                   | Production value                                                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `APP_STAGE`                                | `productive` (allowed: `dev`, `test`, `staging`, `productive`; anything else stops the API at start) |
| `POSTGRES_PASSWORD`                        | random, e.g. `openssl rand -hex 32` (hex needs no URL encoding)                                      |
| `RAG_DATABASE_URL`, `APP_DATABASE_URL`     | `postgres://kb:<pw>@postgres:5432/kb?schema=tenant_<name>` and `…?schema=tenant_<name>_app`          |
| `BETTER_AUTH_SECRET`, `SECRETS_KEY`        | each `openssl rand -hex 32`; changing `SECRETS_KEY` makes stored connector secrets unreadable        |
| `ADMIN_USER`, `ADMIN_PASSWORD`             | break-glass admin, password ≥ 16 characters                                                          |
| `LOCAL_ACCOUNTS`, `SMTP_*`, `MAIL_FROM`    | only for accounts with e-mail and password, see [Local accounts](../howtos/local-accounts.md)        |
| `EMBEDDING_PROVIDER`                       | `openai` or `openai-compatible`; `hash` is refused for `staging` and `productive`                    |
| `EMBEDDING_DIMENSIONS`                     | fixed after the first migration; changing it later needs a re-index                                  |
| `S3_PREFIX`                                | one prefix per tenant and stage, so dev and prod never share objects                                 |
| `DEFAULT_WORKSPACE*`, `TENANT_ADMIN_GROUP` | first-start seed, see below                                                                          |

### Identity provider

Keycloak client for the web app (Authorization Code + PKCE):

- Valid redirect URI: `<PUBLIC_URL>/api/auth/callback/keycloak`
- Root URL `<PUBLIC_URL>`, Home URL `/`, Web Origins `<PUBLIC_URL>` (or `+`)
- Group mapper with claim `groups` (also in userinfo), audience mapper for its own client ID
- A service-account client (`AUTH_SYNC_CLIENT_ID`) with `view-users` and `query-groups` for the group sync
- A public client with device flow for the sync agent

Entra ID: app registration with redirect `<PUBLIC_URL>/api/auth/callback/microsoft-entra-id`, groups claim, Graph application permissions `User.Read.All` and `GroupMember.Read.All`; a commercial license above 10 users ([LICENSE-COMMERCIAL.md](../../LICENSE-COMMERCIAL.md)). Details: [Auth and permissions](10-auth-and-permissions.md). Template realm: [docker/keycloak/realm-kb.json](../../docker/keycloak/realm-kb.json).

### Local accounts and mail

`LOCAL_ACCOUNTS=true` lets people sign in with e-mail address and password, without an IdP or next to one. The API sends the mails itself, so its container has to reach the SMTP server (587 or 465); many hosters block these ports until you ask for them. `SMTP_PASSWORD` is a secret, the other values are plain configuration. Test it under Administration → Settings with "Send test e-mail". The log entry `mail.failed` carries the answer of the mail server, never the link. Steps: [Local accounts](../howtos/local-accounts.md).

Several API containers each count failed sign-ins and requested mails on their own.

## First start

1. The API migrates the RAG DB, then the app DB.
2. If the instance has no workspace yet, the API creates `DEFAULT_WORKSPACE` (default „Allgemein“, empty = off) and maps `DEFAULT_WORKSPACE_GROUP` (member), `DEFAULT_WORKSPACE_ADMIN_GROUP` (workspace admin) and `TENANT_ADMIN_GROUP` (tenant admin). Audit entry `workspace.seed`. Code: [seed.ts](../../packages/services/src/seed.ts).
3. Without a matching mapping, an IdP user logs in fine but sees "Ihr Konto ist keinem Workspace zugeordnet" (deny by default, FR-IAM-12). Fix: log in as the local admin ("Admin-Passwort" on the login page) and add group mappings under Administration → Users → Groups, or set the seed variables before the first start.
4. Add sources under Administration → Quellen and assign them to workspaces.

## Health and logs

| Check                                               | Expected                                                                                  |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `GET https://kb.example.de/api/health`              | `200 {"ok":true,"rag":"fulfilled","app":"fulfilled"}`; `503` if a database is unreachable |
| `GET https://mcp.kb.example.de/health`              | `200 {"ok":true}`                                                                         |
| `GET https://mcp.kb.example.de/mcp` without a token | `401` (expected)                                                                          |
| Admin → Sync / Jobs in the UI                       | Status of every source and job                                                            |

Every container except `mysql` has a Docker health check, so Coolify shows the stack as `running:healthy` and marks it `unhealthy` when one of them fails.

All apps log structured JSON lines to stdout (`{"t":…,"level":…,"msg":…}`), e.g. `api.started`, `migrate.done`, `seed.workspace`, `auth.oidc_profile`. A configuration error stops the process with `Invalid configuration:` followed by every problem.

## Tracing

With `OTEL_EXPORTER_OTLP_ENDPOINT` set, api, mcp and worker send traces over OTLP/HTTP ([telemetry.ts](../../packages/core/src/telemetry.ts)). Every call of the language model is a span through the AI SDK's OpenTelemetry integration (`@ai-sdk/otel`): model, tokens, duration, tool calls, named by step (`chat.answer`, `research`, `keywords`, `summary`, `doctype`, `categorize`, `ocr`, `embed`). A chat answer shows its searches as tool-call spans. Prompts, documents and answers are left out unless `OTEL_RECORD_AI_CONTENT=true`. Without the endpoint nothing is started.

## Deployment with Coolify

The stack runs as a Coolify "Docker Compose" application built from this repository:

- Build pack `dockercompose`, compose file `/docker-compose.yml`.
- Domains are set per compose service: `web` → `https://kb.example.de:3010`, `mcp` → `https://mcp.kb.example.de:3012`. `api` needs none.
- Environment variables are set in Coolify (the repo's `.env` is gitignored). Coolify asks for the variables the compose file references, e.g. `POSTGRES_PASSWORD`. The app containers read the rest through `env_file: .env`, which Coolify writes from its variables.
- Auto deploy is on: every push to the deployed branch starts a deployment through the Coolify GitHub App. Start one by hand with the deploy API (`POST /api/v1/deploy?uuid=<app uuid>`) or the Deploy button.
- "Include Source Commit in Build" is on, so the image knows its commit (see Version above).
- Environment changes take effect only with the next deployment.

Secrets are kept in Coolify (or another secret store) only, never in the repository.

### Open WebUI as a client

Open WebUI (`ghcr.io/open-webui/open-webui:main`) can run as its own Coolify service, e.g. at `https://chat.example.de`. It connects to the MCP server as described in [12-mcp.md](12-mcp.md#open-webui) (Bearer key or OAuth).

- `WEBUI_SECRET_KEY`: random, e.g. `openssl rand -hex 32`, set once as a service variable. Changing or removing it signs everyone out and invalidates everything Open WebUI signed or encrypted with it, including stored OAuth sessions and MCP App bindings.
- Login with Keycloak: a confidential client (e.g. `openchat`) with redirect `https://chat.example.de/oauth/oidc/callback`. New accounts get the role "user" (Admin Settings → Authentication → Default user role, stored in Open WebUI's database, not an environment variable). `OAUTH_MERGE_ACCOUNTS_BY_EMAIL=true` merges existing accounts by e-mail; the password form stays as fallback for the admin. Give the client an audience mapper for the web client ID (`AUTH_CLIENT_ID`), so its access tokens are accepted by the MCP server ([12-mcp.md](12-mcp.md#idp-access-tokens)).
- Roles and groups from Keycloak at every login: a realm role (e.g. `openchat-admin`) makes an Open WebUI admin, everyone else is "user" (`ENABLE_OAUTH_ROLE_MANAGEMENT`, `OAUTH_ROLES_CLAIM=roles`, `OAUTH_ALLOWED_ROLES=*`, `OAUTH_ADMIN_ROLES=openchat-admin`). Keycloak groups become Open WebUI groups (`ENABLE_OAUTH_GROUP_MANAGEMENT`, `ENABLE_OAUTH_GROUP_CREATION`, `OAUTH_GROUP_CLAIM=groups`). The client needs the mappers `realm roles` (claim `roles`) and `groups` (claim `groups`, no full path). Admin rights set by hand in Open WebUI are overwritten at the next Keycloak login.
- `OAUTH_AUTO_REDIRECT=true` sends the login page straight to Keycloak. After an explicit sign-out Open WebUI shows its login page with the Keycloak button and the password form.
- With authentication "OAuth" on the MCP connection, Open WebUI passes the signed-in person's access token, so each person sees only their own workspaces. People signed in with a password have no token and cannot use the tool.
- Grant model and MCP connection to the Keycloak group that should use them (Access → add group) instead of making them public.
- Service variables: `WEBUI_SECRET_KEY`, `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` (Keycloak → Clients → <client> → Credentials), `OPENID_PROVIDER_URL=https://<keycloak>/realms/<realm>/.well-known/openid-configuration`, `OPENID_REDIRECT_URI`, `OAUTH_PROVIDER_NAME=Keycloak`, `OAUTH_SCOPES=openid email profile`, `ENABLE_OAUTH_SIGNUP=true`, `OAUTH_MERGE_ACCOUNTS_BY_EMAIL=true`, the role and group variables above, `OAUTH_AUTO_REDIRECT=true`.
- Coolify passes a service variable into the container only when the compose file lists it under `environment` (`- 'NAME=${NAME}'`). A variable added only under Environment Variables does not reach Open WebUI.
- Compose and variable changes take effect with "Restart current version" in Coolify ("Changes pending" in the header until then). The restart signs everyone out of Open WebUI once.

## Known pitfalls

| Symptom                                                                      | Cause                                                                                                                                                                                                                                                                                                                                                      | Fix                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deployment fails with `variable POSTGRES_PASSWORD is missing a value`        | The compose file requires it (`${POSTGRES_PASSWORD:?…}`)                                                                                                                                                                                                                                                                                                   | Set it in the environment of the stack                                                                                                                                                                    |
| Traefik answers 503 and `TRAEFIK DEFAULT CERT`; a container keeps restarting | The API stops on invalid configuration, e.g. `APP_STAGE=prod`                                                                                                                                                                                                                                                                                              | Read the API log for `Invalid configuration`, fix the variable, redeploy                                                                                                                                  |
| Login works but "no workspace"                                               | No group mapping                                                                                                                                                                                                                                                                                                                                           | See First start                                                                                                                                                                                           |
| Keycloak shows "Invalid parameter: redirect_uri"                             | Callback URL not registered                                                                                                                                                                                                                                                                                                                                | Add `<PUBLIC_URL>/api/auth/callback/keycloak`                                                                                                                                                             |
| Search returns poor results after changing the embedding model               | Vector dimension and model are fixed at the first migration                                                                                                                                                                                                                                                                                                | Keep the model, or re-index into a new column/table                                                                                                                                                       |
| CPU at 100 % on the host during every deployment                             | The build runs on the production host and builds five images at once: `api`, `worker` and `mcp` each run a full `pnpm install` of the monorepo plus esbuild; `web` copies the whole repo before `pnpm install`, so its install layer is never cached; `postgres` compiles pgvector and pg_textsearch from source whenever `--pull` brings a new base image | Build images in CI and let Coolify pull them; or share one build stage for the three Node apps; copy only manifests before `pnpm install` in `web.Dockerfile`; push the Postgres image to a registry once |

## Moving the platform storage

Example: from Hetzner Object Storage to SeaweedFS in the stack. The API copies before it serves; its health check allows 600 s for that (`start_period`).

1. Generate new keys for the target (letters and digits only, e.g. `openssl rand -hex 20`).
2. Set the old values as `S3_MIGRATE_FROM_ENDPOINT`, `…_REGION`, `…_BUCKET`, `…_PREFIX`, `…_ACCESS_KEY`, `…_SECRET_KEY`, `…_FORCE_PATH_STYLE`.
3. Set the new `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_FORCE_PATH_STYLE`, `S3_CREATE_BUCKET=true`; keep `S3_PREFIX`, so stored keys stay valid.
4. Deploy. The API logs `storage.migrate.start`, `storage.migrate.progress` every 200 objects and `storage.migrate.done` with `copied`, `skipped`, `bytes`, `seconds`.
5. Check a wiki page with an image, then remove the `S3_MIGRATE_FROM_*` variables. The old bucket is never changed; delete it by hand once the new storage has a backup.

A failed copy stops the API (the container restarts and tries again; done objects are skipped). Writes to the old storage after the copy are not carried over, so do not use the old instance in between.

## Backups

The code has no backup tooling. Back up per tenant: the Postgres volume (RAG schema and, if used, app schema), the MySQL database if used, and the S3 prefix (wiki originals, sidecars, drafts, push uploads). The RAG index can be rebuilt from the sources; the app database, wiki originals and drafts cannot.
