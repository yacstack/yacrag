---
title: Single sign-on with Keycloak
summary: Set up a Keycloak realm and clients for yacRag - web login with PKCE, groups and audience mappers, group sync, device flow for the sync agent, group mappings - and connect other apps such as Open WebUI to the same realm.
tags: [yacrag, howto, keycloak, sso, oidc]
language: en
---

# Single sign-on with Keycloak

This guide connects an instance to a Keycloak realm, so people sign in with their Keycloak account and get their workspaces from Keycloak groups.

## Before you start

- Admin access to Keycloak at `https://keycloak.example.de` (the screens below follow Keycloak 26).
- A running instance with the local admin ([Set up an instance](setup.md)). You need it to add group mappings.
- The public address of the instance (`PUBLIC_URL`), here `https://kb.example.de`.
- For invitation mails: SMTP configured in the realm.

The dev realm [docker/keycloak/realm-kb.json](../../docker/keycloak/realm-kb.json) shows the finished setup. Use it as a reference only: it contains test users, dev secrets and `sslRequired: none`.

What you will create:

| Client     | Purpose                                      | Variables                                          |
| ---------- | -------------------------------------------- | -------------------------------------------------- |
| `kb-web`   | Browser login, accepted audience for tokens  | `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`             |
| `kb-sync`  | Group sync and invitations (service account) | `AUTH_SYNC_CLIENT_ID`, `AUTH_SYNC_CLIENT_SECRET`   |
| `kb-agent` | Device login of the sync agent               | none (agent option `--client`, default `kb-agent`) |

The client IDs are examples; any IDs work.

## Steps

### 1. Create the realm and the groups

1. Create a realm, for example `kb`. The issuer is then `https://keycloak.example.de/realms/kb`.
2. Create the groups that should grant access, for example `kb-allgemein` (members), `kb-allgemein-admins` (workspace admins) and `kb-mandanten-admins` (tenant admins).
3. Add the people to the groups.

The platform uses the group name. Keep group names unique; nested groups are matched by their own name, not by their path.

### 2. Create the web client

Clients → Create client:

| Setting                         | Value                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------ |
| Client type                     | OpenID Connect                                                                 |
| Client ID                       | `kb-web`                                                                       |
| Client authentication           | On (confidential)                                                              |
| Authentication flow             | Standard flow on; the other flows are not needed                               |
| Root URL                        | `https://kb.example.de`                                                        |
| Home URL                        | `/`                                                                            |
| Valid redirect URIs             | `https://kb.example.de/api/auth/callback/keycloak` and `https://kb.example.de` |
| Valid post logout redirect URIs | `https://kb.example.de/login` (or `+`)                                         |
| Web origins                     | `https://kb.example.de` (or `+`)                                               |

Then:

1. Advanced → "Proof Key for Code Exchange Code Challenge Method": `S256`.
2. Credentials → copy the client secret.

Notes:

- The callback is always `<PUBLIC_URL>/api/auth/callback/keycloak`.
- `https://kb.example.de` (exactly `PUBLIC_URL`) is the return address of Keycloak's invitation mail.
- After logout the platform sends the browser to Keycloak's end-session endpoint with `post_logout_redirect_uri=<PUBLIC_URL>/login`.

### 3. Add the groups mapper and the audience mapper

Client scopes tab of `kb-web` → `kb-web-dedicated` → Configure a new mapper.

Groups mapper, type "Group Membership":

| Setting                                 | Value                                          |
| --------------------------------------- | ---------------------------------------------- |
| Name                                    | `groups`                                       |
| Token Claim Name                        | `groups` (or the value of `AUTH_GROUPS_CLAIM`) |
| Full group path                         | Off                                            |
| Add to ID token, access token, userinfo | On                                             |

Audience mapper, type "Audience":

| Setting                  | Value             |
| ------------------------ | ----------------- |
| Name                     | `audience kb-web` |
| Included Client Audience | `kb-web`          |
| Add to access token      | On                |
| Add to ID token          | Off               |

Why the audience mapper: the API and the MCP server accept a Keycloak access token only if its `aud` contains `AUTH_CLIENT_ID`, `api://<AUTH_CLIENT_ID>`, `MCP_PUBLIC_URL` or `API_PUBLIC_URL`. They never accept `account`, because every client in the realm gets that audience.

### 4. Create the group sync client

The group sync compares memberships with Keycloak every `GROUP_SYNC_MINUTES` (default 15), so a removal takes effect without a new login.

Clients → Create client:

| Setting                | Value     |
| ---------------------- | --------- |
| Client ID              | `kb-sync` |
| Client authentication  | On        |
| Standard flow          | Off       |
| Service accounts roles | On        |

Then:

1. Service accounts roles → Assign role → filter by clients → `realm-management`: `view-users` and `query-groups`. The dev template also grants `query-users`.
2. For invitations that create missing accounts (`INVITE_CREATE_ACCOUNTS=true`, the default), also assign `manage-users`.
3. Credentials → copy the client secret.

The group sync runs only when `AUTH_ISSUER`, `AUTH_SYNC_CLIENT_ID` and `AUTH_SYNC_CLIENT_SECRET` are all set.

### 5. Create the sync agent client

Only needed if people use the sync agent with their own login (`yacrag-agent login`). A service key with `ingest:write` works without it.

| Setting                              | Value               |
| ------------------------------------ | ------------------- |
| Client ID                            | `kb-agent`          |
| Client authentication                | Off (public client) |
| Standard flow                        | Off                 |
| OAuth 2.0 Device Authorization Grant | On                  |

Add an audience mapper as in step 3 with Included Client Audience `kb-web`, so the agent's tokens are accepted. See [Sync agent](../kb/15-sync-agent.md).

### 6. Configure the instance

Add to `.env` (or the Coolify environment):

```bash
AUTH_PROVIDER=keycloak
AUTH_ISSUER=https://keycloak.example.de/realms/kb
AUTH_CLIENT_ID=kb-web
AUTH_CLIENT_SECRET=<client secret of kb-web>
AUTH_SYNC_CLIENT_ID=kb-sync
AUTH_SYNC_CLIENT_SECRET=<client secret of kb-sync>
# AUTH_GROUPS_CLAIM=groups        # default
# GROUP_SYNC_MINUTES=15           # default, 1-59
# INVITE_CREATE_ACCOUNTS=true     # default
```

Keep `ADMIN_USER` and `ADMIN_PASSWORD` for IdP outages.

Apply the change:

```bash
docker compose up -d --force-recreate api worker mcp web
```

In Coolify: redeploy.

### 7. Map groups to workspaces and roles

1. Log in as the local admin ("Admin password").
2. Administration → Users → Groups → "Map group".
3. Group: the Keycloak group name, for example `kb-allgemein`. Target: a workspace with role "Member" or "Workspace admin", or the tenant role "Tenant admin" or "Workspace creator".
4. Add a mapping for every group that should grant access.

A mapping applies at once to everyone who has logged in before; nobody has to log in again. Users without a mapped group see no workspace (deny by default).

Alternatively set `DEFAULT_WORKSPACE_GROUP`, `DEFAULT_WORKSPACE_ADMIN_GROUP` and `TENANT_ADMIN_GROUP` before the first start of the instance.

### 8. Sign in

People click "Sign in with Keycloak" on the login page. The session lasts `SESSION_HOURS` (default 8, at most 8).

Super admin by e-mail (`SUPERADMIN_EMAILS`) and invitations by e-mail only apply to addresses with `email_verified` set in Keycloak.

## Other apps with the same Keycloak (e.g. Open WebUI)

Another app can log in with the same realm and pass the person's access token to the MCP server. The person then sees exactly their own workspaces. The platform needs no change for this.

### 1. Create a client for the app

| Setting               | Value                                                                            |
| --------------------- | -------------------------------------------------------------------------------- |
| Client ID             | for example `chat`                                                               |
| Client authentication | On (confidential)                                                                |
| Standard flow         | On                                                                               |
| Valid redirect URIs   | the app's callback, for Open WebUI `https://chat.example.de/oauth/oidc/callback` |
| Web origins           | `https://chat.example.de`                                                        |

Copy the client secret from Credentials.

### 2. Add the audience mapper for the platform

Client scopes → `chat-dedicated` → Configure a new mapper → "Audience":

| Setting                  | Value                                      |
| ------------------------ | ------------------------------------------ |
| Included Client Audience | `kb-web` (the platform's `AUTH_CLIENT_ID`) |
| Add to access token      | On                                         |

Without it the MCP server answers `401` to the app's tokens.

### 3. Add role and group mappers if the app maps them

If the app takes roles or groups from the token:

| Mapper type      | Token claim name | Settings                                                     |
| ---------------- | ---------------- | ------------------------------------------------------------ |
| User Realm Role  | `roles`          | Multivalued; add to ID token, access token, userinfo         |
| Group Membership | `groups`         | Full group path off; add to ID token, access token, userinfo |

Create a realm role for the app's admins (for example `chat-admin`) and assign it.

### 4. Configure the app

For Open WebUI these are its own environment variables (see the Open WebUI documentation for details):

```bash
WEBUI_SECRET_KEY=<random, never change it afterwards>
OAUTH_CLIENT_ID=chat
OAUTH_CLIENT_SECRET=<client secret>
OPENID_PROVIDER_URL=https://keycloak.example.de/realms/kb/.well-known/openid-configuration
OPENID_REDIRECT_URI=https://chat.example.de/oauth/oidc/callback
OAUTH_PROVIDER_NAME=Keycloak
OAUTH_SCOPES=openid email profile
ENABLE_OAUTH_SIGNUP=true
# Roles from the realm role mapper
ENABLE_OAUTH_ROLE_MANAGEMENT=true
OAUTH_ROLES_CLAIM=roles
OAUTH_ALLOWED_ROLES=*
OAUTH_ADMIN_ROLES=chat-admin
# Groups from the group mapper
ENABLE_OAUTH_GROUP_MANAGEMENT=true
OAUTH_GROUP_CLAIM=groups
```

### 5. Connect the MCP server

In Open WebUI: Admin Settings → External Tools → add a connection:

- Type "MCP (Streamable HTTP)", URL `https://mcp.kb.example.de/mcp`.
- Authentication "OAuth". Open WebUI then sends the signed-in person's Keycloak access token.

Conditions:

- The person must have signed in to the platform's web app at least once. A token of a person without a user row gets nothing.
- The token's issuer must be exactly `AUTH_ISSUER`. Use the same public Keycloak address in both apps.
- People who signed in to the app with a local password have no token and cannot use the tool.

More on the Open WebUI side: [MCP server](../kb/12-mcp.md#open-webui).

## Check

1. Keycloak: Clients → `kb-web` → Client scopes → Evaluate → choose a user → "Generated access token". It must contain `"aud"` with `kb-web` and a `groups` list without leading `/`.
2. Sign in with a Keycloak user. The user lands in the mapped workspace.
3. Administration → Users → People → "Sync now". The run must finish without errors in the API and worker logs.
4. Remove a test user from a group, click "Sync now": the user loses the workspace.
5. Sign out. The browser passes Keycloak's logout and returns to `/login`.
6. Optional: use a token from step 1 against the API:

   ```bash
   curl -X POST https://kb.example.de/api/search \
     -H "Authorization: Bearer <access token>" \
     -H "Content-Type: application/json" \
     -d '{"query":"test"}'
   ```

   `200` with hits means token, audience and memberships work.

## Troubleshooting

| Symptom                                                          | Cause                                                                                 | Fix                                                                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Keycloak shows "Invalid parameter: redirect_uri"                 | Callback not registered                                                               | Add `<PUBLIC_URL>/api/auth/callback/keycloak` to Valid redirect URIs                                                        |
| Back on the login page with `oidc_failed`                        | Wrong client secret, issuer or client ID                                              | Check `AUTH_ISSUER`, `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`; read the API log                                               |
| Login page shows `oidc_disabled`                                 | OIDC not configured in the running API                                                | Check `AUTH_PROVIDER` and recreate the containers                                                                           |
| Login works, but "Your account is not assigned to any workspace" | No mapping for the user's groups, or no `groups` claim                                | Check the token (Evaluate), the group mapper and the mapping under Administration → Users → Groups                          |
| Group names arrive as `parent/child`                             | "Full group path" is on                                                               | Turn it off in the groups mapper                                                                                            |
| Removing someone from a group has no effect                      | Group sync not configured or missing roles                                            | Set `AUTH_SYNC_CLIENT_*`; assign `view-users` and `query-groups`; look for `Keycloak Admin API: HTTP 403` in the worker log |
| API or MCP answers `401 invalid_token` to a Keycloak token       | Audience mapper missing, issuer differs, or the person never signed in to the web app | Add the audience mapper; use the same Keycloak address; sign in once                                                        |
| Logout ends with a Keycloak error page                           | Post logout redirect URI not allowed                                                  | Add `<PUBLIC_URL>/login` or `+`                                                                                             |
| Invitation answer `failed` mentioning `manage-users`             | Sync client may not create users                                                      | Assign `manage-users` to the `kb-sync` service account                                                                      |
| `yacrag-agent login` says the IdP offers no device flow              | Device grant off                                                                      | Turn on "OAuth 2.0 Device Authorization Grant" on `kb-agent`                                                                |

## See also

- [Auth and permissions](../kb/10-auth-and-permissions.md)
- [Configuration: login and identity provider](../kb/03-configuration.md#login-and-identity-provider)
- [MCP server](../kb/12-mcp.md)
- [Sync agent](../kb/15-sync-agent.md)
- [Worker and jobs: group sync](../kb/14-worker-and-jobs.md)
- [Operations](../kb/16-operations.md)
