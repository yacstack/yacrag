---
title: Single sign-on with Entra ID
summary: Register yacRag in Microsoft Entra ID - redirect URI, client secret, groups claim, Graph permission for the group sync, optional API exposure for bearer tokens - and map Entra groups to workspaces.
tags: [yacrag, howto, entra, sso, oidc]
language: en
---

# Single sign-on with Entra ID

This guide connects an instance to Microsoft Entra ID, so people sign in with their Microsoft work account and get their workspaces from Entra groups.

The architecture document lists Entra login and the Graph group sync as not yet tested with a real tenant; Keycloak is tested. Test the setup with a few accounts before you roll it out.

## Before you start

- A build with the `ee/` folder. The images from the repository's `docker-compose.yml` contain it unless they were built with `YACRAG_WITHOUT_EE=1` ([The ee/ folder](../kb/02-repository.md#the-ee-folder)).
- Rights in Entra to create an app registration and to grant admin consent for a Microsoft Graph application permission.
- The Directory (tenant) ID of your tenant. The platform accepts exactly one tenant; `common`, `organizations` and `consumers` are refused at start.
- A running instance with the local admin ([Set up an instance](setup.md)).
- The public address of the instance (`PUBLIC_URL`), here `https://kb.example.de`.

## Steps

### 1. Register the app

Entra admin center → App registrations → New registration:

| Setting                 | Value                                                                        |
| ----------------------- | ---------------------------------------------------------------------------- |
| Name                    | any, for example "Knowledge platform"                                        |
| Supported account types | Accounts in this organizational directory only (single tenant)               |
| Redirect URI            | Platform "Web", `https://kb.example.de/api/auth/callback/microsoft-entra-id` |

Note the Application (client) ID and the Directory (tenant) ID from the overview.

Under Authentication add a second Web redirect URI `https://kb.example.de/login`. After logout the platform sends the browser to Entra's logout endpoint with `post_logout_redirect_uri=<PUBLIC_URL>/login`.

### 2. Create a client secret

Certificates & secrets → New client secret. Copy the value (not the ID). Note the expiry date and renew the secret before it runs out.

### 3. Add the groups claim

Token configuration → Add groups claim:

- Choose "Security groups" (or "Groups assigned to the application" to keep tokens small).
- For the ID token choose "Group ID".

The claim is named `groups`, which matches the default of `AUTH_GROUPS_CLAIM`. If a person has more groups than fit into the token, Entra sends an overage marker instead. The platform then reads the groups through Microsoft Graph at login (step 5).

### 4. Add optional claims for e-mail

Token configuration → Add optional claim → ID token:

- `email`: the platform takes the address from `email`, else from `preferred_username`.
- `xms_edov`: marks the address as verified. Without it, `SUPERADMIN_EMAILS` and invitations by e-mail do not apply to Entra accounts.

### 5. Grant the Graph permission for the group sync

API permissions → Add a permission → Microsoft Graph → Application permissions → `GroupMember.Read.All` → Grant admin consent.

The platform uses it for:

- the group sync every `GROUP_SYNC_MINUTES` (default 15): Graph `transitiveMemberOf` per user, including nested groups;
- the overage lookup at login.

The login itself asks only for `openid profile email`.

To keep the Graph permission off the login app, register a second app with only `GroupMember.Read.All` and a secret, and set `AUTH_SYNC_CLIENT_ID` and `AUTH_SYNC_CLIENT_SECRET` (step 7). Without them the sync uses the login app.

### 6. Expose an API (only for bearer tokens)

Skip this step if only browsers use the platform. AI clients connect with personal MCP keys and need no Entra token.

Scripts or other apps that call the REST API or the MCP server with an Entra access token need a token meant for this app:

1. Expose an API → set the Application ID URI to `api://<client id>`. Add a scope, for example `access_as_user`.
2. Manifest: set the requested access token version to `2`. The platform checks the issuer `https://login.microsoftonline.com/<tenant id>/v2.0`; v1 tokens carry another issuer and are refused.

Accepted audiences are `AUTH_CLIENT_ID`, `api://<AUTH_CLIENT_ID>`, `MCP_PUBLIC_URL` and `API_PUBLIC_URL`. A token for Microsoft Graph is not accepted.

### 7. Configure the instance

Add to `.env` (or the Coolify environment):

```bash
AUTH_PROVIDER=entra
AUTH_TENANT_ID=<directory (tenant) id>
AUTH_CLIENT_ID=<application (client) id>
AUTH_CLIENT_SECRET=<client secret value>
# Optional: separate app for the group sync
# AUTH_SYNC_CLIENT_ID=<application id of the sync app>
# AUTH_SYNC_CLIENT_SECRET=<client secret of the sync app>
# AUTH_GROUPS_CLAIM=groups        # default
# GROUP_SYNC_MINUTES=15           # default, 1-59
```

`AUTH_ISSUER` is not used with Entra. Keep `ADMIN_USER` and `ADMIN_PASSWORD` for IdP outages.

Apply the change:

```bash
docker compose up -d --force-recreate api worker mcp web
```

In Coolify: redeploy.

### 8. Map groups to workspaces and roles

1. Log in as the local admin ("Admin password").
2. Administration → Users → Groups → "Map group".
3. Group: the Entra group's **object ID** (recommended) or its display name. Target: a workspace with role "Member" or "Workspace admin", or a tenant role.

Use object IDs. At login the token carries only object IDs, so a mapping by display name applies only after the next group sync (or "Sync now"). The object ID also survives a rename.

The first-start variables `DEFAULT_WORKSPACE_GROUP`, `DEFAULT_WORKSPACE_ADMIN_GROUP` and `TENANT_ADMIN_GROUP` accept object IDs or names as well.

### 9. Sign in

People click "Sign in with Microsoft" on the login page. The stored user ID is the Entra object ID (`oid`), never the e-mail address.

### Limits with Entra

- **Invitations** do not create Entra accounts (that works only with Keycloak). An invitation for an address answers `unmanaged`; the grant applies at the person's first login if the address is verified (`xms_edov`).
- **Sync agent:** `yacrag-agent login` asks only for `openid profile email offline_access`. With Entra that gives no token for this app, so use a service key with `ingest:write` (`--key`). See [Sync agent](../kb/15-sync-agent.md).

## Check

1. Sign in with an Entra account. The account lands in the mapped workspace.
2. Administration → Users → People → "Sync now". The run must finish without `Graph: HTTP …` errors in the logs.
3. Remove a test account from a group in Entra, click "Sync now": the account loses the workspace.
4. Sign out. The browser passes Microsoft's logout page and returns to `/login`.

## Troubleshooting

| Symptom                                                          | Cause                                                        | Fix                                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Start fails with `AUTH_TENANT_ID must name one Entra tenant`     | Missing or `common`/`organizations`/`consumers`              | Set the tenant ID GUID                                                                      |
| Microsoft shows `AADSTS50011` (redirect URI mismatch)            | Callback not registered or wrong platform                    | Add `<PUBLIC_URL>/api/auth/callback/microsoft-entra-id` as a Web redirect URI               |
| Back on the login page with `oidc_failed`                        | Wrong client ID or secret, or expired secret                 | Check `AUTH_CLIENT_ID` and `AUTH_CLIENT_SECRET`; read the API log                           |
| Login works, but "Your account is not assigned to any workspace" | Mapping by display name, groups claim missing, or no mapping | Map by object ID, or click "Sync now"; check the groups claim                               |
| Group sync fails with `Graph: HTTP 403`                          | No admin consent for `GroupMember.Read.All`                  | Grant admin consent on the app used for the sync                                            |
| Removing someone from a group has no effect                      | Group sync failing                                           | See the row above; check `AUTH_SYNC_CLIENT_*` if set                                        |
| `SUPERADMIN_EMAILS` or an invitation has no effect               | Address not marked as verified                               | Add the optional claim `xms_edov` to the ID token                                           |
| REST or MCP answers `401 invalid_token` to an Entra token        | v1 token, or token for another audience (e.g. Graph)         | Expose the API, request a token for `api://<client id>/<scope>`, set access token version 2 |

## See also

- [Auth and permissions](../kb/10-auth-and-permissions.md)
- [Configuration: login and identity provider](../kb/03-configuration.md#login-and-identity-provider)
- [Worker and jobs: group sync](../kb/14-worker-and-jobs.md)
- [MCP server](../kb/12-mcp.md)
- [Operations](../kb/16-operations.md)
