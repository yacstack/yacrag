---
title: How-to guides
summary: Index of the task-oriented guides for administrators and operators who set up and run a yacRag instance.
tags: [yacrag, howto, index, operations]
language: en
---

# How-to guides

Step-by-step guides for administrators and operators who set up and run an instance. They tell you what to do; the [knowledge base](../kb/README.md) explains how the parts work.

| Guide                                             | Task                                                                                                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [Set up an instance](setup.md)                    | Configure, start and verify a new instance, from `.env` to the first source and the MCP endpoint                                               |
| [Walkthrough of every screen](walkthrough.md)     | Every page of the web app with a screenshot: sign-in, chat, search, documents, media, wiki, search lab, own pages, administration and settings |
| [Set up the database](db.md)                      | Why Postgres; RAG database, pg-boss and app database; own or managed Postgres, several tenants on one server, embedding model change, backups  |
| [Single sign-on with Keycloak](keycloak-sso.md)   | Realm, clients, mappers, group sync and group mappings; other apps on the same Keycloak                                                        |
| [Single sign-on with Entra ID](entra-sso.md)      | App registration, groups claim, Graph permission for group sync, group mappings                                                                |
| [Local accounts](local-accounts.md)               | Sign-in with e-mail and password without an identity provider: SMTP, invitations, self-registration, password reset, Mailpit                   |
| [Use yacRag in Open WebUI](openwebui.md)          | MCP connector with a key or with Keycloak, an Open WebUI tool and model for one knowledge base                                                 |
| [Use yacRag in Claude and Codex](claude-codex.md) | claude.ai, Claude Desktop, Claude Code and Codex (CLI, IDE, app) through MCP with a personal key                                               |
| [Connect a LiteLLM proxy](litellm.md)             | Chat and embedding models through LiteLLM, virtual key, chat model selection                                                                   |
| [Choose and change chunking](chunking.md)         | Strategies, rules per path or file type, re-indexing, checking the chunks                                                                      |
| [Search and answers (RAG)](rag.md)                | How a question becomes an answer, the tuning settings, use through web chat and MCP, checking quality                                          |
