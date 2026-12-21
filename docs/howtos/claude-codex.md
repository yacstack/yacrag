---
title: Use yacRag in Claude and Codex
summary: Connect claude.ai, Claude Desktop, Claude Code and OpenAI Codex (CLI, IDE extension, app) to yacRag through the MCP server with a personal MCP key.
tags: [yacrag, howto, mcp, claude, claude-code, codex]
language: en
---

# Use yacRag in Claude and Codex

This guide connects Claude and OpenAI Codex to an instance through the [MCP server](../kb/12-mcp.md). The assistant can then search the platform's documents, read them and cite them, list the knowledge bases, and read or write wiki pages, always with the rights of the key it uses.

| Client                          | How the key is sent                  | Configured in                              |
| ------------------------------- | ------------------------------------ | ------------------------------------------ |
| claude.ai, Claude Desktop       | In the URL, `/mcp/<key>`             | Settings → Connectors                      |
| Claude Code                     | Header `Authorization: Bearer`       | `claude mcp add`, or `.mcp.json`           |
| Codex (CLI, IDE extension, app) | Header, from an environment variable | `codex mcp add`, or `~/.codex/config.toml` |

In the examples, `https://kb.example.de/mcp` stands for the MCP address of the instance and `kb_pk_…` for a personal MCP key.

## Before you start

- The MCP address. The web app shows it under "My access" ("Mein Zugang").
- A personal MCP key. Create it under "My access" → new key, with a name such as `claude` or `codex` and an expiry date. The key is shown once: copy it into a password manager. One key per client makes it easy to revoke one without breaking the others.
- Only people with a company sign-in (IdP) can create personal keys. Without one, ask a tenant admin for a service key with the scopes `mcp` and `search:read` (plus `wiki:read` or `wiki:write` if needed), bound to the right workspaces. Service keys only work in a header, so not for claude.ai and Claude Desktop.

A personal key acts with your current rights: you see exactly the workspaces you are a member of. Never put it into a connector or configuration that other people use.

## Claude (claude.ai and Claude Desktop)

claude.ai and Claude Desktop cannot send a header, so the key goes into the URL.

1. Settings → Connectors → "Add custom connector".
2. Name, for example `Knowledge`. URL with the key in the path; leave the advanced settings (OAuth) empty:

   ```text
   https://kb.example.de/mcp/kb_pk_…
   ```

3. "Add". In a chat, turn the connector on via **+** → Connectors.
4. Test: ask "Which knowledge bases are there?". Claude calls `list_knowledge_bases`.

A connector added on claude.ai is also available in Claude Desktop and the mobile apps of the same account.

The URL contains the key: do not share it or paste it into chats, and revoke the key under "My access" if it leaks. In Team and Enterprise organisations, owners add connectors for all members; never enter a personal key there, or every member would search with your rights.

## Claude Code

For you alone, in every project:

```bash
claude mcp add --transport http --scope user knowledge https://kb.example.de/mcp \
  --header "Authorization: Bearer kb_pk_…"
```

Without `--scope user` the server is added for the current project only (scope `local`, stored in `~/.claude.json`, not in the repository).

For a team, check a `.mcp.json` into the repository and let everyone keep their own key in an environment variable. Claude Code expands `${…}` in this file:

```json
{
  "mcpServers": {
    "knowledge": {
      "type": "http",
      "url": "https://kb.example.de/mcp",
      "headers": { "Authorization": "Bearer ${YACRAG_MCP_KEY}" }
    }
  }
}
```

```bash
export YACRAG_MCP_KEY=kb_pk_…   # e.g. in ~/.zshrc, never in the repository
```

Check the connection:

- `claude mcp list` shows `knowledge` as connected.
- In a session, `/mcp` shows the server and its tools. Claude Code asks once before it uses a server from `.mcp.json`.
- Ask "Search the knowledge base for …". Claude Code asks for permission before the first call of each tool.

`research` can take longer than a normal tool call. If it is cut off, raise the timeout (`MCP_TOOL_TIMEOUT=300000 claude`, in milliseconds) or let the model use `start_research` and `get_task`.

## Codex (CLI, IDE extension and app)

The Codex CLI, the Codex extension for VS Code and the Codex app share one configuration, `~/.codex/config.toml`. Keep the key in an environment variable; Codex reads it at start and sends it as bearer token.

```bash
export YACRAG_MCP_KEY=kb_pk_…   # e.g. in ~/.zshrc
codex mcp add knowledge --url https://kb.example.de/mcp --bearer-token-env-var YACRAG_MCP_KEY
```

Or write the entry yourself:

```toml
[mcp_servers.knowledge]
url = "https://kb.example.de/mcp"
bearer_token_env_var = "YACRAG_MCP_KEY"
tool_timeout_sec = 300   # room for `research`
```

The variable must be set in the environment Codex starts from. The IDE extension and the app do not always read `~/.zshrc`; if the server does not connect there, start the editor from a terminal where the variable is set, or check the extension's environment settings.

Check the connection:

- `codex mcp list` shows `knowledge`.
- In the CLI, `/mcp` lists the server and its tools.
- Ask "Which knowledge bases are there?". Codex calls `list_knowledge_bases`.

## Use it well

- Name the source in the prompt: "Search the knowledge base for …" or "Look this up in the handbook". Without it the model often answers from its own knowledge.
- Limit a search to one knowledge base by its name or ID; the model passes it as `filters.kbIds`. How to find the ID: [Find the ID of a knowledge base](openwebui.md#find-the-id-of-a-knowledge-base).
- For a project, put the instruction into `CLAUDE.md` (Claude Code) or `AGENTS.md` (Codex), for example: "Answer questions about our products with the `knowledge` MCP server first and cite the sources."
- Saving wiki pages (`wiki_save_page`) needs write rights in that wiki; a service key also needs the scope `wiki:write`.

## Troubleshooting

| Symptom                        | Cause and fix                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `401` or "not authorized"      | Key missing, mistyped, revoked or expired. Create a new one under "My access".                                |
| `403 scope_required`           | A service key without the scope `mcp`. Ask the tenant admin to add it.                                        |
| Connected, but no hits         | The key sees no workspace with documents. Check your memberships, or the workspaces bound to the service key. |
| Claude asks for an OAuth login | The URL lacks the key. Use `https://kb.example.de/mcp/kb_pk_…`; the server offers no OAuth login.             |
| Codex: server does not start   | `YACRAG_MCP_KEY` is not set where Codex runs. Check with `echo $YACRAG_MCP_KEY` in the same terminal.         |
| `research` is cut off          | Raise the tool timeout (see above) or use `start_research` and `get_task`.                                    |

## Related

- [MCP server](../kb/12-mcp.md): tools, authentication, other clients
- [Use yacRag in Open WebUI](openwebui.md)
- [Keys, scopes, memberships](../kb/10-auth-and-permissions.md)
