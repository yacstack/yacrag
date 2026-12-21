<div align="center">

<img src="apps/web/public/favicon.svg" alt="yacRag" width="160">

# yacRag

Your organisation's knowledge, searchable for people and AI assistants

**[Setup](docs/howtos/setup.md)** · [Features](#tldr) · [Walkthrough](docs/howtos/walkthrough.md) · [Docs](docs/kb/README.md) · [Concepts](#concepts) · [Operations](#operations) · [Roadmap](#roadmap) · [Commercial use](https://efec.de/products/yacrag)

<img src="yacrag-hero.png" alt="yacRag: a chat answer with numbered sources" width="100%">

</div>

Sources are synced on a schedule, answers cite their sources, a built-in wiki holds what has no other home, and AI clients connect through MCP. One instance per customer.

## tl;dr

- **Search:** hybrid BM25 + vector search in Postgres, optional reranker. [Search](docs/kb/07-search.md)
- **Knowledge bases:** chat and search within a chosen set of sources.
- **Wiki:** Markdown pages with links and versions, for people and AI agents. [Wiki](docs/kb/09-wiki.md)
- **Sources:** SharePoint, BookStack, Moodle, Nextcloud/WebDAV, websites, S3, Git, folders, Obsidian, uploads, push API. [Connectors](docs/kb/06-connectors.md)
- **Ingest:** OCR, audio and video transcription, smart chunking, AI keywords. [Pipeline](docs/kb/05-ingest-pipeline.md)
- **Chat:** answers with cited sources, deep research. [Chat](docs/kb/08-chat-research-drafts.md)
- **File validation:** fake, encrypted, macro and executable files are blocked.
- **Separated workspaces:** own sources, wiki and admins per team; members only see their own. [Workspace](#workspace)
- **Single sign-on:** Entra ID or Keycloak (also Shibboleth), memberships from IdP groups. [Keycloak](docs/howtos/keycloak-sso.md), [Entra ID](docs/howtos/entra-sso.md)
- **Local accounts:** e-mail and password without an identity provider, by invitation or self-registration. [Local accounts](docs/howtos/local-accounts.md)
- **Roles:** member, workspace admin, tenant admin, super admin; audit log of every write. [Roles](docs/kb/10-auth-and-permissions.md#roles)
- **MCP server:** for Claude, ChatGPT, Copilot, VS Code and Open WebUI. [MCP](docs/kb/12-mcp.md)
- **API:** REST and push API with scoped service keys. [REST API](docs/kb/11-rest-api.md)
- **Models:** OpenAI or any compatible endpoint, e.g. LiteLLM. [LiteLLM](docs/howtos/litellm.md)
- **Interface:** German and English, light and dark, own name and colours.
- **Operations:** one instance per customer, Docker Compose. [Operations](docs/kb/16-operations.md)

## Abstract

yacRag gathers an organisation's knowledge in one place and makes it searchable for people and AI assistants. Sources such as SharePoint, BookStack, Moodle, Nextcloud and other WebDAV servers, websites, S3 buckets, folders, Git repositories and Obsidian vaults are synced on a schedule. Their documents are split into chunks, tagged and indexed for hybrid search (BM25 plus vectors) in Postgres. Users search, chat with answers that cite their sources, and write their own pages in a built-in wiki. External AI clients (Claude, ChatGPT, Copilot) use the same knowledge through an MCP server, and other systems can push documents in through an API. Access is controlled by workspaces, whose members come from groups in the company's identity provider (Entra ID or Keycloak) or from invitations. Each customer gets its own instance with its own databases, storage and login, so customer data is never mixed.

- Technical documentation (architecture, data model, connectors, search, MCP, operations): [docs/kb/](docs/kb/README.md)
- How-tos (setup, walkthrough of every screen, SSO, databases, Open WebUI, Claude and Codex, LiteLLM, RAG tuning): [docs/howtos/](docs/howtos/README.md)
- API reference of the running instance: `/api/docs` (OpenAPI at `/api/openapi.json`)

## Development

Prerequisites: Node ≥ 22, pnpm 10, Docker.

```bash
pnpm install
pnpm db:up                 # Postgres (5433), S3 (8333), Keycloak (8180); with MySQL (3309): pnpm db:up:mysql
cp .env.example .env       # dev values match docker-compose.dev.yml
pnpm dev                   # web, api, worker, mcp in watch mode
```

Then open http://localhost:3010.

- **Local admin:** user `admin`, password from `ADMIN_PASSWORD` (dev: `dev-local-admin-password`). Under "Admin password" („Admin-Passwort“) on the login page.
- **Keycloak (dev realm `kb`):** users `alice`/`alice` and `bob`/`bob`, groups `kb-allgemein`, `kb-allgemein-admins`, `kb-vertrieb`, `kb-mandanten-admins`. Admin console http://localhost:8180 with `admin`/`admin`. IdP users only see workspaces after a group mapping (Administration → Users → Groups, „Verwaltung → Benutzer → Gruppen“).
- The OIDC callback goes through the web proxy (`API_PUBLIC_URL=http://localhost:3010`). Without the web app running: `API_PUBLIC_URL=http://localhost:3011`.
- **Embeddings:** dev uses `EMBEDDING_PROVIDER=hash` (no model, for development only). For real results set `openai` or `openai-compatible` with `EMBEDDING_*`. The vector dimension is fixed after the first migration.
- **LLM:** without `LLM_PROVIDER` the chat answers extractively from the sources.

### Tests

```bash
pnpm typecheck
pnpm test                  # needs pnpm db:up:mysql (app DB tests run against Postgres and MySQL)
ADMIN_PASSWORD=dev-local-admin-password scripts/smoke.sh   # end-to-end against a running API and worker
```

## Concepts

```mermaid
flowchart LR
  Src[Sources<br/>SharePoint, BookStack, Moodle,<br/>Nextcloud/WebDAV, websites, S3,<br/>Git, folders, Obsidian, sync agent] -->|sync| Ingest
  Up[Uploads<br/>Push API] --> Ingest
  Wiki[Wiki] -->|on save| Ingest
  Ingest[Ingest<br/>validate, extract, OCR,<br/>transcribe, chunk,<br/>embed, AI keywords] --> Index[(Index<br/>per workspace<br/>BM25 + vectors)]
  Index --> KB[Knowledge bases<br/>optional filter]
  KB --> Search[Search<br/>hybrid, reranker]
  KB --> Chat[Chat<br/>cited sources,<br/>deep research]
  KB --> MCP[MCP server<br/>REST API]
```

### Instance (tenant)

One instance serves exactly one customer. It has its own RAG database, app database, S3 bucket or prefix and identity provider. There is no tenant ID in the code: separation comes from running a separate stack per customer.

### Workspace

A workspace is a team area inside an instance and the only unit of access. Every member can read everything in it: all sources assigned to it, its wiki spaces and its documents. Access isn't granted per document, and permissions from the source systems aren't carried over. When an admin assigns a source to a workspace, they confirm that all members may read its content.

Membership is not maintained in yacRag. A **group mapping** (Administration → Users → Groups) links an IdP group to a workspace and a role. The **group sync** compares memberships with Entra ID or Keycloak every 15 minutes, so removing someone from a group takes effect without a new login. Users without a matching group get no workspace (deny by default).

| Role            | Can                                                                                                                                                                                                                                             |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Member          | Search, chat, use MCP, read and write wiki pages                                                                                                                                                                                                |
| Workspace admin | Plus connect external sources (public addresses only, see [Sources of workspace admins](#sources-of-workspace-admins)), assign sources, manage wiki spaces, correct tags, start syncs and re-indexing, create service keys for their workspaces |
| Tenant admin    | Plus server folders, sources in the internal network, the platform's S3 keys, workspaces, group mappings, skills, all service keys, view the audit log                                                                                          |
| Super admin     | Everything in every workspace; only the local admin (`ADMIN_USER`), for first setup and IdP outages                                                                                                                                             |

### Source (connector)

A source connects one external system: SharePoint/OneDrive, BookStack, Moodle (experimental), WebDAV (experimental), a website, an S3 bucket, a server folder, a Git repository or the sync agent. An admin creates it under Administration → Sources with its settings, credentials (stored encrypted with `SECRETS_KEY`), schedule and chunking strategy, and assigns it to one or more workspaces. Every connector implements the same interface (`listChanges`, `fetchDocument`), so the core has no source-specific logic.

Three sources are created automatically for each workspace: `wiki-<workspace>` for wiki pages, `api-<workspace>` for documents from the push API and `upload-<workspace>` for files uploaded on the media page.

### Sync

A sync fetches what changed in a source since the last run and updates the index. The worker runs it as a pg-boss job:

- **Schedule:** every 15 minutes by default, adjustable per source (interval or cron). Admins can also start a run or a full resync by hand.
- **Delta:** a cursor per source (in `sync_state`) remembers where the last run stopped; a restart continues from there. Documents whose hash hasn't changed are not embedded again.
- **One run at a time:** a Postgres advisory lock stops parallel runs of the same source. A scheduled run that finds the previous one still active is skipped and marked as such; a run that hangs is cancelled after 2 hours.
- **Unreachable is not deleted:** if a source can't be reached (bucket gone, agent offline, token expired), nothing is removed from the index. The source shows `unreachable` or `reauth_required` instead. Documents are deleted only when the source itself reports a deletion.
- **Monitoring:** Administration → Sync shows each run with duration, new, changed and deleted documents, errors and skipped runs. Failed documents end up in the processing log after retries.

The wiki doesn't wait for a schedule: saving a page queues its ingest job immediately.

### Ingest and documents

Each new or changed document goes through the same pipeline: extract text, run OCR for images and scans, set the standard attributes, split into chunks, create embeddings and assign keywords. The chunking strategy (`auto`, `structure`, `page`, `table`, `hierarchical` and others) can be chosen per instance, source, path pattern or document; `auto` picks one by file type. Every chunk keeps its position (heading path, page, slide, table range or timestamp) so answers can cite it precisely.

Images get a **sidecar**: a Markdown file next to the image in S3 with the OCR text and an optional image description. The sidecar is indexed, and citations open the image.

### Search and chat

Search combines BM25 and vector hits in a single SQL query, filtered to the user's workspaces and to attributes or tags, and merges them with Reciprocal Rank Fusion. The chat sends the best chunks to the LLM and answers with sources; if nothing relevant is found, it says so instead of guessing. Without an LLM configured, the chat answers extractively from the sources.

Documents the AI writes in a chat are **drafts**: private Markdown documents shown next to the chat, until the user moves them into the wiki.

### Wiki

The built-in wiki is for knowledge that has no other source, and a place where people and AI agents can write. It doesn't replace BookStack or Confluence; those stay sources.

- **Structure:** space → folder → page. Each space belongs to exactly one workspace. Pages link to each other with `[[Wikilinks]]`, and backlinks are shown.
- **Storage:** pages are Markdown files with frontmatter in S3, which holds the original. The app database keeps versions and structure, the RAG database the search index.
- **Versions:** every save creates a version with author and time; older versions can be viewed and restored, including deleted pages.
- **Rights:** all workspace members read and write pages; only workspace admins create, rename and delete spaces.
- **Access:** web UI, REST API (`/api/docs`) and MCP tools (`wiki_*`). Writes need `If-Match` with the current version; a conflict returns `412` rather than overwriting silently.

### Keywords and attributes

Tags are free keywords. At import the AI assigns up to 5 main topics per document and reuses keywords already in use; tags from the source (SharePoint metadata, Obsidian frontmatter, BookStack tags) are kept as they are. The AI also picks the document type from the instance list. Admins see the most frequent keywords as keyword areas, and every source shows its keywords. Manual tag corrections survive re-tagging.

Every document also carries the same **standard attributes** (title, language, file type, author, dates and more), whatever its source. They are used for filtering and shown with citations.

### Keys and integrations

- **Personal MCP key** (`kb_pk_…`, under "My access"): connects a user's own AI client with that user's rights.
- **Service key** (`kb_sk_…`, Administration → API): for integrations without a user. Bound to one, several or all workspaces, with scopes `search:read`, `wiki:read`, `wiki:write`, `ingest:write` and `mcp`. Valid for at most 365 days, stored only as a hash, never valid for the web UI or admin routes.
- **Push API:** other systems push files into a workspace with a service key (`ingest:write`); see [Integrations](#integrations).
- **Sync agent:** a small CLI on the user's computer that pushes a local folder or Obsidian vault into a source of type "Sync agent"; see [Sync agent](#sync-agent).

Every write action (UI, API, MCP, service key) is recorded in the audit log with who made it.

## Search tuning

### Hybrid search

Every search builds two ranked lists of chunks:

- **Meaning (vectors):** chunks whose embedding is close to the question's. This finds "holiday request" for "Urlaub beantragen" and other paraphrases.
- **Wording (BM25):** chunks that contain the words of the question. This finds rare terms, product names, error codes and IDs that embeddings blur.

Reciprocal Rank Fusion merges the two lists into one. It looks only at each chunk's rank in each list, never at the raw scores:

```
points = vector weight / (k + rank in vector list) + keyword weight / (k + rank in BM25 list)
```

A chunk found high up in both lists wins. A chunk found in only one list can still rank well if it is near the top there.

Tenant admins set these values under **Administration → Settings → Hybrid search**. They apply to search, chat, research and MCP.

| Value                | Default | What it does                                                                                     | Raise it when …                                      |
| -------------------- | ------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| Weight of meaning    | 1       | How much the vector list counts; 0 switches it off                                               | questions are phrased differently from the documents |
| Weight of wording    | 1       | How much the BM25 list counts; 0 switches it off                                                 | people search for exact terms, names or numbers      |
| RRF constant k       | 60      | Small k: rank 1 counts far more than rank 10. Large k: ranks count more evenly                   | results jump around too much for small differences   |
| Candidates per list  | 40      | How many hits each list fetches before merging (at least as many as shown)                       | good documents are missing further down              |
| Guaranteed top ranks | 2       | The first ranks of each list always make the result, even if they are absent from the other list | a clear exact match gets lost                        |
| Minimum similarity   | 0       | Vector hits less similar than this are dropped (the chat always uses at least 0.30)              | weak, unrelated hits show up                         |

**Try values before saving them.** On the search page, admins open **Fine-tuning** next to the search button. Moving a slider runs the search again with the new values, for that person only. Each hit then shows how its rank moved against the current default: ▲ moved up, ▼ moved down, "new" was not in the default result. The hit count line shows how many default hits dropped out. Clicking a hit shows its points from each list. When the results look better, tenant admins click **Save as default**.

Integrations can pass the same values for a single request: `POST /api/search` with `"hybrid": { "keywordWeight": 2, "rrfK": 20 }`. Details: [docs/kb/07-search.md](docs/kb/07-search.md).

### Reranker

The hybrid search scores the question and each chunk separately and then merges ranks. A **reranker** (cross-encoder) reads the question and a chunk **together** and gives the pair a relevance from 0 to 1. It can tell a chunk that is _about_ a topic from one that mentions it in passing.

It is optional and off by default. With a reranker configured, each search:

1. fetches 3 × the needed hits from the hybrid search (at least 30, at most 100),
2. sends them with the question to `POST {RERANK_BASE_URL}/rerank` (Cohere format, as LiteLLM, Infinity, vLLM and Jina offer it),
3. keeps the best hits in the reranker's order and drops those below `RERANK_MIN_SCORE`,
4. keeps the hybrid order if the call fails (log `search.rerank_failed`).

This applies to search, chat, research, REST and MCP. It matters most in the chat, which passes only the best 8 hits per search to the model. A reranker only reorders candidates: it does not find documents the hybrid search missed. Each search takes a little longer.

**Run one locally** with [Infinity](https://github.com/michaelfeil/infinity) and a multilingual model:

```bash
docker run -d --name reranker -p 7997:7997 \
  -v infinity-cache:/app/.cache \
  michaelf34/infinity:latest v2 \
  --model-id BAAI/bge-reranker-v2-m3 --port 7997
```

Docker on macOS has no GPU access, so the model runs on the CPU and is noticeably slower there.

**Configure it** in `.env` and restart api, mcp and worker:

```env
RERANK_PROVIDER=http
RERANK_BASE_URL=http://localhost:7997   # from a container: http://host.docker.internal:7997
RERANK_MODEL=BAAI/bge-reranker-v2-m3
RERANK_MIN_SCORE=0                      # raise later, e.g. 0.1, once you have seen real scores
```

`RERANK_BASE_URL` and `RERANK_API_KEY` default to `LLM_BASE_URL` and `LLM_API_KEY`. Behind a LiteLLM proxy, add the rerank model there and set only `RERANK_PROVIDER` and `RERANK_MODEL`.

**Check the effect.** In the search lab (`/search-lab`), "Reranker" turns it on or off per column. On the search page, clicking a hit shows its rerank score; use these scores to choose `RERANK_MIN_SCORE`. To measure, run `YACRAG_URL=<url> YACRAG_KEY=<key> pnpm eval eval/questions.json` with and without the reranker and keep it only if hit@1 or MRR clearly rise. Details: [docs/howtos/rag.md](docs/howtos/rag.md).

## Structure

| App               | Port | Purpose                                                                          |
| ----------------- | ---- | -------------------------------------------------------------------------------- |
| `apps/web`        | 3010 | UI (TanStack Start); proxies `/api/*` to the API                                 |
| `apps/api`        | 3011 | REST, login, chat streaming, wiki, push API, administration; runs the migrations |
| `apps/worker`     | –    | pg-boss: syncs, ingest, group sync, cleanup, retention, tasks                    |
| `apps/mcp`        | 3012 | MCP server (spec 2026-07-28, Streamable HTTP, `/mcp`)                            |
| `apps/sync-agent` | –    | CLI `yacrag-agent` for local folders and Obsidian                                |

Databases: RAG and jobs always in Postgres 18 with pgvector and pg_textsearch; app data in Postgres 18 or MySQL ≥ 9, selected via `APP_DATABASE_URL`. Files (wiki, drafts, push and agent uploads, source copies) in S3, see [S3 storage](#s3-storage).

## Operations

One tenant = one stack (Decision F). All tenants use the same images.

```bash
cp .env.example .env       # enter the tenant's values, secrets via: openssl rand -hex 32
docker compose up -d --build
```

- `docker-compose.yml` starts Postgres (with pgvector and pg_textsearch), API, worker, MCP and web. IdP and S3 are external; for an installation without S3 there is the `s3` profile (SeaweedFS, then replace `docker/s3/s3.json` with your own credentials), for MySQL as app database the `mysql` profile.
- Individual images: `docker build -f docker/app.Dockerfile --build-arg APP=api .` (`api`, `worker`, `mcp`), `docker build -f docker/web.Dockerfile .`.
- The API migrates on startup (RAG first, then app). Worker and MCP wait for the API.
- **First start:** while there is no workspace, the API creates `DEFAULT_WORKSPACE` (default „Allgemein“, empty = off) and maps `DEFAULT_WORKSPACE_GROUP` (member), `DEFAULT_WORKSPACE_ADMIN_GROUP` (workspace admin) and `TENANT_ADMIN_GROUP` (tenant admin). Without these groups nobody sees the workspace until a mapping exists.
- Behind a reverse proxy: set `PUBLIC_URL` and `API_PUBLIC_URL` to the same public address (the web app proxies `/api`), `MCP_PUBLIC_URL` to the MCP address. The proxy must append `X-Forwarded-For` (login rate limiting).
- Keycloak: client for the web app (Authorization Code + PKCE, redirect `<PUBLIC_URL>/api/auth/callback/keycloak`, group mapper `groups`, audience mapper for its own client ID), service account client for group sync with `view-users` and `query-groups`, public client with device flow for the sync agent. AI clients need no client of their own (see MCP). Template: `docker/keycloak/realm-kb.json`.
- Entra ID: app registration with redirect `<PUBLIC_URL>/api/auth/callback/microsoft-entra-id`, groups claim, Graph application permission `GroupMember.Read.All` for group sync.

### Sources of workspace admins

Workspace admins connect external sources of their workspaces themselves (website, Git, BookStack, SharePoint, S3, sync agent; experimental types such as Moodle only super admins). The server fetches these sources, so a source must not point the server at its own network. For sources a workspace admin set up (`publicOnly`), the server therefore reaches public addresses only:

- **Blocked:** localhost, private networks, link-local and cloud metadata (169.254.x), container names such as `postgres`, all IP tricks (`127.1`, `0`, `[::ffff:127.0.0.1]`, names that resolve to 127.0.0.1), redirects into the internal network. Git only over `https://`.
- **The platform's own server** only on ports 80 and 443, i.e. what the reverse proxy serves to everyone. Other ports (management dashboards, exposed databases) are refused. Own addresses are what the hosts of `PUBLIC_URL`, `API_PUBLIC_URL` and `MCP_PUBLIC_URL` resolve to; add further addresses of the server (other IPs, IPv6, ranges) in `SOURCE_OWN_ADDRESSES`.
- **Checked twice:** when the source is saved or tested, and on every connection in the worker (the address checked is the address connected to).
- **Domain lists (optional):** the super admin can maintain allowed and blocked domains under Administration → Settings. An entry covers its subdomains; blocked domains take precedence, and a non-empty allow list lets nothing else through. The lists apply to websites, Git, BookStack, Moodle and S3 of workspace admins, on save and on every run. They never open internal addresses.
- **Tenant admins only:** server folders and the platform's S3 keys. A tenant admin who saves a source's connection lifts the rule for it (for internal systems such as an internal BookStack).

**Remaining risk.** This is a check in the application. It closes the known ways in, but a bug in it would let a workspace admin reach internal services. That is acceptable as long as workspace admins are known people of your own organisation. If workspace admins come from other organisations, add a layer outside the application:

1. **Firewall on the host:** containers may not reach private networks, nor the server's own public address except on ports 80 and 443 (Docker: rules in the `DOCKER-USER` chain).
2. **Separate fetch container** (not built yet): a container with internet access only, without database, S3 or platform secrets, that fetches these sources and delivers documents through the push API like the sync agent. Then even a bug in the check reaches nothing internal.

Details: [docs/kb/06-connectors.md](docs/kb/06-connectors.md#public-addresses-only-publiconly).

### Moodle

The Moodle connector is **experimental**: only super admins see and set it up. It reads courses through the Moodle REST web services with the token of an own account:

- **Content:** files and folders, pages, books (one document per chapter), text fields and, if switched on, forums (one document per discussion with all posts and the authors' names). Hidden courses, sections, activities and book chapters stay out.
- **Courses:** a list of course IDs, a list of category IDs, or neither: then every course the account is enrolled in.
- **Rights:** every member of the source's workspaces reads everything the account sees; Moodle enrolments are not taken over. Set up one source per audience (course or category filter → workspace).
- **Token:** sent only in the POST body and to file addresses on the Moodle host itself, never shown in error messages. An invalid token sets the source to `reauth_required`; nothing is deleted.

Setup in Moodle (site administration):

1. Advanced features → enable web services; Server → Web services → Manage protocols → enable **REST**.
2. Create an own account (e.g. `kb-sync`) that can read the wanted courses, e.g. enrolled as non-editing teacher or with a role on the category, and give it the capability `webservice/rest:use`.
3. Server → Web services → External services: add a service with **Download files** on, authorise the account and add these functions:
   - `core_webservice_get_site_info`, `core_course_get_contents`
   - `core_enrol_get_users_courses` (no course filter) or `core_course_get_courses_by_field` (with course or category IDs)
   - for forums: `mod_forum_get_forums_by_courses`, `mod_forum_get_forum_discussions`, `mod_forum_get_discussion_posts`
4. Server → Web services → Manage tokens: create a token for the account and this service.

Then in yacRag: Administration → Sources → Add source → Moodle, enter the Moodle address and the token, and click "Test connection". The test names functions missing from the external service. Details: [docs/kb/06-connectors.md](docs/kb/06-connectors.md#moodle).

### S3 storage

Every instance needs one S3 bucket (AWS, Hetzner Object Storage, MinIO, SeaweedFS …). Several instances may share a bucket as long as each has its own `S3_PREFIX`.

| Variable                         | Meaning                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------- |
| `S3_ENDPOINT`                    | Empty for AWS, else the endpoint URL (e.g. `https://fsn1.your-objectstorage.com`)      |
| `S3_REGION`                      | Default `us-east-1`                                                                    |
| `S3_BUCKET`                      | Bucket name                                                                            |
| `S3_PREFIX`                      | Folder of this instance; one per tenant and stage, so dev and prod never share objects |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Credentials with read, write, list and delete on the prefix                            |
| `S3_FORCE_PATH_STYLE`            | `true` for MinIO and SeaweedFS                                                         |
| `S3_CREATE_BUCKET`               | Create the bucket at start if it is missing (always on in `dev` and `test`)            |

What the platform stores under the prefix:

| Prefix                 | Content                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `wiki/`                | Wiki pages (one Markdown file per version) and uploaded files                                                                              |
| `drafts/`              | AI drafts from the chat, deleted after `DRAFT_DAYS`                                                                                        |
| `api/<workspace>/`     | Files from the push API                                                                                                                    |
| `uploads/<workspace>/` | Files uploaded on the media page                                                                                                           |
| `agent/<source>/`      | Uploads from the sync agent                                                                                                                |
| `copies/<source>/`     | Originals of sources with „Kopie im System speichern“ (`keepCopy`); they follow the source and are deleted when the option is switched off |

Image sidecars of an S3 _source_ are written next to the image in that source's bucket, not under the prefix. An S3 source can use the platform's credentials instead of its own (`platformCredentials`); the platform bucket itself cannot be a source.

The index can be rebuilt from the sources; wiki, drafts and uploads cannot. Back up the prefix together with the databases.

**Moving the storage:** set `S3_MIGRATE_FROM_*` (endpoint, region, bucket, prefix, keys, path style) to the old storage and restart the API. It copies every object to the new storage before it serves and only reads the old one. Remove the variables once `storage.migrate.done` is logged.

**Development:** `pnpm db:up` starts SeaweedFS on `127.0.0.1:8333`; the values in `.env.example` (`kb-dev`, prefix `tenant_dev`) match it. To use an external bucket instead, replace the `S3_*` block in `.env`. If no `S3_*` values are set, API and worker stop at start with `Invalid configuration`.

## Sync agent

```bash
pnpm --filter @yacrag/sync-agent build         # dist/main.js, runs without further dependencies
node apps/sync-agent/dist/main.js login --issuer https://idp.example.de/realms/kb
node apps/sync-agent/dist/main.js sync --server https://kb.example.de --connector <id> --dir ~/Vault --watch
```

A workspace admin creates the source of type "Sync agent" („Sync-Agent“) in the administration. Instead of logging in, a service key with `ingest:write` (`--key`) also works.

## Integrations

- **Push API:** `PUT /api/push/<workspaceId>/items/<externalId>` with a service key (`ingest:write`), max. 25 MB. Details in `/api/docs`.
- **MCP:** `https://<mcp>/mcp`, protocol 2026-07-28 (`server/discover`); clients on 2025-11-25 keep working.
  - **Authentication:** personal MCP key (`kb_pk_…`, create under "My access", „Mein Zugang“) as `Authorization: Bearer` or, for clients without headers such as claude.ai and ChatGPT, in the URL `/mcp/<key>`. Alternatively a service key with scope `mcp` or an IdP access token. Guides for Claude, ChatGPT, Copilot and Open WebUI are also under "My access" („Mein Zugang“).
  - **Tools:** `search`, `get_document`, `list_tags`, `list_sources`, `wiki_*`, `research` (runs as a task if the client declares the tasks extension) plus `start_research`, `get_task`, `cancel_task` for clients without tasks.
  - **Skills:** `wissensbasis-recherche` and `schlagworte-nutzen` via the skills extension.

## UI languages

German and English, switchable under Preferences → Appearance and on the login page. Without a choice the browser language applies (German for German browsers, otherwise English). Texts live per file in `defineMessages({ de, en })` (`apps/web/src/lib/i18n.tsx`); a missing translation fails `pnpm typecheck`. Details in [docs/kb/13-web-app.md](docs/kb/13-web-app.md).

## Roadmap

Status as of December 2026.

### Available

- Sources: SharePoint/OneDrive, S3, BookStack, Moodle (experimental), WebDAV for Nextcloud, ownCloud, Sciebo and ILIAS (experimental), websites, server folders, Git, sync agent (folders, Obsidian), push API, built-in wiki
- Source operations: webhooks per source, SharePoint change notifications, sync details and cancel, document list per source, optional copy of originals in S3, S3 sources with the platform's access, source types switched off per instance
- Workspace admins connect external sources themselves, with public addresses only and allowed/denied domains; credentials stored encrypted and bound to their target
- Uploads into the built-in source „Uploads“ with folders, progress and indexing status; media page with upload
- Hybrid search (BM25 plus vectors) in Postgres, chat with citations, preview of the original in the chat, choice of the language model per chat
- Knowledge bases per workspace (sources, wiki spaces, folders, colour), default knowledge base „All content“, selectable in the chat
- Analytics of chat questions with categories and CSV export (off by default)
- Login with Entra ID or Keycloak (Shibboleth through Keycloak), logout at the IdP, workspaces from IdP groups, local accounts with e-mail and password, invitations by e-mail, workspace creators, super admins from config
- MCP server on protocol 2026-07-28 with tasks and skills, skills maintained per instance, admin runs (re-index, re-tag, full sync) with confirmation by elicitation, personal MCP keys, service keys with scopes
- Automatic keywords by AI, standard attributes
- Platform docs imported into the wiki, workspace in the URL, UI in German and English, API error messages and chat answers in the user's language
- Operations: health checks and memory limits for every container, migration of the platform storage between S3 providers

### Next: new connectors

All new connectors start as **experimental** until they have been proven in production. Only super admins see and set up experimental connectors.

| Connector    | Covers                                                            |
| ------------ | ----------------------------------------------------------------- |
| Google Drive | Shared drives of Google Workspace, Google Docs, Sheets and Slides |

### Planned: LLM keys per workspace and user

Workspaces are fully separate: a source belongs to exactly one workspace, and each workspace has its own key for the language model and embeddings provider (for example a LiteLLM virtual key).

- **Workspace key:** set by an admin (tenant admin or admin of the workspace). Everything the knowledge base does with the model in that workspace runs on it: embeddings when indexing and searching, keywords, summary, document type, OCR, rewriting questions, analytics categories, and chat answers while the user has no key of their own. Without a workspace key, `LLM_API_KEY` and `EMBEDDING_API_KEY` apply.
- **User key:** optional, one per user, set in the profile. When set, that user's chat answers run on it, in every workspace.
- **"Chat only with own key":** a switch per workspace, set by an admin. When on, a user without a key of their own cannot chat in that workspace (`403 user_key_required`). In a chat across all workspaces, the user's own key is required as soon as one of their workspaces has the switch on.

Keys are stored encrypted with `SECRETS_KEY` and never returned in plain text; the UI shows only their prefix. Members change only their own key; sources, the workspace key and the switch are changed by admins only.

Which key a chat answer uses:

1. The user's own key, if set.
2. Otherwise the workspace key, unless the workspace requires the user's own key; then the chat is refused.
3. Without a workspace key, the global key.

```mermaid
erDiagram
    users ||--o{ memberships : "member of"
    workspaces ||--o{ memberships : "has members"
    users ||--o{ user_tenant_roles : "has instance role"
    workspaces ||--o{ connectors : "owns sources (exactly one workspace)"
    workspaces ||--o{ knowledge_bases : "has"
    users ||--o{ chats : "holds"
    workspaces |o--o{ chats : "context (null = all)"
    chats ||--o{ chat_messages : "contains"

    users {
        varchar id PK
        varchar name
        varchar email
        text llm_key_enc "NEW: own user key, AES-GCM, optional"
        varchar llm_key_prefix "NEW: shown in the UI"
    }

    workspaces {
        varchar id PK
        varchar name
        text instructions
        bool analytics
        text llm_key_enc "NEW: workspace key (LLM + embeddings), AES-GCM"
        varchar llm_key_prefix "NEW: shown in the UI"
        bool require_user_key "NEW: chat only with own key"
    }

    memberships {
        varchar user_id PK, FK
        varchar workspace_id PK, FK
        varchar role "member | admin"
    }

    user_tenant_roles {
        varchar user_id PK, FK
        varchar role "tenant_admin | workspace_creator | superadmin"
    }

    connectors {
        varchar id PK
        varchar name
        varchar type
        varchar workspace_id FK "NEW: exactly one workspace"
        json workspace_ids "OLD: kept during the transition, no longer read"
        text secrets_enc
    }

    knowledge_bases {
        varchar id PK
        varchar workspace_id FK
        json source_ids
    }

    chats {
        varchar id PK
        varchar user_id FK
        varchar workspace_id FK "null = all workspaces"
        varchar model
    }

    chat_messages {
        varchar id PK
        varchar chat_id FK
        varchar model
        varchar key_source "NEW: user | workspace | global"
    }
```

### Later

- REST API as a source: read JSON endpoints of other systems with an API key (header such as `Authorization` or `X-API-Key`, key stored encrypted), mapping of ID, title, text and change date, paging
- External OCR service as an `OCR_PROVIDER` besides `vision` (e.g. a self-hosted OCR server or a cloud OCR API): text from images without a language model, and OCR for scanned PDFs without a text layer, which are skipped today
- Rotation of `SECRETS_KEY`: second key and re-encryption of all stored credentials
- Rate limit per service key (FR-IAM-15)
- MCP: progress notifications for running tasks
- Source form: hint that a new target needs new credentials
- Further sources on request, e.g. Confluence, Jira, ILIAS learning modules

## Logos and colours

|                                                                                  | File                                                                         | Use                                                                               |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| <img src="apps/web/public/yacrag-logo.svg" alt="yacRag" height="40">             | [apps/web/public/yacrag-logo.svg](apps/web/public/yacrag-logo.svg)           | yacRag with the yak, for light backgrounds: teal 500 (`#009394`), ink (`#1f2a2e`) |
| <img src="apps/web/public/yacrag-logo-dark.svg" alt="yacRag (dark)" height="40"> | [apps/web/public/yacrag-logo-dark.svg](apps/web/public/yacrag-logo-dark.svg) | yacRag with the yak, for dark backgrounds (horns and face in white)               |
| <img src="apps/web/public/favicon.svg" alt="yak" height="40">                    | [apps/web/public/favicon.svg](apps/web/public/favicon.svg)                   | The yak alone (favicon; switches to the dark variant with the system theme)       |
| <img src="apps/web/public/yacstack-logo.svg" alt="yacStack" height="40">         | [apps/web/public/yacstack-logo.svg](apps/web/public/yacstack-logo.svg)       | yacStack, teal 500 (`#009394`)                                                    |

All files are served by the web app (`/yacrag-logo.svg`, `/yacrag-logo-dark.svg`, `/yacstack-logo.svg`, `/favicon.svg`). In the app the yak is drawn by `apps/web/src/components/logo.tsx`: its fur takes the accent colour, so instance and knowledge-base branding recolour it. The colour palette (golden ratio from the logo teal, with coral and amber accents) is in [apps/web/src/palette.css](apps/web/src/palette.css) as CSS variables `--yr-<colour>-<step>`. The wordmark font is LINE Seed JP, self-hosted through `@fontsource/line-seed-jp`.

## License

Source-available under the [yacRag License](LICENSE) by efec AG. It is modelled on the [Sustainable Use License](https://docs.n8n.io/sustainable-use-license/) that n8n has used since 2022, with these additions: an explicit list of uses that need a commercial license, a rule for service providers, a rule for processing customer data, a ban on renaming and rebranding, and a governing-law clause.

- **Free:** use inside your own organization (companies, public bodies, universities, nonprofits), personal use, study and research. An instance may carry its own name as long as "yacRag" and the attribution notices stay visible.
- **Public universities:** free for all of their tasks, including their projects (research, teaching, transfer, third-party funded) and operation in university data centres for one or more public universities (section 4e).
- **Commercial license required:** hosting or SaaS for others, resale, embedding in a paid product, processing customers' data as a paid service, white label. Licenses and offers: [efec.de/products/yacrag](https://efec.de/products/yacrag). Details in [LICENSE-COMMERCIAL.md](LICENSE-COMMERCIAL.md), including an FAQ.

### License FAQ

| Question                                                                                                     | Answer                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| We run yacRag for our own staff, also in production. Do we need a license?                                   | No. Internal use is free for companies, public bodies, universities and nonprofits.                                                                                                                                               |
| We index our own documents, and they mention our customers (tickets, contracts, emails).                     | No license. These are your own business records.                                                                                                                                                                                  |
| We are a public university. Do we need a license?                                                            | No. Teaching, study, research, administration and all projects (research, teaching, transfer, third-party funded, also with partners or against payment) are free, for staff, students, guests and project partners (section 4e). |
| Our university data centre runs yacRag for several public universities.                                      | No license, as long as the data centre belongs to a public university or is a shared data centre owned by public universities.                                                                                                    |
| We are a private university.                                                                                 | Internal use, teaching and research are free. Hosting for others or paid services need a license; section 4e covers public universities only.                                                                                     |
| We are a consultancy and install yacRag on our customer's servers.                                           | No license. You may charge for installation, configuration and support (section 4d).                                                                                                                                              |
| We host yacRag on our infrastructure for a customer.                                                         | License needed, also when yacRag itself is not on the invoice. This also applies to commercial hosting providers working for a university.                                                                                        |
| We charge customers for indexing their documents or connecting their systems (for example their SharePoint). | License needed, also when yacRag runs only internally (section 4c).                                                                                                                                                               |
| May our instance have its own name, such as "Company Knowledge"?                                             | Yes, in the settings, as long as "yacRag" and the attribution notices stay visible. Replacing or hiding them needs a license.                                                                                                     |
| A university spin-off wants to use yacRag in its product.                                                    | License needed. Spin-offs are separate companies, not public universities.                                                                                                                                                        |
| Not sure?                                                                                                    | Ask before you start: [efec.de/products/yacrag](https://efec.de/products/yacrag).                                                                                                                                                 |

## Contributing

Contributions are welcome. By opening a pull request, authors accept the [Contributor License Agreement](CLA.md); there is nothing to sign, and they keep the copyright. See [CONTRIBUTING.md](CONTRIBUTING.md).
