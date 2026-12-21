---
title: MCP server
summary: 'The yacRag MCP server: spec versions, Streamable HTTP at /mcp, authentication with IdP tokens, service keys and personal keys, every tool, the tasks and skills extensions, and how to connect Claude, ChatGPT, Copilot and Open WebUI.'
tags: [yacrag, mcp, ai-clients, integration]
language: en
---

# MCP server

External AI clients (Claude, ChatGPT, Copilot, Open WebUI and others) use the knowledge of an instance through the MCP server in `apps/mcp`. The tools call the same functions in `packages/services` as the REST API. There is no second search path and no second rights path.

| Part                        | File                                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Process start               | [main.ts](../../apps/mcp/src/main.ts)                                                                                   |
| HTTP app, auth, tools       | [server.ts](../../apps/mcp/src/server.ts)                                                                               |
| Tasks extension             | [tasks.ts](../../apps/mcp/src/tasks.ts)                                                                                 |
| Skills extension            | [skills.ts](../../apps/mcp/src/skills.ts)                                                                               |
| Elicitation (confirmations) | [elicit.ts](../../apps/mcp/src/elicit.ts)                                                                               |
| Admin runs (service)        | [admin-tasks.ts](../../packages/services/src/admin-tasks.ts)                                                            |
| Tenant skills (service)     | [skills.ts](../../packages/services/src/skills.ts)                                                                      |
| Token check                 | [bearer.ts](../../packages/auth/src/bearer.ts)                                                                          |
| Keys                        | [keys.ts](../../packages/auth/src/keys.ts)                                                                              |
| Setup guides in the web app | [mcp-guide.tsx](../../apps/web/src/components/mcp-guide.tsx), [profile.tsx](../../apps/web/src/routes/_app/profile.tsx) |

## Protocol and transport

| Item          | Value                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| SDK           | Official MCP TypeScript SDK v2 (`@modelcontextprotocol/server`)                                                                 |
| Spec          | 2026-07-28, with `server/discover` and per-request client capabilities in `_meta` (FR-MCP-01)                                   |
| Older clients | 2025-11-25 and older are served by the SDK's stateless legacy path (`createMcpHandler`, `legacy: 'stateless'`, answers as JSON) |
| Transport     | Streamable HTTP at `/mcp`, and `/mcp/<personal key>`                                                                            |
| Sessions      | None. Every request builds a new server bound to the caller, so instances can run behind a load balancer                        |
| Server info   | Name = setting `instanceName` (super admin), else `INSTANCE_NAME` (default `Rag`), version `0.2.0`                              |
| Capabilities  | `tools`, extension `io.modelcontextprotocol/tasks`, skills extension                                                            |
| Body limit    | 4 MB (`413 too_large`)                                                                                                          |
| Health        | `GET /health` → `{ "ok": true }`                                                                                                |

## Configuration

| Variable         | Default                 | Use                                                                                                                                         |
| ---------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `MCP_PORT`       | `3012`                  | Port the MCP process listens on                                                                                                             |
| `MCP_PUBLIC_URL` | `http://localhost:3012` | Public address of the MCP server. The web app shows `<MCP_PUBLIC_URL>/mcp` under "My access"; the bearer check accepts it as token audience |
| `INSTANCE_NAME`  | `Rag`                   | Server name reported to clients                                                                                                             |

The MCP process does not migrate. It starts after the API has run the migrations. See [03-configuration.md](03-configuration.md) and [16-operations.md](16-operations.md).

## Authentication

Every request needs a credential. The server checks it in this order:

| Credential       | Recognised by   | Rights                                                       |
| ---------------- | --------------- | ------------------------------------------------------------ |
| Personal MCP key | Prefix `kb_pk_` | The person's current memberships                             |
| Service key      | Prefix `kb_sk_` | The key's bound workspaces and scopes; must have scope `mcp` |
| IdP access token | Anything else   | The person's current memberships                             |

Ways to send it:

- `Authorization: Bearer <credential>` on `/mcp`.
- In the path, `/mcp/<key>`, for clients that cannot send headers (claude.ai, ChatGPT). Only personal keys are accepted in the path. The URL is then a secret; revoking the key closes it.

### Personal MCP keys

- Created by each person under "My access" ("Mein Zugang") in the web app. Routes: `GET /api/me/keys`, `POST /api/me/keys` (`{ name, expiresAt }`), `DELETE /api/me/keys/:id`.
- At most 10 active keys per person, valid at most 365 days.
- Stored as a hash in `personal_keys`. The plain key is shown once, at creation.
- Valid only at the MCP server, never at REST.
- Act with the person's current rights. A membership removed by the group sync takes effect at once.
- Only people with a company sign-in (IdP) can create them.
- Audit: `personal_key.create`, `personal_key.revoke`.

### Service keys

- Created by tenant admins (Administration → API). Bound to one, several or all workspaces.
- At the MCP server the key needs the scope `mcp`, else `403 scope_required`.
- `mcp` alone opens nothing else. Search, documents, tags, sources and `start_research` need `search:read`; wiki reading needs `wiki:read` or `wiki:write`; wiki writing needs `wiki:write` (FR-IAM-14).

### IdP access tokens

[bearer.ts](../../packages/auth/src/bearer.ts) verifies a JWT against the IdP:

- JWKS: Keycloak `<AUTH_ISSUER>/protocol/openid-connect/certs`; Entra `https://login.microsoftonline.com/<tenant>/discovery/v2.0/keys`.
- Issuer: `AUTH_ISSUER`, or for Entra `https://login.microsoftonline.com/<tenant>/v2.0`.
- Audience must be one of: `AUTH_CLIENT_ID`, `api://<AUTH_CLIENT_ID>`, `MCP_PUBLIC_URL`, `API_PUBLIC_URL`. Not Keycloak's `account`, which every client in the realm gets.
- Clock tolerance 30 seconds. With `AUTH_PROVIDER=none` no token is accepted.
- The token only identifies the user. Rights come from the synced memberships (FR-IAM-07). A user who never signed in gets nothing.

### Errors and no OAuth discovery

Without a valid credential the server answers `401` with `WWW-Authenticate: Bearer realm="mcp"` and a JSON message that points to "My access". It deliberately advertises no OAuth metadata: no `resource_metadata`, no `/.well-known/oauth-protected-resource`. Advertising the IdP made clients without a key start an OAuth flow that had no client to end in (CHANGELOG, Changed).

Note: PRD FR-MCP-03 asks for OAuth 2.1 against the IdP. The server accepts IdP access tokens as bearer tokens but offers no OAuth discovery or login flow; AI clients connect with personal or service keys instead.

## Tools

Every tool returns its result as one text content item with JSON (`JSON.stringify(…, null, 2)`). A failure returns `isError: true` with `<code>: <message>`. Tool titles and descriptions are German in the code.

| Tool                   | Input                                                                                     | Returns                                                                                                                                                                                                                                                                                                                                                                                                     | Annotations                                    |
| ---------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `search`               | `query` (1–2000 chars), `limit` (1–50, default 10), `filters` (`SearchFilters`, optional) | Markdown: numbered hits `[n]` with title linked to `<PUBLIC_URL>/document/<id>`, place (path, headings, page, slide, rows, time), date, tags, original web address, document ID and chunk text; no scores. Plus `structuredContent` with the same hits as data (`query`, `hits[]`: `n`, `documentId`, `title`, `link`, `uri`, `where`, `timestamp`, `tags`, `text`), described by the tool's `outputSchema` | read-only                                      |
| `get_document`         | `documentId` (UUID), `maxChars` (1000–500,000, default 100,000)                           | Document attributes (without the internal `manual` field), `chunks` (count) and `text` (reassembled from chunks, cut at `maxChars`)                                                                                                                                                                                                                                                                         | read-only                                      |
| `list_tags`            | –                                                                                         | Keywords with document counts in the caller's workspaces                                                                                                                                                                                                                                                                                                                                                    | read-only                                      |
| `list_sources`         | –                                                                                         | Sources with document counts and name                                                                                                                                                                                                                                                                                                                                                                       | read-only                                      |
| `list_knowledge_bases` | –                                                                                         | Knowledge bases of the readable workspaces (whole sources, folders of sources, wiki spaces); their IDs go into `search` as `filters.kbIds`                                                                                                                                                                                                                                                                  | read-only                                      |
| `wiki_list_spaces`     | –                                                                                         | Wiki spaces the caller may read                                                                                                                                                                                                                                                                                                                                                                             | read-only                                      |
| `wiki_list_pages`      | `spaceId` (UUID)                                                                          | Page summaries of a space                                                                                                                                                                                                                                                                                                                                                                                   | read-only                                      |
| `wiki_get_page`        | `pageId` (UUID)                                                                           | Content (Markdown), attributes, backlinks, `etag`                                                                                                                                                                                                                                                                                                                                                           | read-only                                      |
| `wiki_save_page`       | `spaceId`, `pageId?`, `etag?`, `path` (1–500), `title` (1–500), `content` (max 2,000,000) | `{ id, version, etag }`                                                                                                                                                                                                                                                                                                                                                                                     | not read-only, not destructive, not idempotent |
| `research`             | `query` (1–2000)                                                                          | `{ answer, sources: [{ n, documentId, title, uri }] }`, or a task (see below)                                                                                                                                                                                                                                                                                                                               | read-only                                      |
| `start_research`       | `query` (1–2000)                                                                          | `{ taskId, status }`                                                                                                                                                                                                                                                                                                                                                                                        | –                                              |
| `get_task`             | `taskId` (UUID)                                                                           | `{ taskId, status, statusMessage, result, error }`                                                                                                                                                                                                                                                                                                                                                          | read-only                                      |
| `cancel_task`          | `taskId` (UUID)                                                                           | `{ taskId, status: "cancelled" }`                                                                                                                                                                                                                                                                                                                                                                           | –                                              |
| `reindex`              | `connectorId?` (UUID), `confirm?`                                                         | `{ started, taskId, status }`, the question (see Elicitation) or a task. Admins only, see below                                                                                                                                                                                                                                                                                                             | not read-only, not destructive, not idempotent |
| `retag`                | `confirm?`                                                                                | Same as `reindex`. Tenant admins only                                                                                                                                                                                                                                                                                                                                                                       | not read-only, not destructive, not idempotent |
| `sync_source`          | `connectorId` (UUID), `confirm?`                                                          | Same as `reindex`. Admins of the source only                                                                                                                                                                                                                                                                                                                                                                | not read-only, not destructive, not idempotent |

Details:

- **`search`** calls `search()` from [search.ts](../../packages/services/src/search.ts): hybrid search with the workspace filter before ranking and RRF ([07-search.md](07-search.md)). The description tells the model that the server does not know the conversation: `query` must stand alone ("Geschäftsführung der Muster GmbH vor 2024" instead of "und wer davor?"), and it should search again with other terms when hits are weak.
  The text is Markdown from `hitsMarkdown()` in [format.ts](../../apps/mcp/src/format.ts), not JSON: chat clients such as Open WebUI put it into the prompt as it is, so the model gets ready-made source links and cites them as `[n] [Titel](Link)`. `structuredContent` (`hitsData()`) feeds the MCP App below.
  Note: an earlier version of this page said Open WebUI 0.14 appends `structuredContent` to the prompt as a second copy. If a model gets every hit twice, check that first.
- **MCP App for `search`.** The tool links the page `ui://yacrag/search-results.html` (`_meta.ui.resourceUri`, plus the older key `ui/resourceUri`); the server serves it as resource with MIME type `text/html;profile=mcp-app` ([search-app.ts](../../apps/mcp/src/search-app.ts)). Hosts with the MCP Apps extension (Open WebUI, Claude, ChatGPT, VS Code) show the hits as cards in the chat: number, title linked to the document, place, date, tags, the chunk text (3 lines, "mehr" unfolds) and "Original öffnen" for web addresses of external systems; local originals (uploads, push API, agent, S3, folder, Git) get no address in `uri` or the Markdown, only the link to the document page (`linkableSourceUri` in [enums.ts](../../packages/shared/src/enums.ts)). The page is one HTML file without external resources: it reads `structuredContent` from `ui/notifications/tool-result`, follows the host's theme, locale and style variables, reports its height (`ui/notifications/size-changed`) and opens links with `ui/open-link` (new tab if the host has none). It builds every text with `textContent`, never as HTML. Hosts without the extension ignore it and show the text as before.
- **`get_document`** calls `documentText()`. Unknown or unreadable documents give `not_found`.
- **`wiki_save_page`** without `pageId` creates a page; with `pageId` it needs the `etag` from `wiki_get_page`. A changed ETag gives `precondition_failed` (412): read again, merge, save again. A missing ETag gives `precondition_required`. It calls `WikiService.save()`, so rights, versions, audit and immediate indexing are the same as in the web app ([09-wiki.md](09-wiki.md)).
- **`research`** calls `research()` from [research.ts](../../packages/services/src/research.ts): the 20 best chunks, summarised by the LLM with `[n]` citations ([08-chat-research-drafts.md](08-chat-research-drafts.md)).
- **`start_research`, `get_task`, `cancel_task`** are for clients without the tasks extension (2025-11-25 clients, VS Code and others).
- **`reindex`, `retag`, `sync_source`** start admin runs (FR-MCP-08/09) through `planAdminTask` / `startAdminTask` in [admin-tasks.ts](../../packages/services/src/admin-tasks.ts). The server lists them only for people who may start a run (tenant admins; workspace admins see `reindex` and `sync_source`), never for service keys; the service checks again per call. `reindex` with `connectorId` re-processes one source, without it every source (tenant admins); unchanged documents are processed too (forced full sync). `retag` assigns keywords and document types of every document anew, like "Re-tag everything" in the web app. `sync_source` is the bulk import: a full run of one source in which new and changed documents are imported, unchanged ones skipped and removed ones deleted, e.g. after many files landed in an S3 bucket. Each run asks for confirmation first, with the number of documents and an estimate (documents × 2 s), see [Elicitation](#elicitation). The run is a task (`kind` `reindex`, `retag`, `sync`) with a 7-day `ttlMs`, audited as `task.<kind>`; its result lists the sync counts per source (`runs`).
- **`wiki_save_page`** asks for confirmation when the client can elicit (FR-WIK-11); other clients save at once as before.

Note: `wiki_save_page` has no `attributes` input, so a save writes only the title into the frontmatter and drops other properties of the page.

Note: PRD FR-WIK-11 names `wiki_create_page` and `wiki_update_page`. The code (and ARCHITECTURE.md) has `wiki_list_spaces` and one `wiki_save_page`.

## Tasks extension

Extension `io.modelcontextprotocol/tasks` (FR-MCP-08/09). SDK v2 does not implement it, so [tasks.ts](../../apps/mcp/src/tasks.ts) answers these requests before they reach the SDK. The server reads the POST body once, passes task requests to this layer and everything else to the SDK.

### `research` as a task

If a `tools/call` for `research` declares the tasks extension in its per-request client capabilities (`params._meta`), the server:

1. Creates a row in `mcp_tasks` (Postgres) with owner, kind `research`, input (query and the caller's readable workspaces) and `ttlMs` 24 hours. The task exists durably before the answer.
2. Sends a job to the pg-boss queue `task`.
3. Answers with a `CreateTaskResult`:

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "result": {
    "resultType": "task",
    "taskId": "…",
    "status": "working",
    "createdAt": "…",
    "lastUpdatedAt": "…",
    "ttlMs": 86400000,
    "pollIntervalMs": 3000
  }
}
```

Without the declaration, `research` runs synchronously. Invalid arguments fall through to the SDK's normal tool error.

### Task methods

| Method         | Params                     | Answer                                                                                                                                                                                                             |
| -------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tasks/get`    | `taskId`                   | `resultType: "complete"` plus the task. When `completed`, `result` is the finished `CallToolResult` inline; when `failed`, `error` with code `-32603`                                                              |
| `tasks/update` | `taskId`, `inputResponses` | `resultType: "complete"`. Answers the confirmation of an admin run in `input_required`: `accept` with `confirm: true` queues the job, anything else cancels the task. Other keys and tasks not waiting are ignored |
| `tasks/cancel` | `taskId`                   | `resultType: "complete"`. Sets the task to `cancelled` if it is still `working` or `input_required`                                                                                                                |

- A task belongs to its caller. A foreign or unknown `taskId` gives JSON-RPC error `-32602`.
- Statuses: `working`, `input_required`, `completed`, `failed`, `cancelled`. A finished task does not change again. A cancel during the last step wins: the worker drops its result.
- Rows and jobs are both in Postgres, so any MCP instance answers for any task.
- The worker checks the owner's current memberships before it runs the research. When the group sync removes a membership, open tasks of that user are cancelled (FR-IAM-08).
- People see their tasks in the web app under "My access" → "My tasks" and can cancel them there (`/api/tasks`).
- `pollIntervalMs` depends on the kind: 3 s for `research`, 10 s for admin runs. Admin runs report progress in `statusMessage` (`2/5: Handbuch`).

### Admin runs as tasks

`reindex`, `retag` and `sync_source` with the tasks extension declared:

| Client declares         | `confirm` argument | Answer                                                                                                                          |
| ----------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| tasks and `elicitation` | ignored            | `CreateTaskResult` with `status: "input_required"` and `inputRequests.confirm`; no job yet. `tasks/update` confirms or declines |
| tasks only              | `true`             | `CreateTaskResult` with `status: "working"`; job queued                                                                         |
| tasks only              | missing            | Falls through to the tool: text with the question, nothing started                                                              |

A task in `input_required` shows its question on every `tasks/get` (`inputRequests`). On `tasks/update` the server checks the rights again, switches the task to `working` once (`TaskStore.resume`, a conditional update, so two answers queue one job) and queues the job. A declined task is `cancelled`. The worker never runs a task that is not `working`.

### Notifications

The server does not support `subscriptions/listen` / `notifications/tasks` (optional in the spec). It is stateless and answers JSON, tasks are rows in Postgres updated by the worker, and a listen stream would need a held SSE connection per client plus an event fan-out across MCP instances; the SDK's listen router only knows list-changed and resource events. Clients poll `tasks/get` with `pollIntervalMs`.

## Elicitation

Form-mode elicitation (FR-MCP-10) in the 2026-07-28 style, in [elicit.ts](../../apps/mcp/src/elicit.ts): no server-to-client request, but an `input_required` result that the client answers by retrying the call with `inputResponses` (multi-round-trip, `inputRequired(...)` of SDK 2.4), or, for a task, an `input_required` task answered with `tasks/update`. The only question is a flat confirmation:

```json
{
  "resultType": "input_required",
  "inputRequests": {
    "confirm": {
      "method": "elicitation/create",
      "params": {
        "mode": "form",
        "message": "Quelle „Handbuch“ neu indexieren: 120 Dokumente …, geschätzt 4 Min. Starten?",
        "requestedSchema": {
          "type": "object",
          "properties": { "confirm": { "type": "boolean", "title": "Bestätigen" } },
          "required": ["confirm"]
        }
      }
    }
  }
}
```

| Client                                                        | Admin runs                                                                                             | `wiki_save_page`   |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------ |
| 2026-07-28 with `elicitation` in `_meta` client capabilities  | Asks; the accepted retry starts the task (`{ started, taskId }`), a decline starts nothing             | Asks before saving |
| 2026-07-28 without `elicitation`, and every 2025-11-25 client | Without `confirm: true`: text with the question, document count and estimate; with it: the task starts | Saves at once      |

- A client that can elicit always asks its user: `confirm: true` from the model does not skip the dialog there.
- The server checks the capability itself (`elicitation: {}` or `elicitation.form`), because the SDK refuses an embedded request the client did not declare (`-32021`). On the stateless 2025 path the SDK cannot send server-to-client requests, so those clients use `confirm`.
- The answer comes from the client and only confirms; rights are checked by the service when the task is created and again when it is confirmed. No secrets are ever asked for.
- Not built: asking for a workspace or source when a search is ambiguous (FR-MCP-10) and URL-mode elicitation for third-party consent (FR-MCP-11).

## Skills extension

The server ships two standard skills (FR-MCP-06) and serves the skills of the tenant next to them (FR-MCP-07). The standard skills live as files in code (`memorySkillFiles` in [skills.ts](../../apps/mcp/src/skills.ts)), so they are part of the bundle. Clients get all skills through `skills/list` and `skill://<name>/SKILL.md`. A skill only explains how to use the tools; it sees no data of its own.

| Skill                    | Content (German in the code)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wissensbasis-recherche` | How to research: write a standalone query, call `search` (default 10 hits) with filters only when the question suggests them (`tags`, `documentTypes`, `languages`, `from`/`to`, `sourceIds` from `list_sources`, `kbIds` from `list_knowledge_bases`), search again with synonyms on weak hits, read details with `get_document`, use `research` for large questions. Answer rules: only what the hits say, cite `[n]` in the text and list the sources as `[n] [Titel](Link)`, say openly when nothing was found, name both sources when they conflict. Wiki: read with `wiki_get_page`, keep the ETag, save with `wiki_save_page`, never overwrite unread content |
| `schlagworte-nutzen`     | Use `list_tags` and `filters.tags` to narrow a search. Several tags act as OR. Search without the filter if the tag finds nothing. Use the spelling from `list_tags`; never invent tags                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

### Tenant skills

Tenant admins maintain their own skills in the web app under Verwaltung → MCP-Skills (`/admin/skills`) or through `/api/admin/skills` ([11-rest-api.md](11-rest-api.md)). Tenant = instance (FR-MCP-04).

- Stored in the app database, settings entry `mcpSkills` (`{ skills: [{ name, description, body, updatedAt, updatedBy }] }`), service `SkillService` in [skills.ts](../../packages/services/src/skills.ts). Changes are audited as `skill.save` / `skill.delete`.
- Admins edit name, description and body only; the server writes the frontmatter itself (`name`, `description` as a quoted YAML string). So a tenant skill has no `allowed-tools`, no scripts and no further files.
- Limits (`TENANT_SKILL_LIMITS` in [skills.ts](../../packages/shared/src/skills.ts)): at most 20 skills; name `a-z0-9` with single hyphens, up to 64 characters; description one line, 1–1024 characters; body 1–32,000 characters, no control characters, must not start with `---`. The names of the standard skills are reserved (409 `reserved`).
- Every MCP request reads the entry (one row); the catalog of standard + tenant skills is cached per content (`name@updatedAt`), so a change reaches the next request on every instance. A stored skill the SDK refuses drops the tenant skills for that catalog and logs `mcp.tenant_skills_invalid`; the standard skills always stay.
- The server sends no `resources/list_changed` when skills change (stateless, see Notifications); clients list again.

## Discovery

`server/discover` is answered by the SDK. It reports the server info, the `tools` capability and the extensions (tasks, skills). Clients on 2025-11-25 use `initialize` through the legacy path instead.

## One service layer

```mermaid
flowchart LR
  MCP[apps/mcp tools] --> S[packages/services]
  API[apps/api REST] --> S
  W[apps/worker tasks] --> S
  S --> R[(RAG DB: Retriever)]
  S --> A[(App DB: memberships, wiki)]
```

Tools resolve the principal once per request and pass it to the service functions. The same rights checks apply as in the REST API (`searchableWorkspaces`, wiki `mayRead`/`mayWrite`).

## Connecting clients

The web app shows the server URL (`<MCP_PUBLIC_URL>/mcp`), the person's keys and step-by-step guides under "My access" ("Mein Zugang", route `/profile`). A freshly created key is filled into the URLs and examples. If `MCP_PUBLIC_URL` is not set, the page says so.

In the examples, `https://kb.example.de/mcp` stands for the server URL and `kb_pk_…` for a personal key.

Step-by-step for Claude and Codex, with team setup and troubleshooting: [Use yacRag in Claude and Codex](../howtos/claude-codex.md).

### Claude (claude.ai, Claude Desktop)

1. Settings → Connectors → "Add custom connector".
2. Any name, e.g. "Knowledge". URL with the key in the path; leave the advanced settings empty:
   `https://kb.example.de/mcp/kb_pk_…`
3. "Add". In the chat, turn on the connector via "+" → Connectors.

The URL contains the key: do not share it, revoke the key if it leaks. In Team and Enterprise organisations an owner sets up connectors for everyone; a personal key must not be entered there, or all members would use that person's rights.

### Claude Code

```bash
claude mcp add --transport http knowledge https://kb.example.de/mcp --header "Authorization: Bearer kb_pk_…"
```

### ChatGPT

1. Settings → Apps → Advanced settings → turn on "Developer mode".
2. Under Apps, "Create app", any name, URL `https://kb.example.de/mcp/kb_pk_…`.
3. Authentication "No authentication", create.
4. In the chat, turn on the app via "+" → Developer mode.

Depending on the plan, developer mode is only partly available; in Business, Enterprise and Edu workspaces an admin must enable it.

### GitHub Copilot in VS Code

Create `.vscode/mcp.json` (one project) or open "MCP: Open User Configuration" (all projects):

```json
{
  "inputs": [{ "type": "promptString", "id": "kb-key", "description": "yacRag MCP key", "password": true }],
  "servers": {
    "knowledge": {
      "type": "http",
      "url": "https://kb.example.de/mcp",
      "headers": { "Authorization": "Bearer ${input:kb-key}" }
    }
  }
}
```

Start the server; VS Code asks for the key once and stores it. In Copilot Chat switch to agent mode; the tools appear under "Configure Tools". VS Code does not declare the tasks extension, so it uses `research` synchronously or `start_research` / `get_task`.

### Open WebUI

Step-by-step with screenshots, Keycloak and a tool for one knowledge base: [Use yacRag in Open WebUI](../howtos/openwebui.md).

1. Admin Settings → External Tools ("Integrations" in some versions) → add a connection.
2. Type "MCP (Streamable HTTP)", URL `https://mcp.kb.example.de/mcp`.
3. Authentication "Bearer", the key. The check button next to the URL must report "Verbindung erfolgreich".
4. Save, and turn on the tool in the chat: **+** → Werkzeuge → the connection. The switch applies to one chat only.

To have the tool in every chat and used without being asked, edit the model under Workspace → Models: tick the connection under Tools, set Advanced Params → Function Calling to "Native", and add a system prompt such as "Answer questions about our products and internal topics with the knowledge platform first". Small models (e.g. gpt-5-mini) otherwise often answer from their own knowledge or ask back instead of searching.

The hits of `search` appear as cards under the tool call (MCP App, see `search` above); nothing to switch on.

Open WebUI needs a fixed `WEBUI_SECRET_KEY` in its environment. Without it the container generates a new key in `/app/backend/.webui_secret_key` on every start; that file is outside the data volume, so every restart signs everyone out and breaks what is signed with the key, including the bindings of MCP Apps (widgets, `text/html;profile=mcp-app`), which Open WebUI refuses to render without a stable key. Set it once as a random value (`openssl rand -hex 32`) and never change it afterwards.

With login through the same IdP, Open WebUI can pass the person's own access token instead of a key: authentication "OAuth" on the connection. The Open WebUI client in the IdP needs an audience mapper for the platform's client ID (Keycloak: mapper type "Audience", included client audience `kb-web`, added to the access token), otherwise the MCP server rejects the token. Each person then sees only their own workspaces.

A connection with a key in Open WebUI applies to everyone allowed to use the tool there, and they all see what the key's owner sees. For a shared setup, use a service key with scope `mcp`, the needed read scopes and the right workspaces, created by a tenant admin.

## Related

- Search path: [07-search.md](07-search.md)
- Research and chat: [08-chat-research-drafts.md](08-chat-research-drafts.md)
- Wiki: [09-wiki.md](09-wiki.md)
- Keys, scopes, memberships: [10-auth-and-permissions.md](10-auth-and-permissions.md)
- Worker queue `task`: [14-worker-and-jobs.md](14-worker-and-jobs.md)
