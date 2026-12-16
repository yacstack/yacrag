---
title: Sync agent (yacrag-agent)
summary: The command-line sync agent that pushes a local folder or Obsidian vault into a "Sync agent" source - commands, login by device flow or service key, how a sync decides what to upload and delete, watch mode, the API routes it calls and how to build and set it up.
tags: [yacrag, sync-agent, cli, obsidian]
language: en
---

# Sync agent (yacrag-agent)

The sync agent is a small Node CLI that runs on a user's computer. It copies a local folder, for example an Obsidian vault, into a source of type `agent` ("Sync-Agent" in the admin UI). It is one of three ways to bring local folders and Obsidian vaults into the platform (decision G1; the other two are a server path and a Git repository, G2 and G3, see [06-connectors.md](06-connectors.md)). Use it when the files live on a laptop that the server cannot reach (FR-CON-07a).

The sync is one-way: local folder to platform. The agent never downloads or changes local files.

| Part                             | File                                                                 |
| -------------------------------- | -------------------------------------------------------------------- |
| Commands and watch mode          | [main.ts](../../apps/sync-agent/src/main.ts)                         |
| Device flow login, token refresh | [auth.ts](../../apps/sync-agent/src/auth.ts)                         |
| Folder walk, upload, delete      | [sync.ts](../../apps/sync-agent/src/sync.ts)                         |
| Server routes `/api/agent/…`     | [routes-content.ts](../../apps/api/src/routes-content.ts)            |
| Server-side connector            | [storage-prefix.ts](../../packages/connectors/src/storage-prefix.ts) |

## Build and run

```bash
pnpm --filter @yacrag/sync-agent build          # writes apps/sync-agent/dist/main.js
node apps/sync-agent/dist/main.js --help
```

The build uses [build-app.mjs](../../scripts/build-app.mjs): esbuild bundles the CLI with all its dependencies into one ESM file for Node 22 or newer. The file runs without `node_modules`. The help text calls the program `kb-agent`; the package defines no `bin` entry, so you start it with `node …/main.js` (or your own alias).

## Commands and flags

```text
yacrag-agent login  --issuer <url> [--client kb-agent]
yacrag-agent sync   --server <url> --connector <id> --dir <path> [--watch] [--dry-run] [--key kb_sk_…]
```

| Flag           | Command | Default            | Meaning                                                                  |
| -------------- | ------- | ------------------ | ------------------------------------------------------------------------ |
| `--issuer`     | login   | env `KB_ISSUER`    | OIDC issuer of the tenant's IdP, e.g. `https://idp.example.de/realms/kb` |
| `--client`     | login   | `kb-agent`         | Public OIDC client with the device flow enabled                          |
| `--server`     | sync    | env `KB_SERVER`    | Platform address, e.g. `https://kb.example.de`                           |
| `--connector`  | sync    | env `KB_CONNECTOR` | ID of the `agent` source                                                 |
| `--dir`        | sync    | -                  | Local folder to sync (required)                                          |
| `--key`        | sync    | env `KB_KEY`       | Service key instead of the device-flow login                             |
| `--watch`      | sync    | off                | Keep running and sync on file changes                                    |
| `--dry-run`    | sync    | off                | Only log what would be uploaded or deleted                               |
| `-h`, `--help` | all     | -                  | Show help                                                                |

`--server`, `--connector` and `--dir` are required for `sync`. Messages are in German with a time stamp.

Example from the README:

```bash
node apps/sync-agent/dist/main.js login --issuer https://idp.example.de/realms/kb
node apps/sync-agent/dist/main.js sync --server https://kb.example.de --connector <id> --dir ~/Vault --watch
```

## Login

### Device flow

`yacrag-agent login` uses the OAuth 2.0 Device Authorization Grant (RFC 8628) against the tenant's IdP ([auth.ts](../../apps/sync-agent/src/auth.ts)). No password touches the agent.

1. Reads `<issuer>/.well-known/openid-configuration`; fails if there is no `device_authorization_endpoint`.
2. Requests a device code with scope `openid profile email offline_access`.
3. Prints the URL to open and the user code.
4. Polls the token endpoint at the given interval (default 5 s; `slow_down` adds 5 s) until the code expires.
5. Stores issuer, client ID, token endpoint, access token, refresh token and expiry in `$XDG_CONFIG_HOME/kb-agent/credentials.json` (else `~/.config/kb-agent/credentials.json`), file mode `0600`, folder mode `0700`.

Before each API call the agent uses the stored access token, or refreshes it when it expires within one minute. If there is no refresh token or the refresh fails, it asks you to run `yacrag-agent login` again.

What the server needs to accept the token ([bearer.ts](../../packages/auth/src/bearer.ts)):

- The token is a JWT from the configured IdP (`AUTH_ISSUER` for Keycloak, the Entra v2 issuer for Entra), checked against the IdP's JWKS.
- Its audience must contain `AUTH_CLIENT_ID`, `api://<AUTH_CLIENT_ID>`, `MCP_PUBLIC_URL` or `API_PUBLIC_URL`. The Keycloak dev realm ([realm-kb.json](../../docker/keycloak/realm-kb.json)) has a public client `kb-agent` with the device grant and an audience mapper for `kb-web`.
- The user must already be known to the platform (logged in to the web app at least once). Rights come from the stored memberships, not from the token.

### Service key

With `--key kb_sk_…` the agent skips the login and sends the key as bearer token. The key needs the scope `ingest:write` and must be bound to every workspace of the agent source. Service keys are created by tenant admins under Administration → API ([10-auth-and-permissions.md](10-auth-and-permissions.md)).

### Who may upload

The API checks every agent call (`agentConnector` in [routes-content.ts](../../apps/api/src/routes-content.ts)):

| Caller                     | Allowed when                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------- |
| Person (device-flow token) | They are workspace admin (or tenant admin) of every workspace the source is assigned to |
| Service key                | It has `ingest:write` and is bound to every workspace of the source                     |

A plain workspace member cannot upload. An unknown source ID or a source of another type returns `404`; missing rights return `403`.

## How a sync works

`syncOnce` in [sync.ts](../../apps/sync-agent/src/sync.ts):

```mermaid
sequenceDiagram
  participant A as yacrag-agent
  participant API
  participant S3 as Platform S3
  participant Q as pg-boss (ingest)
  A->>API: GET /api/agent/{id}/manifest
  API->>S3: list agent/{id}/…/meta.json
  API-->>A: { items: path → sha256 }
  loop each local file
    alt hash differs or new
      A->>API: PUT /api/agent/{id}/items/{path}?name=…
      API->>S3: file + meta.json (name, contentType, path, hash)
      API->>Q: ingest upsert
    else same hash
      A->>A: unchanged
    end
  end
  loop each remote path not found locally
    A->>API: DELETE /api/agent/{id}/items/{path}
    API->>S3: delete file + meta.json
    API->>Q: ingest delete
  end
```

1. **Manifest.** The agent asks the server what it holds: a map from path (`externalId`) to the SHA-256 of the stored file. A failed manifest call ends the run.
2. **Walk.** It walks `--dir` recursively. It skips every file or folder whose name starts with `.` and the folders `.git`, `.obsidian`, `.trash` and `node_modules`. It only takes these extensions: `.md .txt .pdf .docx .pptx .xlsx .csv .html .htm .png .jpg .jpeg .webp`. The `externalId` is the path relative to `--dir`, with `/` as separator.
3. **Size.** Files over 25 MB (`PUSH_MAX_BYTES`) are skipped and counted as errors. They still count as present, so a remote copy is not deleted.
4. **Change detection.** The agent hashes the file (SHA-256). Same hash as in the manifest: unchanged. Otherwise it uploads the raw bytes with a content type by extension.
5. **Deletes.** Every path in the manifest that was not found locally is deleted on the server.
6. **Summary.** The run logs "fertig: N hochgeladen, N gelöscht, N unverändert, N Fehler".

Requests are retried up to 4 times on HTTP 5xx and 429, waiting 2, 4 and 6 seconds. Other errors are counted and the run goes on with the next file.

Because the server's manifest decides what to send, a restart costs one listing, not a full upload.

Take care with `--dir`: if it points at an empty folder, every remote file of the source counts as deleted locally and is removed. A folder that does not exist makes the run fail before anything is deleted. Run with `--dry-run` first when in doubt.

### Watch mode

With `--watch` the agent first runs one sync, then:

- watches `--dir` recursively with `fs.watch`; changes in paths with a part starting with `.` are ignored;
- waits 2 seconds after the last change before it syncs (editors often save several times);
- never runs two syncs at once; changes during a run cause one more run;
- also runs a sync every 15 minutes as a safety net for missed events.

A failed run is logged; watch mode keeps going.

## Server side

The agent only talks to these API routes ([routes-content.ts](../../apps/api/src/routes-content.ts)), all with `Authorization: Bearer`:

| Route                                          | Does                                                                                                                                                                                                                                                                          |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/agent/{connectorId}/manifest`        | Lists `agent/<connectorId>/` in the platform S3 and returns `{ connectorId, items: { <path>: <sha256> } }` from each `meta.json`                                                                                                                                              |
| `PUT /api/agent/{connectorId}/items/{path}`    | Raw body with `?name=` (or multipart with `file` and optional `metadata`); max 25 MB (`413 too_large`). Stores `agent/<connectorId>/<base64url(path)>/file` and `meta.json` (`name`, `contentType`, `path`, `hash`), queues an `ingest` upsert, answers `202 { jobId, hash }` |
| `DELETE /api/agent/{connectorId}/items/{path}` | Deletes file and `meta.json`, queues an `ingest` delete, answers `202 { jobId }`                                                                                                                                                                                              |

The `ingest` job runs the normal pipeline right away ([05-ingest-pipeline.md](05-ingest-pipeline.md), [14-worker-and-jobs.md](14-worker-and-jobs.md)). The connector for type `agent` reads the same S3 prefix. Citations open the original through the API, which serves the stored file. Scheduled runs of the source (default every 15 minutes) list the prefix and remove documents whose file is gone.

When the agent is offline, nothing changes on the server: only explicit `DELETE` calls remove documents (FR-CON-09). Deleting the source in the admin UI queues a `cleanup` job that deletes its documents and the `agent/<connectorId>/` prefix in S3.

## Setting up a source for the agent

1. In Administration → Sources ("Verwaltung → Quellen") create a new source of type **Sync agent** ("Sync-Agent"). Workspace admins may create this type for workspaces they administer; all other types are for tenant admins only.
2. It has no connection fields and no secrets. Choose the workspaces, confirm that all members may read the content, and set schedule, chunking and colour as for any source.
3. Copy the source ID. It is the last part of the address of the source's detail page (`/admin/sources/<id>`).
4. On the user's computer: build the agent, run `login` (or create a service key with `ingest:write` for the source's workspaces), then run `sync` with `--connector <id>`.

Note: The admin form labels the login of this type as "Service key". The code also accepts a device-flow token of a workspace admin, as the README describes.
