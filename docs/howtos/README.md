---
title: How-to guides
summary: Index of the task-oriented guides for administrators and operators who set up and run a yacRag instance.
tags: [yacrag, howto, index, operations]
language: en
---

# How-to guides

Step-by-step guides for administrators and operators who set up and run an instance. They tell you what to do; the [knowledge base](../kb/README.md) explains how the parts work.

| Guide                                           | Task                                                                                                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [Set up an instance](setup.md)                  | Configure, start and verify a new instance, from `.env` to the first source and the MCP endpoint                                              |
| [Set up the database](db.md)                    | Why Postgres; RAG database, pg-boss and app database; own or managed Postgres, several tenants on one server, embedding model change, backups |
| [Single sign-on with Keycloak](keycloak-sso.md) | Realm, clients, mappers, group sync and group mappings; other apps on the same Keycloak                                                       |
| [Single sign-on with Entra ID](entra-sso.md)    | App registration, groups claim, Graph permission for group sync, group mappings                                                               |
| [Use yacRag in Open WebUI](openwebui.md)        | MCP connector with a key or with Keycloak, an Open WebUI tool and model for one knowledge base                                                |
| [Connect a LiteLLM proxy](litellm.md)           | Chat and embedding models through LiteLLM, virtual key, chat model selection                                                                  |
| [Choose and change chunking](chunking.md)       | Strategies, rules per path or file type, re-indexing, checking the chunks                                                                     |
| [Search and answers (RAG)](rag.md)              | How a question becomes an answer, the tuning settings, use through web chat and MCP, checking quality                                         |
