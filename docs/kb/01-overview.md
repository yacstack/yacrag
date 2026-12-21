---
title: Overview of yacRag
summary: What the platform does, the building blocks of one instance, the core concepts and the decisions that shape the code.
tags: [yacrag, overview, architecture, concepts]
language: en
---

# Overview of yacRag

yacRag ("Wissensplattform") is a source-available knowledge platform with retrieval-augmented generation (RAG). It reads documents from many sources, keeps them in sync, tags them with keywords (from the source and from the AI) and makes them findable through a hybrid search (vectors + BM25) in Postgres. People use it through a web app with chat, search, documents and an own wiki. External AI clients (Claude, ChatGPT, Copilot, Open WebUI) use it through an MCP server. Access follows workspaces, and workspace membership comes from groups in Keycloak or Entra ID.

yacRag is published by efec AG under the yacRag License: free for use inside your own organization, and for public universities including their projects and operation in university data centres; hosting it for others, reselling it, processing customers' data as a paid service or renaming it needs a commercial license.

Requirements and the technical design live in internal documents (German, not published); code comments and this knowledge base refer to their IDs (`FR-…`, `NFR-…`, decision IDs). This knowledge base explains the running code in English, one topic per file.

## What one instance contains

One instance serves exactly one tenant (decision F). Every tenant gets its own Docker stack built from the same images.

```mermaid
flowchart LR
  Browser --> Web[apps/web<br/>UI, proxies /api]
  Web --> API[apps/api<br/>REST, login, chat, wiki, push]
  AI[External AI client] --> MCP[apps/mcp<br/>MCP server]
  Agent[apps/sync-agent<br/>on a user's machine] --> Web
  Worker[apps/worker<br/>pg-boss jobs]

  API --> RAG[(RAG DB<br/>Postgres 18<br/>pgvector, pg_textsearch, pg-boss)]
  API --> APP[(App DB<br/>Postgres 18 or MySQL 9)]
  API --> S3[(S3 bucket / prefix)]
  MCP --> RAG & APP
  Worker --> RAG & APP & S3
  Worker --> Sources[SharePoint, BookStack, Moodle,<br/>Web, S3, folders, Git]
  API & Worker & MCP --> LLM[LLM and embedding provider]
  Web -. OIDC .-> IdP[Keycloak / Entra ID]
  Worker -- group sync --> IdP
```

| Part              | Port | Job                                                                                                                                   |
| ----------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`        | 3010 | User interface; forwards every `/api/*` request to the API, so the browser talks to one origin only                                   |
| `apps/api`        | 3011 | REST API, login, chat streaming, wiki, push API, administration; runs the migrations and the first-start seed                         |
| `apps/worker`     | –    | Background jobs: syncs, ingest, group sync, cleanup, retention, tasks                                                                 |
| `apps/mcp`        | 3012 | MCP server (Streamable HTTP at `/mcp`)                                                                                                |
| `apps/sync-agent` | –    | CLI `yacrag-agent` that pushes local folders and Obsidian vaults                                                                      |
| `packages/*`      | –    | Shared libraries: `services` (business logic used by api, mcp and worker), `core`, `connectors`, `auth`, `db-rag`, `db-app`, `shared` |

Details: [Repository layout](02-repository.md).

## Core concepts

| Concept            | Meaning                                                                                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instance / tenant  | One deployment = one customer. There is no tenant ID in the code.                                                                                                                 |
| Workspace          | A team area inside the instance and the unit of read access. Every member reads everything in it (decision C3).                                                                   |
| Group mapping      | Links an IdP group to a workspace role (member, admin) or an instance role (tenant admin, workspace creator). Without a mapping a user sees nothing (deny by default).            |
| Source (connector) | A configured connection to SharePoint, BookStack, Moodle, a website, S3, a folder, Git, the sync agent, the wiki or the push API. A source is assigned to one or more workspaces. |
| Document           | One item from a source with standard attributes A01–A25 (title, author, language, tags, source, …).                                                                               |
| Chunk              | A piece of a document with its embedding and BM25 index entry; the unit the search returns.                                                                                       |
| Keywords           | Free tags of a document: from the source, plus up to 5 the AI assigns at import.                                                                                                  |
| Wiki               | The platform's own wiki: spaces per workspace, pages as Markdown in S3.                                                                                                           |
| Draft              | A Markdown document the AI writes in a chat; private until a person adopts it into the wiki.                                                                                      |
| Service key        | API key bound to workspaces and scopes, for integrations (push API, search, MCP).                                                                                                 |
| Personal key       | A person's own MCP key (`kb_pk_…`) that acts with that person's current rights.                                                                                                   |

Full list: [Glossary](glossary.md).

## Main flows

1. **Ingest:** the worker syncs each source on a schedule, extracts text, chunks, embeds and tags it, and writes documents and chunks to the RAG database. See [Ingest pipeline](05-ingest-pipeline.md), [Connectors](06-connectors.md), [Worker and jobs](14-worker-and-jobs.md).
2. **Search:** the API reads the caller's workspaces from the app database and runs one SQL query that filters by workspace before ranking, combining vector and BM25 results with Reciprocal Rank Fusion. See [Search](07-search.md).
3. **Chat:** search, then an LLM answer with numbered sources, streamed as Server-Sent Events. See [Chat, research and drafts](08-chat-research-drafts.md).
4. **Wiki:** pages are written to S3, structured in the app database and indexed right away. See [Wiki](09-wiki.md).
5. **Login and rights:** OIDC with Keycloak or Entra, groups become memberships. See [Auth and permissions](10-auth-and-permissions.md).
6. **Integrations:** REST with service keys and the MCP server. See [REST API](11-rest-api.md) and [MCP server](12-mcp.md).

## Decisions that shape the code

| ID     | Decision                                                                                                                   | Effect in the code                                                                             |
| ------ | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| A1, A2 | Own build in TypeScript, stack like the product catalog (Hono, Zod, better-auth, TanStack Start, pnpm) but without Drizzle | Hand-written SQL; better-auth only for the OIDC round trip                                     |
| C3     | Workspace is the unit of rights                                                                                            | No per-document ACLs; the workspace filter sits inside the SQL query                           |
| D1     | Postgres with pgvector and pg_textsearch for RAG                                                                           | Fusion is built in SQL; a later switch to Qdrant stays possible behind the retriever interface |
| D3     | Two databases: RAG + jobs always Postgres, app data Postgres or MySQL                                                      | No joins or transactions across both; app SQL only in `packages/db-app`, in two dialects       |
| E1     | Thin own interfaces plus Vercel AI SDK                                                                                     | Providers chosen by configuration                                                              |
| F      | One stack per tenant                                                                                                       | Separate schema, bucket prefix and IdP config per instance                                     |
| G1–G3  | Local folders via sync agent, server path and Git                                                                          | Three ways behind one connector interface                                                      |
| H1     | Shibboleth only through Keycloak as broker                                                                                 | No SAML code in the platform                                                                   |
| I1     | Wiki pages as Markdown in S3 are the original                                                                              | App DB holds structure and versions, RAG DB the index                                          |

## Where to go next

| Question                           | File                                       |
| ---------------------------------- | ------------------------------------------ |
| Where is what in the repo?         | [02-repository.md](02-repository.md)       |
| Which environment variables exist? | [03-configuration.md](03-configuration.md) |
| What is stored where?              | [04-data-model.md](04-data-model.md)       |
| How do I run it locally and test?  | [17-development.md](17-development.md)     |
| How is it deployed and operated?   | [16-operations.md](16-operations.md)       |
