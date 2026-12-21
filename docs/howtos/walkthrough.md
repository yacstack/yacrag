---
title: Walkthrough of every screen
summary: A tour of the yacRag web app with a screenshot of every screen, from sign-in and chat to every administration page and the instance settings.
tags: [yacrag, howto, walkthrough, web-app, administration]
language: en
---

# Walkthrough of every screen

This tour shows every screen of the web app, in the order people meet them: sign-in, chat and search, documents and wiki, then the administration.

The screenshots come from a demo instance of the fictional company Acme with three workspaces (Company, Sales, Engineering), a few uploaded documents, a small wiki and two knowledge bases. They show the English interface in the light theme, signed in as the local admin, who sees every menu. Members see the same pages without the administration.

Details of each page, its routes and the API calls behind it are in [Web app](../kb/13-web-app.md).

## Contents

1. [Sign in](#1-sign-in)
2. [Chat](#2-chat)
3. [Search](#3-search)
4. [Documents](#4-documents)
5. [Media](#5-media)
6. [Wiki](#6-wiki)
7. [Search lab](#7-search-lab)
8. [Your own pages](#8-your-own-pages)
9. [Administration of a workspace](#9-administration-of-a-workspace)
10. [Global administration](#10-global-administration)
11. [Instance settings](#11-instance-settings)

## 1. Sign in

The sign-in page shows the instance name and one button for the company's identity provider (here Keycloak; with Entra ID it says "Sign in with Microsoft"). "Admin password" opens the form for the local admin, the emergency access for the first setup and for outages of the identity provider. The language switch below applies until the person chooses a language in their preferences.

![Sign-in page with the Keycloak button and the admin password](walkthrough/01-login.jpg)

After sign-in a person only sees the workspaces of their IdP groups. Without a matching group they get the message that their account is not assigned to a workspace. See [Single sign-on with Keycloak](keycloak-sso.md) and [Entra ID](entra-sso.md). With [local accounts](local-accounts.md) the page asks for e-mail address and password instead of, or below, that button.

## 2. Chat

The chat is the start page. The **workspace selector** at the top chooses the workspace (or "All workspaces"). The sidebar lists the knowledge bases of the workspace as groups: "All content" holds everything, every other knowledge base only its sources, folders and wiki spaces. Each group has its chat history and links to documents, wiki, media and search, all limited to that knowledge base.

![New chat in the knowledge base Employee handbook](walkthrough/02-chat-new.jpg)

Below the question field:

- **Knowledge base chips:** where the answer searches. A chosen chip is filled.
- **All sources:** narrows the search to sources, document types, keywords or dates.
- **Document:** asks about one document only.
- **Model:** the language model of this chat, from the models the admin allows.

The answer cites its sources with numbers. "6 sources" opens the list; a number opens the passage and the original. Below the answer: rating, a new answer, and "Turn into document", which writes a draft from the answer that can go into the wiki later.

![Answer with numbered sources](walkthrough/03-chat-answer.jpg)

If nothing fits, the chat says so instead of guessing. Without a language model it answers with passages from the sources.

## 3. Search

The search shows hits instead of an answer. It combines BM25 (wording) and vectors (meaning). Each hit shows title, document type, file type, language, source, path, heading and date, the passage with the search words marked, and the keywords of the document. The score on the right is the merged rank (RRF).

The filters on the left count the hits per source, document type, keyword, file type and date. A click on a keyword in a hit filters by it. "Fine-tuning" opens the weights of the hybrid search for this one search.

![Search with filters and hits](walkthrough/04-search.jpg)

## 4. Documents

"My documents" lists the files uploaded into the workspace and, when the workspace has website sources, their pages. **Upload documents** first asks "Which knowledge base?": the files go into the chosen knowledge base, or into none ("All content" only). Upload stays locked until a choice is made. "From URL" loads a file from a public address.

![My documents with the knowledge base choice](walkthrough/05-documents.jpg)

A click on a title opens the **document page**: the standard attributes A01 to A25 (author, version, keywords, source, summary, language, document type, chunking and more), "Open original", "Edit attributes" for keywords and type, and for workspace admins the chunks with their position in the document.

![Document page with attributes and chunks](walkthrough/06-document.jpg)

## 5. Media

Media lists images, audio and video as a tree by source and folder. Images are read by OCR, audio and video are transcribed; the text and a description of the image can be searched. The upload bar works like the one of "My documents".

![Media with an image, its OCR description and status](walkthrough/07-media.jpg)

## 6. Wiki

The wiki holds knowledge that has no other source. A workspace has one or more **spaces**; "+ Space" creates one (workspace admins).

![List of wiki spaces](walkthrough/08-wiki.jpg)

A space has a tree of folders and pages. Every space has a start page. "New page" and "New folder" add to the tree; pages are moved by drag and drop, more actions are on right-click or "…".

![Start page of a wiki space with the page tree](walkthrough/09-wiki-space.jpg)

Pages are Markdown. `[[wikilinks]]` link to other pages, and the backlinks show which pages link here. "Versions" lists every saved version with author and time and restores an old one. Every member reads and writes pages; AI clients write through MCP.

![Wiki page with backlinks](walkthrough/10-wiki-page.jpg)

## 7. Search lab

The search lab compares settings of the hybrid search side by side, for workspace and tenant admins. Column A is the default, column B starts with a doubled BM25 weight; "+ Column" adds up to four. Each column has its own weights, candidates, minimum similarity and reranker switch. "Like the chat" uses the settings the chat uses; the save icon of a column stores it as the default.

![Search lab with two columns](walkthrough/11-search-lab.jpg)

See [Search and answers (RAG)](rag.md) for what each value does.

## 8. Your own pages

The icons at the bottom of the sidebar open the person's own pages.

**Jobs & tasks** lists the person's own jobs: MCP tasks of AI clients (research, admin runs) and jobs started in the web app, such as re-tagging. Sync runs are in the sync history of the sources.

![Jobs and tasks](walkthrough/12-tasks.jpg)

**Preferences** set how answers look (language, length, style), personal instructions for every chat, the default workspace, filters and model, and the theme and interface language. They also show how long chats are kept, and export or delete one's own chats and data.

![Preferences](walkthrough/13-preferences.jpg)

**My access** lists the person's workspaces and roles and the address of the MCP server. People who signed in through the identity provider create their personal MCP key here and find guides for Claude, ChatGPT, Copilot and Open WebUI. The local admin has no MCP key. See [MCP server](../kb/12-mcp.md) and [Use yacRag in Open WebUI](openwebui.md).

![My access and MCP](walkthrough/14-my-access.jpg)

## 9. Administration of a workspace

"Administration" in the sidebar opens two groups. **Workspace "Company"** follows the workspace chosen at the top: sources, knowledge bases, members and analytics. Workspace admins see this group for their workspaces.

### Sources

The overview lists the sources of the workspace with type, sign-in, document count, last sync and status, and the actions "Sync now", "Full", "Test", "Pause" and delete. The built-in sources "Uploads" and "Wiki" are always there. The upload bar at the top uploads straight into "Uploads".

![Sources of the workspace](walkthrough/15-admin-sources.jpg)

**+ Add source** starts the wizard: type, connection, scope, workspace and permissions (including the knowledge bases the source goes into), chunking and schedule. Types marked "Experimental" are only offered to super admins. See [Connectors](../kb/06-connectors.md).

![Add source: choose the type](walkthrough/16-admin-source-new.jpg)

A click on a source opens its page: overview, last run, colour of its chips in the chat, its keywords and its documents. For "Uploads" the upload bar is here too.

![Page of the source Uploads](walkthrough/17-admin-source-uploads.jpg)

The tab **Sync history & errors** shows the runs of all sources with added, changed and deleted documents and errors, and the documents that failed.

![Sync history and errors](walkthrough/18-admin-sync.jpg)

### Knowledge bases

A knowledge base groups whole sources, folders of sources and wiki spaces of a workspace under one name and colour. "All content" is the standard knowledge base with everything. The pencil edits contents, colour, title and primary colour; "+ New knowledge base" adds one. In the chat each knowledge base is a chip.

![Knowledge bases of the workspace](walkthrough/19-admin-knowledge-bases.jpg)

### Members

**People** lists who has access to the workspace through their groups. Nobody is added here: memberships come from the identity provider, and "Sync now" runs the group sync at once instead of waiting up to 15 minutes. In this demo nobody has signed in through the identity provider yet, so the list is empty.

![Members of the workspace](walkthrough/20-admin-members.jpg)

**Invitations** grant a role in the workspace to an e-mail address. The role applies when the person signs in; with Keycloak the invitation can create the account.

![Invitations into the workspace Sales](walkthrough/21-admin-invites.jpg)

### Analytics

Analytics lists the chat questions and answers of the workspace without the names of the people who asked, with rating, sources and a category the AI chooses. It counts only after a tenant admin switches it on (see [Instance settings](#11-instance-settings)) and only for workspaces and knowledge bases with analytics switched on. "Export CSV" downloads the list.

![Analytics with one categorised question](walkthrough/22-admin-analytics.jpg)

## 10. Global administration

The group **Global** applies to the whole instance. Workspace admins see their own workspaces there; everything else is for tenant admins.

### Workspaces

All workspaces with their member and admin groups, number of sources and people. "+ Workspace" creates one, optionally with a first admin invited by e-mail.

![Workspaces](walkthrough/23-admin-workspaces.jpg)

### Users: groups and roles

**Groups** maps groups of the identity provider to a workspace and role (member or workspace admin) or to an instance role (tenant admin, workspace creator). With Shibboleth the group is an attribute value mapped to a group in Keycloak.

![Group mappings](walkthrough/24-admin-groups.jpg)

**Roles** grants instance roles to single e-mail addresses, for people outside the mapped groups.

![Roles by e-mail](walkthrough/25-admin-roles.jpg)

### Keywords and document types

The most frequent keywords of all workspaces; a click searches the documents with that keyword. "Re-tag everything" assigns the keywords again with the current prompt. On the right the document types the AI chooses from, with labels per interface language.

![Keywords and document types](walkthrough/26-admin-tags.jpg)

### API

Service keys for integrations without a person, bound to workspaces and scopes (`search:read`, `wiki:read`, `wiki:write`, `ingest:write`, `mcp`) and valid for at most a year. The key is shown once; only a hash is stored. Below: webhooks per source and the links to the API documentation. See [REST API](../kb/11-rest-api.md).

![Service keys](walkthrough/27-admin-api.jpg)

### MCP skills

Instructions for AI clients connected through MCP: which tool to use when and how to search well. The two standard skills are always there; up to 20 own skills can be added.

![MCP skills](walkthrough/28-admin-skills.jpg)

### Audit

Every write action with time, who, origin (web, API, MCP, service key), action, object and details, filterable and exportable as CSV.

![Audit log](walkthrough/29-admin-audit.jpg)

## 11. Instance settings

The settings are split into five tabs. Each tab saves on its own; a dot on a tab marks unsaved changes.

**General:** the sign-in method (read-only, from the environment), the instance name shown top left, on the sign-in page and as the name of the MCP server; primary and link colours for light and dark, font and corners; how long chats are kept.

![Settings: General](walkthrough/30-settings-general.jpg)

**Chat & AI:** the chat models people may choose and the default model, the chat system prompt, and the prompts for keywords, summaries, document types, analytics categories, OCR and research. "Default" marks a prompt that was not changed.

![Settings: Chat and AI](walkthrough/31-settings-chat.jpg)

**Search & index:** the default weights of the hybrid search, the default chunking strategy, the document types and the metadata that is never stored. See [Choose and change chunking](chunking.md).

![Settings: Search and index](walkthrough/32-settings-search.jpg)

**Analytics:** switches the analytics on for the instance and sets the categories the AI sorts questions into.

![Settings: Analytics](walkthrough/33-settings-analytics.jpg)

**Sources:** source types that can be switched off for the whole instance, and the allowed and blocked domains for sources that workspace admins connect themselves.

![Settings: Sources](walkthrough/34-settings-sources.jpg)

## See also

- [Set up an instance](setup.md)
- [Web app](../kb/13-web-app.md): every page with its route and rights
- [Auth and permissions](../kb/10-auth-and-permissions.md): roles and what each may do
- [Use yacRag in Open WebUI](openwebui.md)
