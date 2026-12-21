---
title: Set up an instance
summary: Configure, start and verify a new yacRag instance with Docker Compose, from the .env file to the first source, a working search and the MCP endpoint.
tags: [yacrag, howto, setup, operations, docker]
language: en
---

# Set up an instance

This guide takes you from an empty host to an instance with a first source, a working search and a reachable MCP endpoint.

One instance serves one tenant. Every tenant gets its own stack, databases, S3 prefix and identity provider.

## Before you start

- A Linux host with Docker and Docker Compose. The worker needs about 3 GB of memory by default (`WORKER_MEM_LIMIT`), Postgres 2 GB.
- Two DNS names that point at the host, for example `kb.example.de` (web app and API) and `mcp.kb.example.de` (MCP server).
- A reverse proxy with TLS in front of the stack (Traefik, Coolify or similar). It must set `X-Forwarded-For` to the browser address.
- An S3 bucket with read, write, list and delete rights on one prefix. Without external S3, use the `s3` profile (step 3).
- An OpenAI-compatible endpoint for embeddings and, if wanted, a language model, for example a LiteLLM proxy at `litellm.example.de`. See [Connect a LiteLLM proxy](litellm.md). `staging` and `productive` instances refuse the development embedder `hash`.
- Optional for the first start: Keycloak or Entra ID. You can start with the local admin and add single sign-on later, or use [local accounts](local-accounts.md) with e-mail and password instead.
- A clone of the repository on the host.

## Steps

### 1. Copy the example configuration

```bash
git clone <repository url> yacrag
cd yacrag
cp .env.example .env
```

`.env.example` holds development values. Replace them as described below. All variables are listed in [Configuration](../kb/03-configuration.md).

### 2. Generate the secrets

```bash
openssl rand -hex 32   # POSTGRES_PASSWORD
openssl rand -hex 32   # BETTER_AUTH_SECRET
openssl rand -hex 32   # SECRETS_KEY
```

Hex values need no URL encoding in the database URLs.

- `SECRETS_KEY` encrypts connector credentials. Changing it later makes stored credentials unreadable. Keep it safe.
- `ADMIN_PASSWORD` needs at least 16 characters and must not be a placeholder such as `changeme`, `password`, `secret` or `admin`.

### 3. Fill in `.env`

Minimal production configuration with the bundled Postgres:

```bash
APP_STAGE=productive
INSTANCE_NAME=Rag

# Bundled Postgres (service "postgres" in docker-compose.yml)
POSTGRES_PASSWORD=<random hex>
RAG_DATABASE_URL=postgres://kb:<POSTGRES_PASSWORD>@postgres:5432/kb?schema=tenant_main
APP_DATABASE_URL=postgres://kb:<POSTGRES_PASSWORD>@postgres:5432/kb?schema=tenant_main_app

# S3
S3_ENDPOINT=https://<s3 endpoint>     # empty for AWS
S3_REGION=us-east-1
S3_BUCKET=<bucket>
S3_PREFIX=kb_prod                     # one prefix per tenant and stage
S3_ACCESS_KEY=<access key>
S3_SECRET_KEY=<secret key>

# Public addresses
PUBLIC_URL=https://kb.example.de
API_PUBLIC_URL=https://kb.example.de  # same as PUBLIC_URL: the web app forwards /api
MCP_PUBLIC_URL=https://mcp.kb.example.de

# Sessions, secrets, local admin
BETTER_AUTH_SECRET=<random hex>
SECRETS_KEY=<random hex>
ADMIN_USER=admin
ADMIN_PASSWORD=<at least 16 characters>

# AI (see litellm.md)
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=https://litellm.example.de/v1
LLM_API_KEY=<virtual key>
LLM_MODEL=<chat model>
EMBEDDING_PROVIDER=openai-compatible
EMBEDDING_BASE_URL=https://litellm.example.de/v1
EMBEDDING_API_KEY=<virtual key>
EMBEDDING_MODEL=<embedding model>
EMBEDDING_DIMENSIONS=1536

# First start: default workspace and optional group mappings
DEFAULT_WORKSPACE=Allgemein
# DEFAULT_WORKSPACE_GROUP=<IdP group>
# DEFAULT_WORKSPACE_ADMIN_GROUP=<IdP group>
# TENANT_ADMIN_GROUP=<IdP group>
```

The process does not start without these:

| Variable                                      | Rule                                                                                                                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RAG_DATABASE_URL`, `APP_DATABASE_URL`        | Set. The app database may be the same Postgres (another schema) or MySQL 9 (`mysql://…`, profile `mysql`). The dialect cannot be switched later. |
| `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Set                                                                                                                                              |
| `BETTER_AUTH_SECRET`, `SECRETS_KEY`           | At least 32 characters                                                                                                                           |
| `POSTGRES_PASSWORD`                           | Set (required by `docker-compose.yml`)                                                                                                           |
| A login                                       | `AUTH_PROVIDER` (`keycloak` or `entra`) or `ADMIN_USER` and `ADMIN_PASSWORD`                                                                     |
| `APP_STAGE`                                   | `dev`, `test`, `staging` or `productive`; any other value stops the API                                                                          |
| `EMBEDDING_PROVIDER`                          | Not `hash` on `staging` and `productive`                                                                                                         |

Decide these before the first start, because they are hard to change later:

- `EMBEDDING_DIMENSIONS` is fixed at the first migration. It must match the output size of `EMBEDDING_MODEL`. A later change stops the start.
- `S3_PREFIX` keeps tenants and stages apart in a shared bucket.
- The app database dialect (Postgres or MySQL).

Without external S3, run SeaweedFS in the stack and set:

```bash
S3_ENDPOINT=http://s3:8333
S3_FORCE_PATH_STYLE=true
S3_CREATE_BUCKET=true
S3_BUCKET=<bucket name of your choice>
```

Then start with `--profile s3` in step 4. Its data lives in the volume `s3data` on this host only: back it up.

### 4. Start the stack

```bash
docker compose up -d --build                   # Postgres as app database
# docker compose --profile s3 up -d --build    # with S3 in the stack
# docker compose --profile mysql up -d --build # with MySQL as app database
```

Start order: `postgres` → `api` (runs the migrations and the first-start seed) → `worker`, `mcp`, `web`.

Watch the API start:

```bash
docker compose ps
docker compose logs -f api
```

Expect `migrate.done`, `seed.workspace` and `api.started`. A configuration error stops the API with `Invalid configuration:` followed by every problem.

### 5. Connect the reverse proxy

The compose file publishes `web` and `mcp` on `127.0.0.1` only:

| Public address              | Target                        |
| --------------------------- | ----------------------------- |
| `https://kb.example.de`     | `web:3010` (`127.0.0.1:3010`) |
| `https://mcp.kb.example.de` | `mcp:3012` (`127.0.0.1:3012`) |

The API needs no domain of its own: the web app forwards `/api/*` to it. The compose file sets `TRUSTED_PROXY_HOPS=1` for one proxy in front of `web`. Set `0` only if `web` is exposed without a proxy (`WEB_BIND`).

### 6. Log in for the first time

1. Open `https://kb.example.de`.
2. Open "Admin password" on the login page and sign in with `ADMIN_USER` and `ADMIN_PASSWORD`.
3. The local admin is a super admin: every workspace, every function. Use it for setup and IdP outages only.
4. The API created the workspace `DEFAULT_WORKSPACE` ("Allgemein") at the first start.

Then set up single sign-on with [Keycloak](keycloak-sso.md) or [Entra ID](entra-sso.md) and map IdP groups to workspaces and roles under Administration → Users → Groups. Map one group to the tenant role "Tenant admin" so that people from the IdP can administer the instance. Without a mapping, IdP users can log in but see no workspace (deny by default).

Alternatives:

- No identity provider: switch on [local accounts](local-accounts.md) and invite people by e-mail.
- Set `DEFAULT_WORKSPACE_GROUP`, `DEFAULT_WORKSPACE_ADMIN_GROUP` and `TENANT_ADMIN_GROUP` before the first start. The seed creates the mappings, but only while the instance has no workspace.
- Set `SUPERADMIN_EMAILS` to give named people the super admin role. Only addresses the IdP marks as verified count; local accounts are verified by their invitation link.

### 7. Connect a first source

1. Administration → Sources → "Add source".
2. Work through the steps Type, Connection, Scope, Workspace & permissions, Chunking, Schedule. A public website is a simple first source: type "Website", the start URL, mode `sitemap` or `crawl`.
3. Click "Test connection".
4. Choose the workspace and tick "I confirm that all members may read this content." Every member of the workspace can read every document of the source.
5. Leave chunking on "Automatic". See [Choose and change chunking](chunking.md).
6. Choose the interval (default 15 minutes; a website rarely needs more than daily). Save. The first sync starts unless you add the source as paused.
7. Follow the run under Administration → Sources → "Sync history & errors".

For a quick test without a source system, use "Upload documents" on the Sources page. Files go into the built-in source "Uploads" of the workspace (up to 25 MB per file).

Source types and their settings: [Connectors](../kb/06-connectors.md).

### 8. Check the search

1. Open Search and enter a word that occurs in the new source.
2. Click a hit. The dialog shows the chunk and its scores: vector rank and similarity, BM25 rank and score.
3. Open Chat and ask a question the source answers. The answer cites its sources as `[1]`, `[2]`. Click a badge to see the passage.

Without a language model (`LLM_PROVIDER=none`) the chat answers with the best passages instead of a generated text.

### 9. Check the MCP endpoint

1. Sign in through the IdP (personal MCP keys are not available to the local admin).
2. Open "My access & MCP" in the sidebar. It shows the server URL `https://mcp.kb.example.de/mcp` and step-by-step guides for AI clients.
3. Create a personal MCP key (`kb_pk_…`). It is shown once.
4. Connect a client, for example Claude Code:

   ```bash
   claude mcp add --transport http knowledge https://mcp.kb.example.de/mcp --header "Authorization: Bearer <personal key>"
   ```

5. Ask the client something the source answers. It should call the tool `search`.

For integrations without a person, a tenant admin creates a service key under Administration → API with the scopes `mcp` and `search:read`. Details: [MCP server](../kb/12-mcp.md).

## Local development

```bash
pnpm install
pnpm db:up                 # Postgres (5433), S3 (8333), Keycloak (8180)
cp .env.example .env       # dev values match docker-compose.dev.yml
pnpm dev                   # web, api, worker, mcp in watch mode
```

Open `http://localhost:3010`. Local admin `admin` with the password from `.env`; Keycloak users `alice`/`alice` and `bob`/`bob` in the dev realm `kb`. Development uses `EMBEDDING_PROVIDER=hash` and `LLM_PROVIDER=none`. Details: [Development](../kb/17-development.md).

## Production with Coolify

1. Create a "Docker Compose" application from the repository: build pack `dockercompose`, compose file `/docker-compose.yml`.
2. Set the domains per compose service: `web` → `https://kb.example.de:3010`, `mcp` → `https://mcp.kb.example.de:3012`. `api` needs none.
3. Enter the environment variables in Coolify. Coolify writes them into `.env`, which the app containers read.
4. For S3 in the stack set `COMPOSE_PROFILES=s3`, because Coolify cannot pass `--profile`.
5. Turn on "Include Source Commit in Build" so the image knows its commit (`GET /api/build`).
6. Deploy. Environment changes take effect only with the next deployment.

Details: [Operations](../kb/16-operations.md).

## Check

| Check                                   | Expected                                               |
| --------------------------------------- | ------------------------------------------------------ |
| `curl https://kb.example.de/api/health` | `200 {"ok":true,"rag":"fulfilled","app":"fulfilled"}`  |
| `curl https://mcp.kb.example.de/health` | `200 {"ok":true}`                                      |
| `curl -i https://mcp.kb.example.de/mcp` | `401` without a key (expected)                         |
| `curl https://kb.example.de/api/build`  | Version and commit                                     |
| `docker compose ps`                     | Every service `healthy`                                |
| Administration → Sources                | The first source with status `ok` and a document count |
| Search and chat                         | Hits and an answer with `[n]` citations                |

## Troubleshooting

| Symptom                                                              | Cause                                           | Fix                                                                      |
| -------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------ |
| `variable POSTGRES_PASSWORD is missing a value`                      | The compose file requires it                    | Set `POSTGRES_PASSWORD`                                                  |
| API keeps restarting; proxy answers 503                              | Invalid configuration, e.g. `APP_STAGE=prod`    | Read `docker compose logs api` for `Invalid configuration`, fix, restart |
| `EMBEDDING_PROVIDER=hash is for development only`                    | `hash` on `staging` or `productive`             | Configure a real embedding model                                         |
| API refuses to start after changing `EMBEDDING_DIMENSIONS`           | The dimension is fixed at the first migration   | Restore the old value, or set up a new schema and index again            |
| Documents fail with `Embedding model returned N dimensions`          | `EMBEDDING_DIMENSIONS` does not match the model | Use the model's real output size (before the first start)                |
| IdP login works, but "Your account is not assigned to any workspace" | No group mapping for the user's groups          | Add a mapping under Administration → Users → Groups                      |
| "My access & MCP" says the MCP address is not configured             | `MCP_PUBLIC_URL` missing for `web`              | Set `MCP_PUBLIC_URL` and redeploy                                        |
| Local admin login answers `429 throttled`                            | 10 failed attempts in 15 minutes                | Wait; check `TRUSTED_PROXY_HOPS` if all users share one counter          |
| Source stays `unreachable`                                           | Address, credentials or network                 | Open the source, "Test connection", read the processing log              |

## See also

- [Set up the database](db.md)
- [Overview](../kb/01-overview.md)
- [Configuration](../kb/03-configuration.md)
- [Connectors](../kb/06-connectors.md)
- [Auth and permissions](../kb/10-auth-and-permissions.md)
- [MCP server](../kb/12-mcp.md)
- [Operations](../kb/16-operations.md)
- [Development](../kb/17-development.md)
