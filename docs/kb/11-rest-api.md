---
title: REST API
summary: The yacRag REST API under /api — how it is served, how callers authenticate, the error format, every route grouped by area, and the push API for external systems.
tags: [yacrag, api, rest, push-api]
language: en
---

# REST API

The API is a Hono app in [apps/api](../../apps/api/src). It serves REST, login, chat streaming, wiki, the push API and administration. It also runs the database migrations on start. The application logic lives in [packages/services](../../packages/services/src), which the MCP server and the worker share, so there is one search path, one wiki path and one rights path.

Code:

| File                                                      | Purpose                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [app.ts](../../apps/api/src/app.ts)                       | Caller resolution, CSRF guard, health, login routes, `/api/me`, error handler              |
| [http.ts](../../apps/api/src/http.ts)                     | Helpers: `who` (401 without caller), JSON body and query validation (422), UUID path check |
| [routes-content.ts](../../apps/api/src/routes-content.ts) | Search, documents, wiki, push API, sync agent uploads, chat, drafts, tasks                 |
| [routes-admin.ts](../../apps/api/src/routes-admin.ts)     | Workspaces, group mappings, sources, service keys, settings, audit, re-tagging             |
| [openapi.ts](../../apps/api/src/openapi.ts)               | OpenAPI document and Scalar reference                                                      |
| [errors.ts](../../packages/services/src/errors.ts)        | `ServiceError` with HTTP status and stable code                                            |

## How the API is reached

- The API process listens on `API_PORT` (default 3011). All routes start with `/api`.
- Publicly, the API is reached through the **web app**: its catch-all route [`apps/web/src/routes/api/$.ts`](../../apps/web/src/routes/api/$.ts) forwards every `/api/*` request to `API_INTERNAL_URL` (default `http://localhost:3011`). Browsers then talk only to the web origin, and the session cookie stays first-party. In this setup `API_PUBLIC_URL` equals `PUBLIC_URL`.
- The same public paths work for integrations, e.g. `https://kb.example.de/api/search`.

What the proxy does:

| Behaviour                                                                                                                                                                  | Why                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Streams request and response bodies, no buffering                                                                                                                          | Chat answers come as Server-Sent Events; uploads go up to 26 MB                                                   |
| `redirect: 'manual'`: redirects are passed back unchanged                                                                                                                  | The OIDC round trip must happen in the browser                                                                    |
| Keeps several `Set-Cookie` headers as separate lines                                                                                                                       | Joining them with commas breaks expiry dates                                                                      |
| Appends the client IP to `X-Forwarded-For`; sets `X-Forwarded-Proto` and `X-Forwarded-Host` if missing                                                                     | The login throttle finds the browser in `X-Forwarded-For` by skipping `TRUSTED_PROXY_HOPS` entries from the right |
| Drops hop-by-hop headers (`connection`, `keep-alive`, `te`, `trailer`, `transfer-encoding`, `upgrade`, `host`, `proxy-*`) plus `content-length` and `expect` on the way in | RFC 9110 7.6.1; Node's fetch refuses `Expect: 100-continue`                                                       |
| Sends `accept-encoding: identity` upstream                                                                                                                                 | Node's fetch would decompress silently and keep `content-encoding`                                                |
| For `text/event-stream` answers: `cache-control: no-cache, no-transform`, `x-accel-buffering: no`                                                                          | Stops proxies from buffering the stream                                                                           |
| API down: `502 { error: "upstream_unreachable" }`; client gone: `499`                                                                                                      |                                                                                                                   |

The API itself sets security headers with Hono `secureHeaders` (`Cross-Origin-Resource-Policy: same-site`, no CSP; the web app sets the CSP for its own pages).

## Health

`GET /api/health` needs no authentication. It runs `SELECT 1` on the RAG database and on the app database.

```json
{ "ok": true, "rag": "fulfilled", "app": "fulfilled" }
```

Status `200` when both answer, `503` when one fails. The Docker Compose healthcheck of the API calls this route; worker, MCP and web wait for it, because the API runs the migrations.

## OpenAPI and reference docs

- `GET /api/openapi.json`: OpenAPI 3.1, built from the same Zod schemas the handlers validate with ([openapi.ts](../../apps/api/src/openapi.ts)). The server URL is `API_PUBLIC_URL`.
- `GET /api/docs`: interactive Scalar reference of that document.

The OpenAPI document covers only the endpoints meant for other systems: search, documents, wiki, push. Administration endpoints are for the web app and are not described there. The architecture rule: compare `/api/openapi.json` before and after every schema change, because the schemas are the public contract.

## Authentication

Details are in [10-auth-and-permissions.md](10-auth-and-permissions.md). In short, a middleware resolves the caller of every `/api/*` request:

| Credential                  | How to send it                  | Typical caller                         |
| --------------------------- | ------------------------------- | -------------------------------------- |
| Service key `kb_sk_…`       | `Authorization: Bearer kb_sk_…` | Integrations                           |
| IdP access token (JWT)      | `Authorization: Bearer <token>` | Sync agent, scripts acting as a person |
| Session cookie `kb_session` | Cookie, set by the login        | Web app                                |

- An invalid bearer value gives `401 invalid_token`. Personal MCP keys (`kb_pk_…`) are refused here; they work only at the MCP server.
- Cookie requests with `POST`, `PUT`, `PATCH` or `DELETE` need the header `X-KB-Request` (any value), else `403 csrf`.
- Routes that need a caller answer `401 unauthorized` without one.
- `POST /api/auth/password` and the routes for local accounts need `X-KB-Request` even without a session. The latter answer `404` while `LOCAL_ACCOUNTS` is off.

Auth per route group:

| Group                            | Who                                                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Health, OpenAPI, docs, login     | Anyone                                                                                                                  |
| `/api/me…`                       | Any caller; changes only for people                                                                                     |
| Search, documents, tags, sources | Any caller; service keys need `search:read`                                                                             |
| Wiki                             | Members of the space's workspace; service keys need `wiki:read` or `wiki:write`; spaces only workspace admins (no keys) |
| Push API                         | Service keys with `ingest:write` only                                                                                   |
| Uploads                          | Members of the workspace (people, no service keys)                                                                      |
| Sync agent uploads               | Service key with `ingest:write`, or a person who is admin of every workspace of the agent source                        |
| Chat, drafts                     | People only (`403 user_required` for keys)                                                                              |
| Tasks                            | Any caller, own tasks only                                                                                              |
| Administration                   | People with the needed role (`403 user_required` for keys)                                                              |

## Error format

Every error answer is JSON with a stable code and a readable message (`ApiError` in [api.ts](../../packages/shared/src/api.ts)):

```json
{ "error": "scope_required", "message": "Scope search:read fehlt" }
```

Clients should branch on `error`; the message is for people. Services throw `ServiceError(status, code, message)` with a German message; the API error handler turns it into this shape. The MCP server maps the same errors to its own format (always German).

**Language of messages:** German by default. A request whose `Accept-Language` prefers English (`en`, `en-US`, `en;q=0.9,de;q=0.8` …) gets the English text from the catalog in [error-messages.ts](../../packages/shared/src/error-messages.ts); no header, German, or any other language gives German as before. Error answers carry `Content-Language` and `Vary: Accept-Language`. Codes never change. Messages the code does not write itself (Zod validation, connector and URL checks) pass through unchanged. The web app sends its UI language as `Accept-Language`, and so does its proxy answer `502 upstream_unreachable`; chat stream errors (`error` chunk) follow the same rule. A test ([error-messages.test.ts](../../apps/api/test/error-messages.test.ts)) fails when a literal message in `packages/services/src` or `apps/api/src` has no English text.

| Status | Codes                                                                         | Meaning                                                                                                                                                                                                                   |
| ------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `bad_request`                                                                 | Semantic problem, e.g. empty upload, unknown workspace, built-in source not changeable                                                                                                                                    |
| 401    | `unauthorized`, `invalid_token`, `invalid_credentials`                        | No caller; bad key or token; wrong local admin password                                                                                                                                                                   |
| 403    | `forbidden`, `csrf`, `user_required`, `scope_required`, `workspace_forbidden` | Missing role; missing `X-KB-Request`; service key on a person-only route; missing scope; workspace outside the key's binding                                                                                              |
| 404    | `not_found`                                                                   | Unknown path, unknown object, or an object the caller may not read (existence does not leak); non-UUID IDs also give 404                                                                                                  |
| 409    | `exists`, `home_page`                                                         | Wiki path taken; the home page of a space cannot be moved or deleted                                                                                                                                                      |
| 412    | `precondition_failed`                                                         | Wiki page changed since the given ETag                                                                                                                                                                                    |
| 413    | `too_large`                                                                   | Body above the limit (push 25 MB, wiki image 10 MB, preferences 64 KB)                                                                                                                                                    |
| 422    | `ee_required`                                                                 | Source type that this build does not contain (SharePoint without the `ee/` folder)                                                                                                                                        |
| 422    | `invalid`                                                                     | JSON body or query failed Zod validation; the message lists the problems                                                                                                                                                  |
| 428    | `precondition_required`                                                       | Wiki change without `If-Match`                                                                                                                                                                                            |
| 429    | `throttled`                                                                   | Local admin login blocked for 15 minutes                                                                                                                                                                                  |
| 429    | `rate_limited`                                                                | Too many searches (`POST /api/search`) or chat answers (`POST /api/chat`) of this person or key in the last minute; `Retry-After` names the seconds. Limits: `RATE_LIMIT_SEARCH_PER_MINUTE`, `RATE_LIMIT_CHAT_PER_MINUTE` |
| 500    | `internal`                                                                    | Unhandled error (logged as `api.unhandled`)                                                                                                                                                                               |

Other Hono HTTP errors become `http_error`.

## Routes

### Health, docs, login, own account

| Method    | Path                            | Auth                                   | Purpose                                                                                                                                                                  |
| --------- | ------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET       | `/api/health`                   | none                                   | Database check, see above                                                                                                                                                |
| GET       | `/api/openapi.json`             | none                                   | OpenAPI document                                                                                                                                                         |
| GET       | `/api/docs`                     | none                                   | Scalar API reference                                                                                                                                                     |
| GET       | `/api/auth/config`              | none                                   | `{ instanceName, edition, sourceCodeUrl, oidc: { provider } \| null, password, accounts, signup, resetByMail }` for the login page                                       |
| POST      | `/api/auth/password`            | none                                   | Login of the local admin or a local account `{ user, password }` (`user` = name or e-mail address); sets `kb_session`                                                    |
| POST      | `/api/auth/signup`              | none                                   | Self-registration `{ email }`; always `202`, the link goes to the address if its domain is allowed                                                                       |
| POST      | `/api/auth/password/forgot`     | none                                   | New password `{ email }`; always `202`, the link goes to the address if it has a local account                                                                           |
| POST      | `/api/auth/link`                | none                                   | Address behind an open link `{ kind: "invite" \| "reset", token }`; the link stays usable, `400 link_invalid` otherwise                                                  |
| POST      | `/api/auth/invite/accept`       | none                                   | Sets up the account `{ token, name, password }`, uses the link up and sets `kb_session` (`201`)                                                                          |
| POST      | `/api/auth/password/reset`      | none                                   | Sets the new password `{ token, password }` and ends every session of the account                                                                                        |
| GET       | `/api/auth/login?next=`         | none                                   | Starts the OIDC login, `302` to the IdP                                                                                                                                  |
| GET, POST | `/api/auth/callback/<provider>` | none                                   | OIDC callback, handled by better-auth (`keycloak` or `microsoft-entra-id`)                                                                                               |
| GET       | `/api/auth/done?next=`          | better-auth cookie                     | Ends the login: groups → memberships, sets `kb_session`, `302` into the app                                                                                              |
| POST      | `/api/auth/logout`              | none                                   | Clears the session cookie; after an OIDC login `{ redirect }` names the IdP's logout address (with `id_token_hint`), which the web app opens so the IdP session ends too |
| GET       | `/api/build`                    | any caller                             | Deployed version: `{ version, commit, builtAt, startedAt }` (from `build-info.json` in the image; `commit` and `builtAt` are null in development)                        |
| GET       | `/api/me`                       | any caller                             | `id`, `name`, `email`, `method`, `kind`, `tenantRoles`, `workspaces`, `scopes`                                                                                           |
| GET       | `/api/me/preferences`           | any caller                             | Stored preferences (free JSON)                                                                                                                                           |
| PUT       | `/api/me/preferences`           | person                                 | Replace preferences, at most 64,000 characters as JSON                                                                                                                   |
| POST      | `/api/me/password`              | person with a local account, by cookie | Change the own password `{ current, password }`; all other sessions end                                                                                                  |
| GET       | `/api/me/keys`                  | person (not the local admin)           | List own personal MCP keys (no secrets)                                                                                                                                  |
| POST      | `/api/me/keys`                  | person (not the local admin)           | Create a personal MCP key `{ name, expiresAt }`; plain key in the answer once (`201`)                                                                                    |
| DELETE    | `/api/me/keys/:id`              | person (not the local admin)           | Revoke own key (`204`)                                                                                                                                                   |

### Search and documents

| Method | Path                        | Auth                                                        | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------ | --------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/search`               | `search:read`                                               | Hybrid search (BM25 + vectors, RRF). Body `{ query, filters?, limit? (1–50, default 10), hybrid?, rerank? }`; `hybrid` overrides single values of the hybrid search for this request (`vectorWeight`, `keywordWeight` 0–5, `rrfK` 1–500, `candidates` 10–200, `guaranteedTop` 0–10, `minSimilarity` 0–1; both weights 0 = 400); `rerank: false` skips the reranker for this request; answer `{ hits, reranker }`, `reranker` = whether one is configured   |
| GET    | `/api/documents`            | `search:read`                                               | List documents: `workspaceId`, `connectorId`, `kbId` (only the documents of this knowledge base, the same scope as the search), `q` (≤200 chars; title, address or external ID), `filetype` (repeatable), `sourceType` (repeatable, e.g. `web`), `limit` (1–200, default 50), `offset`. Each item has `hasFile` (decided by source: uploads, push API, agent and `keepCopy` sources), so lists open local originals only through `/api/documents/:id/file` |
| GET    | `/api/documents/:id`        | `search:read`                                               | Document with standard attributes                                                                                                                                                                                                                                                                                                                                                                                                                          |
| GET    | `/api/documents/:id/text`   | `search:read`                                               | Full text rebuilt from the chunks (at most 200,000 characters)                                                                                                                                                                                                                                                                                                                                                                                             |
| PATCH  | `/api/documents/:id`        | person: workspace admin of the document, or any tenant role | Manual attributes; survive re-import (FR-ATT-05)                                                                                                                                                                                                                                                                                                                                                                                                           |
| GET    | `/api/documents/:id/chunks` | person: workspace admin of the document                     | Chunk inspector: chunks with positions (FR-ING-02f)                                                                                                                                                                                                                                                                                                                                                                                                        |
| GET    | `/api/documents/:id/file`   | `search:read`                                               | Original file from the platform's S3: push API, uploads, sync agent, and sources with `keepCopy`; otherwise 404. `?inline=1` shows images, PDFs, audio and video in the browser (preview); other types are always a download. `GET /api/documents/:id` says with `hasFile` whether a file is there                                                                                                                                                         |
| GET    | `/api/tags?workspaceId=`    | `search:read`                                               | Tags with document counts; `workspaceId` repeatable                                                                                                                                                                                                                                                                                                                                                                                                        |
| GET    | `/api/sources?workspaceId=` | `search:read`                                               | Sources with document counts and names                                                                                                                                                                                                                                                                                                                                                                                                                     |

Webhooks (no session or key; the source's token or the Graph `clientState` is the proof, see [06-connectors.md](06-connectors.md#webhooks-and-push)):

| Method and path                                     | Purpose                                                                                                   |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `POST /api/hooks/sources/<id>`                      | Starts a sync of the source; `Authorization: Bearer <webhook token>`                                      |
| `POST /api/hooks/graph/<id>`                        | Graph change notifications of a SharePoint source with push, including the `validationToken` handshake    |
| `POST /api/admin/connectors/<id>/webhook`           | Creates or rotates the webhook token; answer `{url, token}`, the token only this once                     |
| `DELETE /api/admin/connectors/<id>/webhook`         | Removes the webhook                                                                                       |
| `GET /api/admin/kbs/folders?workspaceId=&sourceId=` | Folders of a source from the index, with the number of documents per subtree, for the knowledge base form |

Search filters (`SearchFilters`): `workspaceIds`, `sourceTypes`, `sourceIds`, `kbIds` (knowledge bases from `GET /api/kbs`), `pathPrefix`, `tags`, `filetypes` and more; see `/api/docs`. The workspace filter is applied inside the SQL query, before ranking (FR-SEA-04). Details of the search are in [07-search.md](07-search.md).

### Wiki

Read = `wiki:read` or `wiki:write` for service keys; write = `wiki:write`. People need membership in the space's workspace.

| Method | Path                                      | Auth                       | Purpose                                                               |
| ------ | ----------------------------------------- | -------------------------- | --------------------------------------------------------------------- |
| GET    | `/api/wiki/spaces`                        | read                       | Spaces the caller can read                                            |
| POST   | `/api/wiki/spaces`                        | workspace admin, no keys   | Create a space `{ workspaceId, name, slug }` (`201`)                  |
| DELETE | `/api/wiki/spaces/:id`                    | workspace admin, no keys   | Delete a space with all pages (`204`)                                 |
| GET    | `/api/wiki/spaces/:id/pages`              | read                       | Page list of a space                                                  |
| GET    | `/api/wiki/spaces/:id/folders`            | read                       | Folder paths, also empty ones                                         |
| POST   | `/api/wiki/spaces/:id/folders`            | write                      | Create a folder `{ path }` (`201`)                                    |
| DELETE | `/api/wiki/spaces/:id/folders?path=`      | write                      | Delete a folder with its pages                                        |
| POST   | `/api/wiki/spaces/:id/move`               | write                      | Move or rename a page or folder with everything below it              |
| POST   | `/api/wiki/spaces/:id/files`              | write                      | Image upload, multipart field `file`, at most 10 MB (`201`)           |
| GET    | `/api/wiki/spaces/:id/files/:name`        | read                       | Stored image; `ETag`, `If-None-Match` → `304`, sandboxed CSP          |
| GET    | `/api/wiki/spaces/:id/page?path=`         | read                       | Page by path; `ETag` header                                           |
| POST   | `/api/wiki/spaces/:id/pages`              | write                      | Create a page `{ path, title, content, attributes? }` (`201`, `ETag`) |
| GET    | `/api/wiki/pages/:id`                     | read                       | Page by ID; `ETag`, `If-None-Match` → `304`                           |
| PUT    | `/api/wiki/pages/:id`                     | write, `If-Match` required | Change a page; `412` if changed meanwhile, `428` without `If-Match`   |
| DELETE | `/api/wiki/pages/:id`                     | write, `If-Match` required | Delete a page (`204`); versions stay restorable                       |
| GET    | `/api/wiki/pages/:id/versions`            | read                       | Versions with author and time                                         |
| GET    | `/api/wiki/pages/:id/versions/:v`         | read                       | Text of one version                                                   |
| POST   | `/api/wiki/pages/:id/versions/:v/restore` | write                      | Restore a version as a new version                                    |

Writes need `If-Match` with the current ETag, so a conflict returns `412` instead of overwriting silently (FR-WIK-09). More in [09-wiki.md](09-wiki.md).

### Push API

| Method | Path                                                        | Auth                                                  | Purpose                                                       |
| ------ | ----------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------- |
| PUT    | `/api/push/{workspaceId}/items/{externalId}?target=&space=` | service key, `ingest:write` (wiki: also `wiki:write`) | Create or replace a document in Dokumente, Medien or the wiki |
| DELETE | `/api/push/{workspaceId}/items/{externalId}`                | service key, `ingest:write` (wiki: also `wiki:write`) | Remove a document where it lies (`202`)                       |
| GET    | `/api/push/{workspaceId}/status/{externalId}`               | service key, `ingest:write`                           | Indexing status                                               |

Details below.

### Uploads (media page)

| Method | Path                                  | Auth                              | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------ | ------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PUT    | `/api/uploads/{workspaceId}/{name}`   | member of the workspace           | Upload a file (multipart `file` or raw body), at most 25 MB; same name replaces it; `202 { jobId }`. A name with slashes (`Ordner/datei.pdf`, URL-encoded) puts the document into that folder of the source; the title comes from the file name alone. Replacing someone else's file: `403 not_owner` unless workspace admin                                                                                                                                                                                                                                       |
| DELETE | `/api/uploads/{workspaceId}/{name}`   | the uploader or a workspace admin | Remove an uploaded file (`202`); others get `403 not_owner`, files without a recorded uploader (older uploads) only admins                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| POST   | `/api/uploads/{workspaceId}/from-url` | member of the workspace           | Upload from a URL: body `{ url, name?, folder? }` (`http`/`https`). The server downloads the file (public addresses only, the super admin's domain lists, redirects checked on every hop, at most 25 MB, 2 minutes) and stores it like an upload; `202 { jobId, name }`. The name comes from `Content-Disposition`, else the URL path, with an extension from the content type when it has none. Internal or listed addresses: `422 url_blocked`; download errors: `422 url_unreachable`; too large: `413 too_large`. Audio and video are transcribed when indexed |
| POST   | `/api/uploads/{workspaceId}/status`   | member of the workspace           | Indexing state of uploads: body `{ jobIds }` (1–100 `jobId`s of upload answers); answer `[{ jobId, state, message }]` with `state` `waiting` (also while a failed attempt waits for its retry, then `message` holds the error), `running`, `done`, `failed` (retries used up) or `unknown` (job of another workspace, or older than 7 days)                                                                                                                                                                                                                        |

Files land in `uploads/<workspaceId>/` of the platform S3 and are indexed by the built-in source `upload-<workspaceId>` („Uploads“), apart from the push API.

### Sync agent uploads

Used by `yacrag-agent` for sources of type `agent` (see [15-sync-agent.md](15-sync-agent.md)).

| Method | Path                               | Auth      | Purpose                                                                                         |
| ------ | ---------------------------------- | --------- | ----------------------------------------------------------------------------------------------- |
| GET    | `/api/agent/:id/manifest`          | see below | `{ connectorId, items: { externalId: hash } }`, so the agent uploads only changes               |
| PUT    | `/api/agent/:id/items/:externalId` | see below | Upload a file (multipart or raw body, as in the push API), at most 25 MB; `202 { jobId, hash }` |
| DELETE | `/api/agent/:id/items/:externalId` | see below | Delete a file; `202 { jobId }`                                                                  |

Auth: a service key with `ingest:write` whose binding covers every workspace of the source, or a person (IdP token or cookie) who is workspace admin of every workspace of the source.

### Chat, drafts, tasks

| Method | Path                                          | Auth       | Purpose                                                                                                            |
| ------ | --------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/chats?q=&workspaceId=`                  | person     | Own chats; `q` searches titles and message text                                                                    |
| GET    | `/api/chats/:id`                              | person     | Chat with messages                                                                                                 |
| PATCH  | `/api/chats/:id`                              | person     | `{ title?, pinned? }` (`204`)                                                                                      |
| DELETE | `/api/chats/:id`                              | person     | Delete a chat (`204`)                                                                                              |
| GET    | `/api/chat/models`                            | person     | Models the chat offers and the default `{ available, default, models }`                                            |
| POST   | `/api/chat`                                   | person     | Ask a question `{ chatId?, message, filters?, workspaceId?, model? }`; answer as Server-Sent Events                |
| PUT    | `/api/chats/:id/messages/:messageId/feedback` | person     | Rate an answer `{ rating: 'up' \| 'down' \| null, comment? }` with the `messageId` from the `finish` chunk (`204`) |
| GET    | `/api/drafts?workspaceId=`                    | person     | Own drafts                                                                                                         |
| GET    | `/api/drafts/:id?version=`                    | person     | A draft, optionally an older version                                                                               |
| POST   | `/api/drafts`                                 | person     | Create a draft `{ title, content, chatId?, workspaceId? }` (`201`)                                                 |
| PUT    | `/api/drafts/:id`                             | person     | New version of a draft                                                                                             |
| DELETE | `/api/drafts/:id`                             | person     | Delete a draft (`204`)                                                                                             |
| POST   | `/api/drafts/:id/adopt`                       | person     | Move a draft into the wiki `{ spaceId, path }`                                                                     |
| GET    | `/api/tasks`                                  | any caller | Own background tasks (MCP tasks incl. admin runs, re-tagging)                                                      |
| GET    | `/api/tasks/:id`                              | any caller | One own task                                                                                                       |
| POST   | `/api/tasks/:id/cancel`                       | any caller | Request cancellation (`202`)                                                                                       |

The chat answers as an AI SDK UI message stream (SSE, `x-vercel-ai-ui-message-stream: v1`): `start` (chat ID), `data-citations` (sources), the searches as `search` tool calls, `text-delta` chunks, then `finish` (message ID) or `error`, ended by `data: [DONE]`. Errors found before streaming starts (403, 404) come back as normal JSON errors. More in [08-chat-research-drafts.md](08-chat-research-drafts.md).

### Administration

All administration routes reject service keys with `403 user_required`. The role checks are in [admin.ts](../../packages/services/src/admin.ts).

| Method | Path                                                                                          | Auth                                               | Purpose                                                                                                                                                                                                                                                         |
| ------ | --------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/admin/workspaces`                                                                       | workspace admin                                    | Workspaces with member counts; tenant admins see all, others those they administer                                                                                                                                                                              |
| POST   | `/api/admin/workspaces`                                                                       | tenant admin                                       | Create `{ name, description?, instructions? }` (`201`)                                                                                                                                                                                                          |
| PUT    | `/api/admin/workspaces/:id`                                                                   | workspace admin                                    | Change name, description, chat instructions (`204`)                                                                                                                                                                                                             |
| DELETE | `/api/admin/workspaces/:id`                                                                   | tenant admin                                       | Delete; RAG data removed by a cleanup job; keys bound only to it are revoked (`202`)                                                                                                                                                                            |
| GET    | `/api/admin/workspaces/:id/members`                                                           | workspace admin                                    | Members and roles                                                                                                                                                                                                                                               |
| GET    | `/api/admin/mappings`                                                                         | tenant admin                                       | Group mappings                                                                                                                                                                                                                                                  |
| POST   | `/api/admin/mappings`                                                                         | tenant admin                                       | Create `{ idpGroup, workspaceId, workspaceRole, tenantRole }`; applies to everyone at once (`201`)                                                                                                                                                              |
| DELETE | `/api/admin/mappings/:id`                                                                     | tenant admin                                       | Delete; applies at once (`204`)                                                                                                                                                                                                                                 |
| POST   | `/api/admin/group-sync`                                                                       | tenant admin                                       | Start the group sync job (`202 { jobId }`)                                                                                                                                                                                                                      |
| GET    | `/api/admin/users`                                                                            | tenant admin                                       | All users                                                                                                                                                                                                                                                       |
| POST   | `/api/admin/users/:id/lock`, `…/unlock`                                                       | tenant admin; super admins only by super admins    | Lock or unlock an account; a lock ends sessions, keys and tasks at once                                                                                                                                                                                         |
| POST   | `/api/admin/users/:id/password-reset`                                                         | super admin                                        | Mail for a new password of a local account `{ mailSent, message, link }`; `link` only when no mail went out                                                                                                                                                     |
| GET    | `/api/admin/mail`                                                                             | super admin                                        | State of outgoing mail and local accounts, without the password                                                                                                                                                                                                 |
| POST   | `/api/admin/mail/test`                                                                        | super admin                                        | Send a test mail `{ to }` → `{ ok, message }`                                                                                                                                                                                                                   |
| GET    | `/api/admin/connectors`                                                                       | workspace admin                                    | Sources with sync overview; tenant admins see all                                                                                                                                                                                                               |
| POST   | `/api/admin/connectors`                                                                       | tenant admin; type `agent` also workspace admin    | Create a source; `kbIds` (optional) puts it into knowledge bases of its workspaces (not the standard one) before its first sync; starts a first sync unless paused (`201`)                                                                                      |
| POST   | `/api/admin/connectors/test`                                                                  | as create                                          | Test an unsaved configuration without indexing                                                                                                                                                                                                                  |
| GET    | `/api/admin/connectors/:id`                                                                   | workspace admin of all its workspaces              | Detail with runs and processing log                                                                                                                                                                                                                             |
| PATCH  | `/api/admin/connectors/:id`                                                                   | workspace admin; `config` or secrets: tenant admin | Change fields; new `workspaceIds` need `confirmReadableByAll: true`; built-in sources: colour only                                                                                                                                                              |
| DELETE | `/api/admin/connectors/:id`                                                                   | tenant admin; type `agent` also workspace admin    | Delete; documents and stored originals removed by a cleanup job (`202`). `?keepDocuments=true` deletes only the source: its documents stay searchable in their workspaces, are no longer updated and go with the workspace                                      |
| POST   | `/api/admin/connectors/:id/sync?full=&reindex=`                                               | workspace admin                                    | Start a sync; `full=true` for a full resync, `reindex=true` also processes unchanged documents again (implies `full`, e.g. after a chunking change) (`202 { jobId }`)                                                                                           |
| POST   | `/api/admin/connectors/:id/sync/cancel`                                                       | workspace admin                                    | Stop the running sync after the current document (`202`); `400` when no run is active                                                                                                                                                                           |
| POST   | `/api/admin/connectors/:id/test`                                                              | workspace admin                                    | Test the stored configuration                                                                                                                                                                                                                                   |
| GET    | `/api/admin/keys`                                                                             | tenant admin                                       | Service keys (no hashes)                                                                                                                                                                                                                                        |
| POST   | `/api/admin/keys`                                                                             | tenant admin                                       | Create `{ name, workspaceIds \| allWorkspaces, scopes, expiresAt }`; plain key once (`201`)                                                                                                                                                                     |
| DELETE | `/api/admin/keys/:id`                                                                         | tenant admin                                       | Revoke (`204`)                                                                                                                                                                                                                                                  |
| GET    | `/api/admin/settings`                                                                         | any caller                                         | Instance settings: document types and their labels per UI language (`documentTypeLabels`), default chunking, metadata block list, chat retention, analytics switch and categories, appearance `{ accentLight, accentDark, linkLight, linkDark, font, corners }` |
| PUT    | `/api/admin/settings`                                                                         | tenant admin                                       | Change settings (partial); chat models: `chatModels`, `defaultChatModel`; `documentTypeLabels` `{ [type]: { de?, en? } }` replaces the stored map                                                                                                               |
| GET    | `/api/admin/llm-models`                                                                       | tenant admin                                       | Every model of the LLM provider `{ provider, envModel, models }` (to choose the chat models)                                                                                                                                                                    |
| GET    | `/api/admin/analytics?workspaceId=&days=&rating=&notFound=&category=&kbId=&q=&limit=&offset=` | workspace admin                                    | Questions and answers of the chats without who asked, with summary; workspace admins their workspaces, tenant admins all; `409` while analytics is off                                                                                                          |
| POST   | `/api/admin/analytics/categorize`                                                             | workspace admin                                    | Sort questions into the analytics categories with the language model `{ workspaceId?, redo? }`                                                                                                                                                                  |
| GET    | `/api/admin/audit?limit=&actor=&action=`                                                      | tenant admin                                       | Audit log; `limit` 1–1000 (default 200), `action` is a prefix                                                                                                                                                                                                   |
| POST   | `/api/admin/retag`                                                                            | tenant admin                                       | Assign keywords and document types of all documents anew as a background task (`202 { taskId }`)                                                                                                                                                                |
| GET    | `/api/admin/skills`                                                                           | tenant admin                                       | Skills of the tenant for AI clients (FR-MCP-07): `[{ name, description, body, updatedAt, updatedBy }]`, see [12-mcp.md](12-mcp.md#tenant-skills)                                                                                                                |
| PUT    | `/api/admin/skills/:name`                                                                     | tenant admin                                       | Create or replace a skill: `{ description, body }`; name `a-z0-9-` (≤ 64), at most 20 skills (`409 too_many`), standard names reserved (`409 reserved`), invalid input `422`                                                                                    |
| DELETE | `/api/admin/skills/:name`                                                                     | tenant admin                                       | Delete a skill (`204`)                                                                                                                                                                                                                                          |

Note: `GET /api/admin/settings` only checks that there is a caller, so a service key can read it. The architecture document says service keys never reach admin routes; for this read route the code does not enforce that.

"Tenant admin" includes the local super admin.

## Push API

The push API lets other systems deliver single documents into a workspace (FR-CON-16), into one of the places people see: Dokumente, Medien or the wiki. It has no source of its own. Code: [push.ts](../../packages/services/src/push.ts) and [routes-content.ts](../../apps/api/src/routes-content.ts).

**Who.** Only service keys with scope `ingest:write`, bound to the target workspace; for `target=wiki` and deleting wiki items also `wiki:write` (else `403 scope_required`). People, IdP tokens and even the local admin get `403 scope_required`. A key not bound to the workspace gets `403 workspace_forbidden`. `workspaceId` must be a UUID.

**External ID.** The system's own ID. It may contain `/` (URL-encode it if in doubt; the API decodes it) and has 1–1000 characters. Its folders become the document's folders.

**Target** (query `target`, default `dokumente`):

| Target      | Where it lands                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Accepts                                                                                                                     |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `dokumente` | Built-in source „Uploads“ (`upload-<workspaceId>`), S3 `uploads/<workspaceId>/<base64url(externalId)>/`; listed under Dokumente, images, audio and video also under Medien                                                                                                                                                                                                                                                                                                                                                                                      | Any file                                                                                                                    |
| `medien`    | The same place as `dokumente`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Images, audio and video only (content type `image/*`, `audio/*`, `video/*` or a media file extension), else `422 not_media` |
| `wiki`      | A page of the wiki space `space` (ID or slug, required: `400` without, `404` if the workspace has no such space). Path = external ID without `.md`/`.markdown`/`.txt` (`Rezepte/Desserts/tiramisu.md` → `Rezepte/Desserts/tiramisu`); title from `metadata.title`, else the frontmatter `title`, else the first `#` heading, else the last path segment; frontmatter of the file and the metadata (`uri` as `source`) become page attributes. Created or updated through the wiki service, with a new version and immediate indexing ([09-wiki.md](09-wiki.md)) | Markdown or plain text, else `422 wiki_text_only`                                                                           |

One external ID lies in one place. Pushing it to another target gives `409 target_changed`; delete it first. In „Uploads“ a key may not replace a file a person uploaded (`403 not_owner`), and people can delete a pushed file there only as workspace admins.

**Upload formats** for `PUT /api/push/{workspaceId}/items/{externalId}`:

| Format                            | Content                                                                                                                                                                                 |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `multipart/form-data`             | Field `file` (required), optional field `metadata` with JSON                                                                                                                            |
| Any other content type (raw body) | The body is the file; `Content-Type` is stored as its type; file name from `?name=`, else the last segment of the external ID; optional header `X-KB-Metadata` with Base64-encoded JSON |

Metadata (`PushMetadata`, all optional): `title`, `uri`, `path`, `author` (list of `{ name }`), `owner`, `documentType`, `keywords`, `tags`, `validUntil` (date), `timestamp` (date-time with offset), `version`, `metatags`.

**Limit.** At most 25 MB per file (`PUSH_MAX_BYTES`); the body limit allows 1 MB more for multipart overhead. Larger requests get `413 too_large`. Empty files get `400`.

**What happens.**

1. The API hashes the file plus the stored metadata (wiki: compares the page's ETag with the one the new text would get).
2. If the previous delivery had the same content and did not fail, it answers `200` with `{ documentKey, jobId: null, unchanged: true }` and queues nothing.
3. Otherwise it stores the file and `meta.json` in „Uploads“ (creating that source on first use) or saves the wiki page, queues an ingest job carrying the external ID as `pushId`, records the target in `push_items` and answers `202` with `{ documentKey, jobId, unchanged: false }` (`jobId` is `null` for the wiki).
4. The worker indexes the document like any other. Because the job carries `pushId`, it sets the status to `indexed`, `skipped`, `blocked` (file validation, reason in `message`) or `failed`; push items report a failure instead of retrying.

`DELETE` removes the item where `push_items` says it lies: the file in „Uploads“ or the wiki page (as a deleted version), and queues a delete job (`202 { jobId }`). Items pushed before targets existed lie in the old source `api-<workspaceId>` („Push-API“, S3 `api/<workspaceId>/…`, status target `api`); they can still be read, queried and deleted, new pushes never go there. `GET …/status/{externalId}` answers:

```json
{
  "externalId": "crm/4711.pdf",
  "status": "indexed",
  "documentId": "…",
  "message": null,
  "indexedAt": "2026-12-08T09:30:00.000Z",
  "target": "dokumente"
}
```

Status values: `pending`, `indexed`, `skipped`, `blocked`, `failed`, `unknown` (never pushed). `push.put` and `push.delete` are written to the audit log.

## Examples

All examples use a service key and the public address through the web proxy.

Search (`search:read`):

```bash
curl -s https://kb.example.de/api/search \
  -H "Authorization: Bearer <service-key>" \
  -H "Content-Type: application/json" \
  -d '{"query": "Urlaubsantrag Frist", "limit": 5}'
```

Push a file as multipart (`ingest:write`):

```bash
curl -s -X PUT "https://kb.example.de/api/push/<workspace-id>/items/crm/4711.pdf" \
  -H "Authorization: Bearer <service-key>" \
  -F "file=@angebot-4711.pdf;type=application/pdf" \
  -F 'metadata={"title": "Angebot 4711", "documentType": "Vertrag", "tags": ["Vertrieb"]}'
```

Push a raw body with a file name:

```bash
curl -s -X PUT "https://kb.example.de/api/push/<workspace-id>/items/notes/meeting-01?name=meeting-01.md" \
  -H "Authorization: Bearer <service-key>" \
  -H "Content-Type: text/markdown" \
  --data-binary @meeting-01.md
```

Check the status and delete:

```bash
curl -s "https://kb.example.de/api/push/<workspace-id>/status/crm/4711.pdf" \
  -H "Authorization: Bearer <service-key>"

curl -s -X DELETE "https://kb.example.de/api/push/<workspace-id>/items/crm/4711.pdf" \
  -H "Authorization: Bearer <service-key>"
```

Read and change a wiki page (`wiki:read`, `wiki:write`) with ETag:

```bash
curl -si https://kb.example.de/api/wiki/pages/<page-id> \
  -H "Authorization: Bearer <service-key>"        # note the ETag header

curl -s -X PUT https://kb.example.de/api/wiki/pages/<page-id> \
  -H "Authorization: Bearer <service-key>" \
  -H 'If-Match: "<etag>"' \
  -H "Content-Type: application/json" \
  -d '{"path": "prozesse/urlaub", "title": "Urlaub", "content": "# Urlaub\n\nNeuer Text"}'
```

A service key does not need `X-KB-Request`; that header is only required for cookie-authenticated changes.

## Related

- [10-auth-and-permissions.md](10-auth-and-permissions.md): login, roles, keys, scopes
- [12-mcp.md](12-mcp.md): the MCP server, which uses the same services
- [13-web-app.md](13-web-app.md): the web app and its `/api` proxy
- [05-ingest-pipeline.md](05-ingest-pipeline.md): what happens after a push
