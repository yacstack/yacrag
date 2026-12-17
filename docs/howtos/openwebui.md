---
title: Use yacRag in Open WebUI
summary: Connect Open WebUI to yacRag through the MCP server, with Keycloak (each person's own token) or without it (service or personal key), and build an Open WebUI tool and model that chat with exactly one knowledge base.
tags: [yacrag, howto, open-webui, mcp, keycloak, knowledge-base]
language: en
---

# Use yacRag in Open WebUI

This guide connects [Open WebUI](https://openwebui.com) to an instance, so people can ask questions in Open WebUI and get answers from the platform's documents with source links.

The screenshots come from Open WebUI 0.14 with German interface language. The German labels are given in brackets.

## Choose a way

| Way                                                                | Who sees what                                             | Knowledge base                                                   | Needs                                                |
| ------------------------------------------------------------------ | --------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------- |
| [A. MCP connector with a key](#a-mcp-connector-with-a-key)         | Everyone who may use the connector sees what the key sees | The model picks one, or searches all                             | A service key or a personal MCP key                  |
| [B. MCP connector with Keycloak](#b-mcp-connector-with-keycloak)   | Each person sees their own workspaces                     | The model picks one, or searches all                             | Open WebUI and yacRag signed in through one Keycloak |
| [C. Tool for one knowledge base](#c-a-tool-for-one-knowledge-base) | Like A (service key) or like B (Keycloak token)           | Always the one you set; people only choose the model in the chat | A service key, or Keycloak as in B                   |

Do you need the MCP connector? Only for A and B. Way C talks to the REST API and needs no MCP connector. The ways can be combined: an MCP connector for general questions next to one model per knowledge base.

Use C when people should "chat with the handbook" without thinking about tools: they pick the model `Handbook` in the chat and every search stays inside that knowledge base. With A and B the model decides where to search. It can narrow a search with `filters.kbIds`, but it does not have to.

## Before you start

- Open WebUI 0.14 or newer, with admin rights.
- A fixed `WEBUI_SECRET_KEY` in Open WebUI's environment. Without it every restart signs everyone out and breaks the MCP App cards (see [MCP server](../kb/12-mcp.md#open-webui)).
- The addresses of the instance, here `https://kb.example.de` (web app and REST API) and `https://mcp.kb.example.de/mcp` (MCP server). Under "My access" ("Mein Zugang") the web app shows the MCP address.
- Open WebUI must reach these addresses from its server, not only from the browser. If Open WebUI runs in Docker on the same machine as a local instance, use `http://host.docker.internal:3012/mcp` for MCP and `http://host.docker.internal:3011` for the API (the screenshots use these).
- For way B or C with Keycloak: Open WebUI signs in through the same Keycloak realm as the platform. See [Single sign-on with Keycloak](keycloak-sso.md#other-apps-with-the-same-keycloak-eg-open-webui).

![My access in the web app: MCP server URL](openwebui/01-yacrag-my-access.jpg)

## Find the ID of a knowledge base

Way C needs the ID of the knowledge base. A and B can use it in a system prompt. Ways to find it:

- In the web app, open the knowledge base in the sidebar and click Chat, Documents or Wiki under it. The address ends with `?kb=<id>`.
- With a key that has `search:read`: `GET /api/kbs` lists every knowledge base the key may read.

  ```bash
  curl -s https://kb.example.de/api/kbs -H "Authorization: Bearer kb_sk_…" | jq '.[] | {id, name}'
  ```

- In Open WebUI with an MCP connector: ask "Which knowledge bases are there?". The model calls `list_knowledge_bases` and shows the IDs.

## Create a key

Ways A and C (without Keycloak) need a key. Choose one:

| Key                        | Created by                                                                     | Acts as                                    | Works at     |
| -------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------ | ------------ |
| Service key `kb_sk_…`      | Tenant admin, Administration → API (Verwaltung → API) → "+ Key"                | The workspaces and scopes bound to the key | MCP and REST |
| Personal MCP key `kb_pk_…` | Each person under "My access" (Mein Zugang), only with a company sign-in (IdP) | The person, with their current memberships | MCP only     |

For a shared Open WebUI take a service key. A personal key in a shared connector would give everyone that person's rights, and it does not work for way C, because the REST API refuses personal keys.

Service key settings:

- Name, for example `open-webui`.
- Workspaces: only the workspaces whose knowledge bases Open WebUI should search. Not "All workspaces".
- Scopes: `search:read` (search and documents). Add `mcp` for ways A and B. `wiki:read` only if the model should read whole wiki pages through `wiki_get_page`.
- Expiry date: set one and note it somewhere. The key stops working on that day.

![Create a service key: workspace and scopes search:read and mcp](openwebui/02-yacrag-service-key.jpg)

The key is shown once. Copy it into a password manager or straight into Open WebUI.

![The new key, shown only once](openwebui/03-yacrag-service-key-created.jpg)

## A. MCP connector with a key

1. Open WebUI: Admin settings → Integrations (Einstellungen → Integrationen). Next to "Connectors" (Konnektoren) click **+** → **MCP**.

   ![Integrations: add a connector of type MCP](openwebui/04-owui-integrations.jpg)

2. Fill in the dialog:

   | Field                              | Value                                                                 |
   | ---------------------------------- | --------------------------------------------------------------------- |
   | Type (Typ)                         | MCP Streamable HTTP (preset)                                          |
   | Name                               | What people see in the chat, e.g. `Knowledge`                         |
   | Connection ID (Verbindungs-ID)     | Short and unique, e.g. `yacrag`. Two connections must not share an ID |
   | Description (Beschreibung)         | Helps the model choose the tool, e.g. "Company knowledge from yacRag" |
   | URL                                | `https://mcp.kb.example.de/mcp`                                       |
   | Authentication (Authentifizierung) | **Bearer**, and the key in the field next to it                       |

3. Click the arrows next to the URL. "Connection successful" (Verbindung erfolgreich) means address and key work. Then **Save** (Speichern) in the dialog and **Save** at the bottom of the page.

   ![MCP connection with Bearer authentication](openwebui/05-owui-mcp-bearer.jpg)

4. **Access** (Zugriff) in the dialog sets who may use the connector. Restrict it to the groups that may see the key's workspaces.

   ![The saved connector in the list](openwebui/07-owui-connector-saved.jpg)

5. In a chat: **+** → Tools (Werkzeuge) → switch on the connector. The switch applies to this chat only. To have it in every chat, add it to a model (see [step C4](#4-create-a-model-for-the-knowledge-base); tick the connector instead of, or next to, the tool).

   ![Tools menu in the chat: workspace tool and connectors](openwebui/13-owui-chat-tools-menu.jpg)

The hits of `search` appear as cards under the tool call (MCP App). Nothing to switch on.

To keep a model with the MCP connector inside one knowledge base, write the ID into its system prompt, for example: "Call `search` always with `filters.kbIds = ["<id>"]`." The model usually follows it, but nothing forces it to. Way C is strict.

## B. MCP connector with Keycloak

Each person's own Keycloak access token goes to the MCP server. The server then answers with that person's workspaces, and no key is stored in Open WebUI.

1. Open WebUI signs in through Keycloak, in the same realm as the platform: client, mappers and environment variables as in [Single sign-on with Keycloak](keycloak-sso.md#other-apps-with-the-same-keycloak-eg-open-webui).
2. Keycloak: Clients → the Open WebUI client → Client scopes → `<client>-dedicated` → Add mapper → By configuration → **Audience**:

   | Setting                  | Value                                      |
   | ------------------------ | ------------------------------------------ |
   | Included Client Audience | `kb-web` (the platform's `AUTH_CLIENT_ID`) |
   | Add to access token      | On                                         |

   Without this mapper the MCP server refuses the token (`401`), because the token is not meant for the platform.

   ![Keycloak: audience mapper on the Open WebUI client](openwebui/14-keycloak-audience-mapper.jpg)

3. Open WebUI: add an MCP connector as in [A](#a-mcp-connector-with-a-key), but with authentication **OAuth**. Open WebUI then sends the signed-in person's access token.

   ![MCP connection with OAuth: the person's own token](openwebui/06-owui-mcp-oauth.jpg)

   Choose "OAuth", not "OAuth 2.1". The MCP server offers no OAuth discovery; "OAuth 2.1" would start a login flow that has nowhere to go.

Conditions:

- The person has signed in to the platform's web app at least once. A token of someone without a user row gets nothing.
- The token's issuer must equal `AUTH_ISSUER`. Both apps must use the same public Keycloak address.
- People who signed in to Open WebUI with a local password have no token and cannot use the connector.
- The connection check in the dialog runs with the admin's own token. If the admin never signed in to the platform, it fails even though the setup is right.

## C. A tool for one knowledge base

An Open WebUI tool is a small Python class that Open WebUI runs on its server. The tool [yacrag_knowledge_base_tool.py](openwebui/yacrag_knowledge_base_tool.py) searches one knowledge base through `POST /api/search` with `filters.kbIds`, gives the model the hits as numbered Markdown and shows each hit as a source in the chat. A second function, `read_document`, reads a whole document.

### 1. Create the tool

1. Workspace → Tools (Arbeitsbereich → Werkzeuge) → **+**.
2. Replace the example code with the content of [yacrag_knowledge_base_tool.py](openwebui/yacrag_knowledge_base_tool.py).
3. Name, ID and description. Name the knowledge base, so tools stay apart: e.g. name `Knowledge base Handbook`, ID `yacrag_kb_handbook`.
4. **Save & create** (Speichern & Erstellen) and confirm the warning about running code.

![Tool editor with the code](openwebui/08-owui-tool-editor.jpg)

If the admin turned on Open WebUI's tool sandbox (`ENABLE_TOOL_SANDBOX=true`), tools may not import `aiohttp`, and saving fails. Leave the sandbox off for this tool (the default), or rewrite `_call` with the sandbox's `http_request(method, url, headers=…, json=…)`.

### 2. Set the valves

Click the gear icon next to the tool. Switch each value from "Default" (Standard) to "Custom" (Benutzerdefiniert):

| Valve             | Value                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `base_url`        | Address of the API as Open WebUI's server reaches it, without `/api`: `https://kb.example.de`   |
| `public_url`      | Address people open in the browser, for the source links. Empty = `base_url`                    |
| `api_key`         | The service key (`search:read`, bound to the knowledge base's workspace)                        |
| `kb_id`           | ID of the knowledge base. Empty searches everything the key may read                            |
| `use_oauth_token` | On: use the signed-in person's Keycloak token instead of the key (setup as in B, steps 1 and 2) |
| `limit`           | Hits per search, default 8                                                                      |

![Valves of the tool](openwebui/09-owui-tool-valves.jpg)

The valves are stored in Open WebUI's database. Every admin there can read the key. With `use_oauth_token` on and `api_key` empty, no key is stored at all, and each person searches with their own rights. The knowledge base must then lie in a workspace the person is a member of.

### 3. One tool per knowledge base

The knowledge base is a valve, so one tool serves one knowledge base. For a second one, create the tool again with another ID and another `kb_id`. One service key bound to both workspaces can serve both tools.

### 4. Create a model for the knowledge base

So that people only pick a model and do not switch tools on:

1. Workspace → Models (Arbeitsbereich → Modelle) → **+**.
2. Name (e.g. `Handbook`), description, base model (Basismodell).
3. System prompt, for example:

   > Du beantwortest Fragen zum Handbuch. Suche vor jeder Antwort mit dem Werkzeug search_knowledge_base und antworte nur mit dem, was die Treffer sagen. Belege Aussagen mit [n] und nenne die Quellen am Ende als [n] [Titel](Link). Findest du nichts, sag das offen.

4. Tools (Werkzeuge): tick the tool of this knowledge base.

   ![Model: system prompt and the tool of the knowledge base](openwebui/10-owui-model-tools.jpg)

5. Advanced parameters (Erweiterte Parameter) → Function calling (Funktionsaufruf) → **Native** (Nativ). Small models otherwise often answer from their own knowledge instead of searching.

   ![Model: function calling set to native](openwebui/11-owui-model-native.jpg)

6. **Access** (Zugriff): the groups that may use the model. **Save & create**.

### 5. Chat

Start a new chat and pick the model. The model searches, cites with `[n]` and lists the sources. "Result of search_knowledge_base" (Ergebnis von search_knowledge_base) opens the raw hits; the source chips under the answer open the hit text and the link to the document in the web app.

![Chat with the knowledge base model](openwebui/12-owui-chat.jpg)

## Check

1. The MCP connector's check reports "Connection successful".
2. With a key, from the Open WebUI server:

   ```bash
   curl -s -X POST https://kb.example.de/api/search \
     -H "Authorization: Bearer kb_sk_…" -H "Content-Type: application/json" \
     -d '{"query":"test","limit":3,"filters":{"kbIds":["<kb id>"]}}'
   ```

   `200` with hits means address, key and knowledge base fit together.

3. In the chat, a question whose answer is only in the knowledge base. The answer cites `[n]` and the tool call is visible above it.
4. The audit log of the platform (Administration → Audit) lists the key's or the person's searches.

## Troubleshooting

| Symptom                                                        | Cause                                                                                         | Fix                                                                          |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| MCP check fails, "Network is unreachable" or timeout           | Open WebUI's server cannot reach the address; in Docker `localhost` is the container itself   | Use the public address, or `host.docker.internal` for a local instance       |
| `401` at the MCP server with Bearer                            | Key wrong, revoked or expired                                                                 | Create a new key, enter it again                                             |
| `403 scope_required` at the MCP server                         | Service key without scope `mcp`                                                               | Create a key with `mcp` and `search:read`                                    |
| `401` with OAuth                                               | Audience mapper missing, other Keycloak address, or the person never signed in to the web app | Add the mapper, use one Keycloak address, sign in to the web app once        |
| Tool answers "yacRag answered 401" with `kb_pk_…`              | The REST API refuses personal MCP keys                                                        | Use a service key in the tool                                                |
| Tool finds nothing, the web app does                           | Key not bound to the knowledge base's workspace, or wrong `kb_id`                             | Check the key's workspaces and the ID (`GET /api/kbs` with the key)          |
| Model answers without searching                                | Function calling not native, or system prompt too weak                                        | Set Function calling to Native, tell the model to search before every answer |
| Saving the tool fails with an import error                     | Tool sandbox on                                                                               | See [step C1](#1-create-the-tool)                                            |
| Source links lead to an address that does not open             | `base_url` is an internal address                                                             | Set `public_url` to the browser address                                      |
| Everyone is signed out after each Open WebUI restart, no cards | `WEBUI_SECRET_KEY` not fixed                                                                  | Set it once, never change it                                                 |

## See also

- [MCP server](../kb/12-mcp.md): tools, authentication, MCP App
- [REST API](../kb/11-rest-api.md): `/api/search`, `/api/kbs`, service keys
- [Single sign-on with Keycloak](keycloak-sso.md)
- [Auth and permissions](../kb/10-auth-and-permissions.md)
- [Search](../kb/07-search.md)
