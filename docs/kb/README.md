---
title: yacRag knowledge base
summary: Index of the English documentation that explains how the yacRag repository and the running platform work, one topic per file.
tags: [yacrag, index, documentation]
language: en
---

# yacRag knowledge base

This folder explains how the knowledge platform works, from the code. Each file covers one topic and stands on its own, so the platform can index this folder as a source and answer questions about itself.

| #   | File                                                    | Covers                                                                |
| --- | ------------------------------------------------------- | --------------------------------------------------------------------- |
| 01  | [Overview](01-overview.md)                              | What the platform does, parts of an instance, concepts, key decisions |
| 02  | [Repository](02-repository.md)                          | Monorepo layout, apps and packages, dependency rules, tooling         |
| 03  | [Configuration](03-configuration.md)                    | Every environment variable with defaults and validation               |
| 04  | [Data model](04-data-model.md)                          | RAG DB, app DB, migrations, S3 layout                                 |
| 05  | [Ingest pipeline](05-ingest-pipeline.md)                | Sync, extraction, OCR, attributes, chunking, embeddings, tagging      |
| 06  | [Connectors](06-connectors.md)                          | Every source type, its config and change detection                    |
| 07  | [Search](07-search.md)                                  | Hybrid retrieval, filters, Reciprocal Rank Fusion                     |
| 08  | [Chat, research and drafts](08-chat-research-drafts.md) | Chat flow, citations, streaming, research, drafts                     |
| 09  | [Wiki](09-wiki.md)                                      | Spaces, pages, versions, editor, storage and indexing                 |
| 10  | [Auth and permissions](10-auth-and-permissions.md)      | OIDC login, local admin, roles, group mapping, keys                   |
| 11  | [REST API](11-rest-api.md)                              | All routes, auth, push API, OpenAPI                                   |
| 12  | [MCP server](12-mcp.md)                                 | Tools, auth, tasks, skills, client setup                              |
| 13  | [Web app](13-web-app.md)                                | Pages, components, i18n, the /api proxy                               |
| 14  | [Worker and jobs](14-worker-and-jobs.md)                | Every background job and schedule                                     |
| 15  | [Sync agent](15-sync-agent.md)                          | CLI for local folders and Obsidian                                    |
| 16  | [Operations](16-operations.md)                          | Stack, domains, deployment with Coolify, health, pitfalls             |
| 17  | [Development](17-development.md)                        | Local setup, tests, conventions, how to extend                        |
| –   | [Glossary](glossary.md)                                 | Terms and their German UI names                                       |

## In the platform

The Docker image ships this folder, and the API imports it into the wiki space „Plattform-Doku“ of the default workspace at every start. See [Wiki](09-wiki.md) („Platform documentation“). Every file needs valid YAML frontmatter with `title`, `summary`, `tags` and `language`; quote values that contain `: `.

## Related documents

- [README.md](../../README.md): quick start
- [docs/howtos/README.md](../howtos/README.md): step-by-step guides for setting up and running an instance
- [docs/PRD.md](../PRD.md): requirements with IDs (German)
- [docs/ARCHITECTURE.md](../ARCHITECTURE.md): design and rules (German)
- [CHANGELOG.md](../../CHANGELOG.md): changes

## Keeping it current

When code changes behaviour, update the matching file here in the same change. The code is the source of truth; where a file and the code disagree, the code wins and the file is fixed.
