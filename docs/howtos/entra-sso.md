---
title: Single sign-on with Entra ID
summary: Walkthrough with screenshots - register yacRag in Microsoft Entra ID (redirect URIs, client secret, groups claim, Graph permissions for the group sync), create one group per workspace, map the groups and sign in.
tags: [yacrag, howto, entra, sso, oidc]
language: en
---

# Single sign-on with Entra ID

This guide connects an instance to Microsoft Entra ID, so people sign in with their Microsoft work account and get their workspaces from Entra groups.

The walkthrough follows the order in which you click through the Entra admin center (<https://entra.microsoft.com>). Test the setup with a few accounts before you roll it out.

## How access works

Entra decides who a person is and which groups they are in. yacRag maps each group to a workspace and a role. Plan one security group per workspace, plus one for the administrators:

| Entra group (example) | Mapping in yacRag                         | Effect for members                          |
| --------------------- | ----------------------------------------- | ------------------------------------------- |
| `yacRag-Company`      | Workspace "Company", role "Member"        | See the workspace "Company"                 |
| `yacRag-Sales`        | Workspace "Sales", role "Member"          | See the workspace "Sales", nobody else does |
| `yacRag-Sales-Admins` | Workspace "Sales", role "Workspace admin" | Manage sources and members of "Sales"       |
| `yacRag-Admins`       | Tenant role "Tenant admin"                | Administer the whole instance               |

From then on you give and take access only in Entra, by adding people to groups or removing them. Someone without a mapped group can sign in, but sees no workspace.

Use security groups, not Entra app roles: yacRag reads the groups claim and compares it with Entra in the regular group sync. It does not evaluate app roles.

## Before you start

- A build with the `ee/` folder. The images from the repository's `docker-compose.yml` contain it unless they were built with `YACRAG_WITHOUT_EE=1` ([The ee/ folder](../kb/02-repository.md#the-ee-folder)).
- With more than 10 users: a commercial license for the direct Entra ID sign-in ([LICENSE-COMMERCIAL.md](../../LICENSE-COMMERCIAL.md)). Public universities need none. Entra ID behind Keycloak is free.
- Rights in Entra to create an app registration and groups, and to grant admin consent for Microsoft Graph application permissions.
- The Directory (tenant) ID of your tenant. The platform accepts exactly one tenant; `common`, `organizations` and `consumers` are refused at start.
- A running instance with the local admin ([Set up an instance](setup.md)).
- The public address of the instance (`PUBLIC_URL`), here `https://kb.example.com`.

## Steps

### 1. Register the app

Entra admin center → App registrations → New registration:

| Setting                 | Value                                                                         |
| ----------------------- | ----------------------------------------------------------------------------- |
| Name                    | any, for example "yacRag"                                                     |
| Supported account types | Single tenant only                                                            |
| Redirect URI            | Platform "Web", `https://kb.example.com/api/auth/callback/microsoft-entra-id` |

![Register an application: name, single tenant, Web redirect URI](entra-sso/01-register-app.jpg)

Click "Register". Note the Application (client) ID and the Directory (tenant) ID from the overview.

Under Authentication → "Add Redirect URI" add a second Web redirect URI `https://kb.example.com/login`. After logout the platform sends the browser to Entra's logout endpoint with `post_logout_redirect_uri=<PUBLIC_URL>/login`.

![Authentication: both redirect URIs under the platform Web](entra-sso/02-redirect-uris.jpg)

The screenshot shows a local test installation. `http://` is accepted only for `localhost`; every other address needs `https://`.

### 2. Create a client secret

Certificates & secrets → New client secret. Copy the **value** (not the secret ID) right away; Entra shows it only once. Note the expiry date and renew the secret before it runs out, otherwise nobody can sign in with Microsoft.

### 3. Add the groups claim

Token configuration → Add groups claim:

- Choose "Security groups" (or "Groups assigned to the application" to keep tokens small).
- For the ID token choose "Group ID".

The claim is named `groups`, which matches the default of `AUTH_GROUPS_CLAIM`. If a person has more groups than fit into the token, Entra sends an overage marker instead. The platform then reads the groups through Microsoft Graph at login (step 5).

### 4. Add optional claims for e-mail

Token configuration → Add optional claim → ID token:

- `email`: the platform takes the address from `email`, else from `preferred_username`.
- `xms_edov`: marks the address as verified. Without it, `SUPERADMIN_EMAILS` and invitations by e-mail do not apply to Entra accounts.

If Entra offers to turn on the Microsoft Graph `email` permission, accept it. Token configuration then lists three claims:

![Token configuration with the claims email, groups and xms_edov](entra-sso/03-token-claims.jpg)

### 5. Grant the Graph permissions for the group sync

API permissions → Add a permission → Microsoft Graph → **Application permissions**. Choose both, then click "Grant admin consent":

- `User.Read.All`: Graph asks for it to look up a person's groups.
- `GroupMember.Read.All`: reads the groups themselves.

With `GroupMember.Read.All` alone the sign-in works, but every group sync fails with `Graph: HTTP 403`. If you add a permission while the instance runs, restart `worker` and `api`: they keep their Graph token for up to 50 minutes, and the old token does not have the new permission.

![API permissions: all permissions with the status Granted](entra-sso/04-api-permissions.jpg)

`Sites.Selected` in the picture belongs to the SharePoint source and is not needed for the sign-in. `email` and `User.Read` are delegated permissions that Entra adds by itself or together with the claims.

The platform uses them for:

- the group sync every `GROUP_SYNC_MINUTES` (default 15): Graph `transitiveMemberOf` per user, including nested groups;
- the overage lookup at login.

The login itself asks only for `openid profile email`.

To keep the Graph permissions off the login app, register a second app with only these two permissions and a secret, and set `AUTH_SYNC_CLIENT_ID` and `AUTH_SYNC_CLIENT_SECRET` (step 8). Without them the sync uses the login app.

### 6. Create the groups

Groups → All groups → New group, once per row of your plan:

| Setting         | Value                                                                   |
| --------------- | ----------------------------------------------------------------------- |
| Group type      | Security                                                                |
| Group name      | for example `yacRag-Sales`                                              |
| Membership type | Assigned                                                                |
| Members         | the people who get the workspace; other groups work too (nested groups) |

![New group: type Security, name yacRag-Sales, membership type Assigned](entra-sso/05-new-group.jpg)

Open each group afterwards and note its **object ID**. You need it in step 9.

### 7. Expose an API (only for bearer tokens)

Skip this step if only browsers use the platform. AI clients connect with personal MCP keys and need no Entra token.

Scripts or other apps that call the REST API or the MCP server with an Entra access token need a token meant for this app:

1. Expose an API → set the Application ID URI to `api://<client id>`. Add a scope, for example `access_as_user`.
2. Manifest: set the requested access token version to `2`. The platform checks the issuer `https://login.microsoftonline.com/<tenant id>/v2.0`; v1 tokens carry another issuer and are refused.

Accepted audiences are `AUTH_CLIENT_ID`, `api://<AUTH_CLIENT_ID>`, `MCP_PUBLIC_URL` and `API_PUBLIC_URL`. A token for Microsoft Graph is not accepted.

### 8. Configure the instance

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

### 9. Map groups to workspaces and roles

1. Log in as the local admin ("Admin password").
2. Administration → Users → Groups → "Map group".
3. Group: the Entra group's **object ID** (recommended) or its display name. Target: a workspace with role "Member" or "Workspace admin", or a tenant role.

![Administration, Users, Groups: existing mappings and the form to map a group](walkthrough/24-admin-groups.jpg)

The picture shows an instance with Keycloak; with Entra the field is called "Group (Entra)".

Use object IDs. At login the token carries only object IDs, so a mapping by display name applies only after the next group sync (or "Sync now"). The object ID also survives a rename.

The first-start variables `DEFAULT_WORKSPACE_GROUP`, `DEFAULT_WORKSPACE_ADMIN_GROUP` and `TENANT_ADMIN_GROUP` accept object IDs or names as well. They apply only while the instance has no workspace; afterwards add mappings here.

### 10. Sign in

People click "Sign in with Microsoft" on the login page.

![Sign-in page with the button Sign in with Microsoft](entra-sso/06-sign-in.jpg)

The stored user ID is the Entra object ID (`oid`), never the e-mail address.

### Limits with Entra

- **Invitations** do not create Entra accounts (that works only with Keycloak). An invitation for an address answers `unmanaged`; the grant applies at the person's first login if the address is verified (`xms_edov`).
- **Sync agent:** `yacrag-agent login` asks only for `openid profile email offline_access`. With Entra that gives no token for this app, so use a service key with `ingest:write` (`--key`). See [Sync agent](../kb/15-sync-agent.md).

## Check

1. Sign in with an Entra account. The account lands in the mapped workspace.
2. Administration → Members → People → "Sync now". The run must finish without `Graph: HTTP …` errors in the logs.
3. Remove a test account from a group in Entra, click "Sync now": the account loses the workspace.
4. Sign out. The browser passes Microsoft's logout page and returns to `/login`.

## Troubleshooting

| Symptom                                                          | Cause                                                                  | Fix                                                                                                                       |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Start fails with `AUTH_TENANT_ID must name one Entra tenant`     | Missing or `common`/`organizations`/`consumers`                        | Set the tenant ID GUID                                                                                                    |
| Microsoft shows `AADSTS50011` (redirect URI mismatch)            | Callback not registered or wrong platform                              | Add `<PUBLIC_URL>/api/auth/callback/microsoft-entra-id` as a Web redirect URI                                             |
| Back on the login page with `oidc_failed`                        | Wrong client ID or secret, or expired secret                           | Check `AUTH_CLIENT_ID` and `AUTH_CLIENT_SECRET`; read the API log                                                         |
| Login works, but "Your account is not assigned to any workspace" | Mapping by display name, groups claim missing, or no mapping           | Map by object ID, or click "Sync now"; check the groups claim                                                             |
| Group sync fails with `Graph: HTTP 403`                          | `User.Read.All` or `GroupMember.Read.All` missing, or no admin consent | Add both as application permissions on the app used for the sync and grant admin consent, then restart `worker` and `api` |
| Removing someone from a group has no effect                      | Group sync failing                                                     | See the row above; check `AUTH_SYNC_CLIENT_*` if set                                                                      |
| `SUPERADMIN_EMAILS` or an invitation has no effect               | Address not marked as verified                                         | Add the optional claim `xms_edov` to the ID token                                                                         |
| REST or MCP answers `401 invalid_token` to an Entra token        | v1 token, or token for another audience (e.g. Graph)                   | Expose the API, request a token for `api://<client id>/<scope>`, set access token version 2                               |

## See also

- [Auth and permissions](../kb/10-auth-and-permissions.md)
- [Configuration: login and identity provider](../kb/03-configuration.md#login-and-identity-provider)
- [Worker and jobs: group sync](../kb/14-worker-and-jobs.md)
- [MCP server](../kb/12-mcp.md)
- [Operations](../kb/16-operations.md)
