---
title: Authentication and permissions
summary: How people, integrations and AI clients sign in to yacRag, how IdP groups become workspace memberships and roles, and what each role and key scope may do.
tags: [yacrag, auth, permissions, oidc, service-keys]
language: en
---

# Authentication and permissions

yacRag serves one tenant per instance. Inside an instance the **workspace** is the only unit of access: every member of a workspace reads everything in it. Rights are never taken from the source systems and never granted per document.

Who may do what is decided on every request from the app database (FR-IAM-07). Token claims only identify a person. Their workspaces and roles come from the `memberships` and `user_tenant_roles` tables, which the login and the periodic group sync fill from IdP groups and [invitations](#invitations-and-e-mail-grants).

Code:

| File                                                 | Purpose                                                                                                  |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [oidc.ts](../../packages/auth/src/oidc.ts)           | OIDC login through better-auth, handoff to the own session                                               |
| [session.ts](../../packages/auth/src/session.ts)     | Signed session cookie, login throttle, `X-Forwarded-For` handling, open-redirect guard                   |
| [local.ts](../../packages/auth/src/local.ts)         | Local accounts: second better-auth instance, links, passwords, sessions                                  |
| [principal.ts](../../packages/auth/src/principal.ts) | The `Principal` (caller) and the role checks                                                             |
| [idp.ts](../../packages/auth/src/idp.ts)             | `IdpProvider`: what differs between identity providers; Keycloak is built in                             |
| [entra.ts](../../ee/src/entra.ts)                    | Entra ID as an `IdpProvider`, groups from Microsoft Graph; part of [ee/](02-repository.md#the-ee-folder) |
| [groups.ts](../../packages/auth/src/groups.ts)       | Reading a user's groups from Keycloak                                                                    |
| [sync.ts](../../packages/auth/src/sync.ts)           | Applying groups at login and in the periodic group sync                                                  |
| [keys.ts](../../packages/auth/src/keys.ts)           | Service keys and personal MCP keys                                                                       |
| [bearer.ts](../../packages/auth/src/bearer.ts)       | IdP access tokens checked against the IdP's JWKS                                                         |
| [app.ts](../../apps/api/src/app.ts)                  | Login routes, caller resolution, CSRF guard                                                              |
| [admin.ts](../../packages/services/src/admin.ts)     | Role checks for administration                                                                           |
| [seed.ts](../../packages/services/src/seed.ts)       | Default workspace and group mappings on first start                                                      |

## Ways to authenticate

| Caller                        | Credential                                                             | Accepted by                      | Rights                                      |
| ----------------------------- | ---------------------------------------------------------------------- | -------------------------------- | ------------------------------------------- |
| Person in the browser         | Session cookie `kb_session` after IdP login                            | REST API (through the web proxy) | Own memberships and tenant roles            |
| Person with a local account   | Session cookie after `POST /api/auth/password` with the e-mail address | REST API (through the web proxy) | Own memberships and tenant roles            |
| Local admin (break-glass)     | Session cookie after `POST /api/auth/password`                         | REST API                         | `superadmin`: all workspaces, all functions |
| Integration                   | Service key `kb_sk_…` as `Authorization: Bearer`                       | REST API, MCP server             | Bound workspaces, limited by scopes         |
| Person's AI client            | Personal MCP key `kb_pk_…`                                             | MCP server only                  | The person's current rights                 |
| Script, sync agent, AI client | IdP access token as `Authorization: Bearer`                            | REST API, MCP server             | The person's memberships                    |

The API middleware in [app.ts](../../apps/api/src/app.ts) resolves the caller for every `/api/*` request:

1. If there is an `Authorization: Bearer` header, a value starting with `kb_sk_` is checked as a service key. Anything else is checked as an IdP access token. If the check fails, the answer is `401 invalid_token`. A personal key (`kb_pk_…`) is not a valid JWT, so REST refuses it with this error.
2. Otherwise the `kb_session` cookie is read. Without a valid cookie the caller is anonymous; routes that need a caller answer `401 unauthorized`.
3. CSRF guard: a request authenticated by cookie with method `POST`, `PUT`, `PATCH` or `DELETE` must carry the header `X-KB-Request`. Without it the API answers `403 csrf`. The sign-in with a password and the routes for local accounts need it without a cookie as well, so a foreign site cannot sign a visitor in to another account. A foreign site cannot send a custom header without CORS. The web client sets `X-KB-Request: 1` on every changing call.

## IdP login (OIDC)

yacRag supports Keycloak and Microsoft Entra ID (`AUTH_PROVIDER=keycloak` or `entra`). Shibboleth is supported only through Keycloak as a broker (decision H1, FR-IAM-09); the platform itself speaks only OIDC. The direct sign-in with Entra ID is part of [ee/](02-repository.md#the-ee-folder) and needs a commercial license above 10 users; Keycloak, also with Entra ID behind it, is free.

The OIDC round trip uses the generic OAuth plugin of better-auth, **without a database** (stateless). better-auth only performs the round trip. After it, the platform starts its own signed session. The reason, from the code comments: what the token says travels through a short **handoff row** in the app database, so the callback and the finishing step may hit different API instances.

Settings used by the login:

- Scopes `openid profile email`, PKCE enabled (`pkce: true`).
- better-auth base path `/api/auth`, base URL `API_PUBLIC_URL`, trusted origins `PUBLIC_URL` and `API_PUBLIC_URL`.
- better-auth's own cookies use the prefix `kb_auth` and live 5 minutes; they are `Secure` when `API_PUBLIC_URL` starts with `https://`.
- Provider IDs, and with them the callback paths: `keycloak` and `microsoft-entra-id`.

### Login flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant Web as Web app (/api proxy)
  participant API
  participant IdP as Keycloak / Entra ID
  participant App as App DB

  B->>Web: GET /api/auth/login?next=/chat
  Web->>API: forwarded (X-Forwarded-For appended)
  API->>API: better-auth signInSocial (state, PKCE)
  API-->>B: 302 to IdP authorize URL + kb_auth cookies
  B->>IdP: sign in
  IdP-->>B: 302 to /api/auth/callback/<provider>?code=…
  B->>Web: GET /api/auth/callback/<provider>
  Web->>API: forwarded
  API->>IdP: code + PKCE verifier → tokens, profile
  API->>App: handoff row (5 min): stable ID, name, email, groups
  API-->>B: 302 to /api/auth/done?next=/chat
  B->>Web: GET /api/auth/done
  Web->>API: forwarded
  API->>App: take handoff row (read once, deleted)
  API->>API: sign out of better-auth (clear kb_auth cookies)
  API->>App: upsert user, groups → memberships and roles
  API->>App: audit "login"
  API-->>B: Set-Cookie kb_session, 302 to PUBLIC_URL + next
```

Steps in detail:

1. **Sign-in.** The login page links to `/api/auth/login?next=<path>`. `GET /api/auth/login` calls better-auth `signInSocial` with `callbackURL = <API_PUBLIC_URL>/api/auth/done?next=…` and `errorCallbackURL = <PUBLIC_URL>/login?error=oidc_failed`. It answers `302` to the IdP and passes better-auth's state cookies on. Without OIDC configured it redirects to `/login?error=oidc_disabled`.
2. **Callback.** The IdP sends the browser to `/api/auth/callback/<provider>` (`GET` or `POST`). better-auth exchanges the code. Its `mapProfileToUser` hook reads the identity from the profile and writes it to the handoff row under a random key, valid 5 minutes. The key rides in the `name` field of better-auth's short-lived session; nothing else is stored. `overrideUserInfo: true` makes every login write a fresh key (CHANGELOG: before, a second login after an API start failed with `no_identity`).
3. **Done.** `GET /api/auth/done` reads better-auth's session, signs it out (clearing the `kb_auth` cookies) and takes the handoff row. Taking deletes the row in the same transaction, so a key works once. Then `applyLogin` writes the user row and turns groups into memberships. The API adds the audit entry `login`, sets `kb_session` and redirects to `PUBLIC_URL` plus `next`. `next` must be a local path (no `//`, no `/\`); anything else becomes `/`.
4. **Errors.** A missing better-auth session redirects to `/login?error=no_session`, a missing handoff row to `/login?error=no_identity`.

### Identity from the token

`identityOf` in [oidc.ts](../../packages/auth/src/oidc.ts), with the claims each `IdpProvider` names:

| Field                 | Keycloak                                                                    | Entra ID                         |
| --------------------- | --------------------------------------------------------------------------- | -------------------------------- |
| Stable ID (FR-IAM-10) | `subject-id`, else `pairwise-id`, else `sub`, else `eduPersonPrincipalName` | `oid`                            |
| Stored user ID        | `keycloak:<id>`                                                             | `entra:<id>`                     |
| Name                  | `name`, else `preferred_username`                                           | same                             |
| Email                 | `email`, else `preferred_username`, lower-cased                             | same                             |
| Groups                | claim named by `AUTH_GROUPS_CLAIM` (default `groups`), leading `/` removed  | same claim                       |
| Overage               | –                                                                           | `_claim_names` contains `groups` |

The ID never comes from the email address or the display name. If no ID can be read, the login ends with `no_identity`.

**Entra group overage.** When a user has more groups than fit into the token, Entra sends `_claim_names` instead of the list. The login then reads the groups right away through Microsoft Graph `transitiveMemberOf`, so the first request already has the right workspaces. If that call fails, the groups from the token are used.

### Session cookie

| Property | Value                                                                                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name     | `kb_session`                                                                                                                                                           |
| Content  | Base64url JSON `{ uid, name, method, exp }` (local accounts also `sid`, see [Local accounts](#local-accounts)) plus an HMAC-SHA256 signature with `BETTER_AUTH_SECRET` |
| Flags    | `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when `PUBLIC_URL` starts with `https://`                                                                                |
| Lifetime | `SESSION_HOURS`, default 8, allowed 1–8                                                                                                                                |
| Storage  | None on the server; the signature and `exp` are checked on each request                                                                                                |

The cookie is first-party: the browser talks only to the web origin, and the web app forwards `/api/*` to the API (see [13-web-app.md](13-web-app.md)). Keys and tokens never reach browser code.

The 8-hour limit matters for Shibboleth: SAML has no query API, so a removal there applies from the next login, and the session length bounds that delay (FR-IAM-11).

`POST /api/auth/logout` clears the cookie in the browser. After an OIDC login it also returns the IdP's end-session address (Keycloak `…/protocol/openid-connect/logout`, Entra `…/oauth2/v2.0/logout`) with the ID token as `id_token_hint`; the ID token is kept server-side in `auth_handoff` for the session's lifetime, the cookie only carries its key. The Keycloak client needs "Valid post logout redirect URIs" (e.g. `+`). Sessions have no server-side list. To end every session at once, change `BETTER_AUTH_SECRET` (and `ADMIN_PASSWORD` if it may be known) and redeploy, as the architecture document recommends.

## IdP client setup

### Keycloak

The dev realm template is [realm-kb.json](../../docker/keycloak/realm-kb.json).

| Client                                                   | Purpose              | Settings                                                                                                                               |
| -------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Web app client (`AUTH_CLIENT_ID`, dev `kb-web`)          | Browser login        | Confidential, standard flow (Authorization Code), PKCE S256, redirect URI `<PUBLIC_URL>/api/auth/callback/keycloak`                    |
|                                                          | Groups mapper        | Group membership mapper, claim name `groups`, full path off, in ID token, access token and userinfo                                    |
|                                                          | Audience mapper      | Adds the client's own ID as audience to access tokens, so bearer tokens are accepted (see below)                                       |
| Group sync client (`AUTH_SYNC_CLIENT_ID`, dev `kb-sync`) | Periodic group sync  | Confidential, service account enabled, realm-management roles `view-users` and `query-groups` (the template also grants `query-users`) |
| Sync agent client (dev `kb-agent`)                       | `yacrag-agent login` | Public client, OAuth 2.0 Device Authorization Grant enabled, audience mapper for the web client ID                                     |

Configuration: `AUTH_PROVIDER=keycloak`, `AUTH_ISSUER` (realm URL, e.g. `https://idp.example.de/realms/kb`), `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`, `AUTH_SYNC_CLIENT_ID`, `AUTH_SYNC_CLIENT_SECRET`.

The sync agent's client ID defaults to `kb-agent` (`--client`). AI clients need no IdP client of their own; they use personal MCP keys (see [12-mcp.md](12-mcp.md)).

### Entra ID

- App registration with redirect URI `<PUBLIC_URL>/api/auth/callback/microsoft-entra-id`.
- Groups claim in the token (claim name per `AUTH_GROUPS_CLAIM`, default `groups`).
- Microsoft Graph **application** permissions `User.Read.All` and `GroupMember.Read.All` for the group sync and for overage resolution.
- Configuration: `AUTH_PROVIDER=entra`, `AUTH_TENANT_ID` (one tenant; `common`, `organizations` and `consumers` are refused at start), `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`. The group sync uses `AUTH_SYNC_CLIENT_ID`/`AUTH_SYNC_CLIENT_SECRET` if set, else the same app.
- For bearer tokens the audience must be the app ID or `api://<app ID>`.

Step by step with screenshots: [Single sign-on with Entra ID](../howtos/entra-sso.md).

### Start-up checks

[config.ts](../../packages/core/src/config.ts) refuses to start when:

- `AUTH_PROVIDER` is not `none` and `AUTH_CLIENT_ID` or `AUTH_CLIENT_SECRET` is missing;
- Keycloak is chosen without `AUTH_ISSUER`;
- Entra is chosen without a single `AUTH_TENANT_ID`;
- neither an IdP nor a local admin is configured (`LOCAL_ACCOUNTS` alone is not enough: somebody has to send the first invitation);
- `BETTER_AUTH_SECRET` is shorter than 32 characters.

## Local admin (break-glass)

The local admin exists for the first setup, before any group mapping exists, and for IdP outages (FR-IAM-13).

- Configured with `ADMIN_USER` and `ADMIN_PASSWORD`, both or neither. The password must have at least 16 characters and must not be a placeholder such as `changeme`, `password`, `secret` or `admin`; otherwise the instance does not start.
- Login: `POST /api/auth/password` with `{ "user": "…", "password": "…" }`. Both values are compared in constant time.
- Success sets a `kb_session` cookie for the fixed user ID `local:admin` with method `password`, valid `SESSION_HOURS`.
- The principal has the tenant role `superadmin` and every workspace of the instance with role `admin`. It does not depend on group mappings.
- Login page: under "Admin password", folded away when OIDC is configured, open when it is the only login.
- `GET /api/auth/config` tells the login page what is available: `{ instanceName, edition, sourceCodeUrl, oidc: { provider } | null, password, accounts, signup, resetByMail }`.

**Throttle.** 10 failed attempts block a client for 15 minutes (`429 throttled`). For local accounts, 30 failed attempts on one address block that address as well; the local admin is exempt from this second rule, so nobody can block the emergency access from outside. The client is read from `X-Forwarded-For` by `clientOf` in [session.ts](../../packages/auth/src/session.ts): the web app's `/api` proxy appends its direct peer, and every reverse proxy in front of it appended one entry before that. `TRUSTED_PROXY_HOPS` says how many such proxies there are (Traefik/Coolify: 1; `docker-compose.yml` sets 1 for the API). The client is the entry that many places left of the last one. Entries further left came from the caller and are ignored, so a caller cannot dodge the block with its own header. If the header is shorter (the API reached without the web app), its first entry counts. The counter lives in the memory of one API process.

Example with Traefik, `TRUSTED_PROXY_HOPS=1`: browser `9.9.9.9` → Traefik writes `9.9.9.9` → web appends Traefik's address → API sees `9.9.9.9, 172.18.0.2` and counts `9.9.9.9`. With `0` it would count `172.18.0.2`, so all browsers would share one counter. Set `0` only when the web app is reached without a reverse proxy (`WEB_BIND` public).

**Audit.** Every success writes `login`, every failure `login.failed`, both with actor type `local_admin` and the client address in `details`. A failed attempt records the entered user name (at most 100 characters), never the password.

Note: the architecture document says every super-admin login also writes a `warn` log line for monitoring. The code writes only the audit entry.

## Roles

### Workspace roles and tenant roles

Defined in [enums.ts](../../packages/shared/src/enums.ts):

- Workspace roles: `member`, `admin`.
- Tenant roles: `tenant_admin`, `workspace_creator`, `superadmin`. `superadmin` is only the local admin and cannot be granted by a group mapping.

Checks in [principal.ts](../../packages/auth/src/principal.ts):

| Check                  | True when                                    |
| ---------------------- | -------------------------------------------- |
| `isSuperAdmin`         | tenant role `superadmin`                     |
| `isTenantAdmin`        | super admin or `tenant_admin`                |
| `isWorkspaceAdmin(ws)` | tenant admin, or role `admin` in `ws`        |
| `canRead(ws)`          | the principal has `ws` in its workspace list |
| `hasScope(scope)`      | not a service key, or the key has the scope  |

A tenant admin may administer every workspace but **reads content only where they are a member**. The local admin reads everything, because it gets every workspace in its list.

### What each role may do

Each row includes the rights of the rows above it.

| Role            | May                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Member          | Search, chat, drafts, MCP, read documents of the workspace; read and write wiki pages: create, edit, move, delete, restore versions, create and delete folders, upload images; upload files into the source „Uploads“ and replace or delete their own uploads                                                                                                                                                                                                                                                                                                                                                         |
| Workspace admin | Create and delete wiki spaces; edit the workspace (name, description, chat instructions); list its members; open the chunk inspector (`GET /api/documents/:id/chunks`); correct document attributes and tags; assign sources to workspaces it administers (with the confirmation `confirmReadableByAll`); start a sync or full resync; pause sources, set their colour; test sources; create, configure and delete sources of every type except server folders, reaching public addresses only (`publicOnly`); upload through the sync agent routes with its own login; replace or delete any upload of the workspace |
| Tenant admin    | Create and delete workspaces; manage group mappings; start the group sync by hand; list all users; create, configure and delete every source including credentials (FR-IAM-05); manage all service keys; change instance settings; read the audit log; start re-tagging of all documents                                                                                                                                                                                                                                                                                                                              |
| Super admin     | Everything in every workspace; only the local admin                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Why sources are split: a source reaches out from the server, so the server must not be pointed at its own network. Workspace admins connect external sources (web site, Git, BookStack, SharePoint, S3, sync agent), and the server reaches only public addresses for them. Server folders read the server's own disk, so only tenant admins create them; the platform's own S3 keys are tenant-admin only too. Credentials stay with their target: when a workspace admin changes anything but filters and presentation (`include`, `exclude`, `uriBase` …) in a source's `config`, the stored credentials no longer apply. The request needs new credentials (else `400 secrets_required`), and they replace the old ones completely. So a token a tenant admin entered can neither be sent to another host nor used for another repository, bucket or site. Details: [06-connectors.md](06-connectors.md#public-addresses-only-publiconly), [admin.ts](../../packages/services/src/admin.ts).

Note: `patchDocument` in [search.ts](../../packages/services/src/search.ts) lets any principal with **any** tenant role change document attributes, so a workspace creator may correct tags without being a workspace admin. The code comment says "Workspace admins only".

Note: README and PRD (FR-IAM-05, FR-IAM-14) say workspace admins may create service keys for their own workspaces. The code allows service keys only for tenant admins; the architecture document lists this as open.

### Service keys never administer

Every function in [admin.ts](../../packages/services/src/admin.ts) first rejects service keys with `403 user_required`. Chat, drafts, saving preferences and personal keys also require a person.

## Group mapping and memberships

Membership is not maintained in yacrag. A **group mapping** links an IdP group either to a workspace and a workspace role, or to a tenant role (never both, see `GroupMappingInput` in [api.ts](../../packages/shared/src/api.ts)). Tenant admins maintain mappings in the web app under Administration → Users, tab "Groups" ("Verwaltung → Benutzer → Gruppen").

How groups become rights (`grantsFor` and `applyGroups` in [repos.ts](../../packages/db-app/src/repos.ts)):

1. The user's groups are stored in `user_groups`.
2. Every mapping whose `idpGroup` is among the user's groups grants its workspace role or tenant role.
3. If two groups map to the same workspace, `admin` wins over `member`.
4. `memberships` and `user_tenant_roles` of the user are replaced in one transaction.

Group names:

- Keycloak: the group name (the mapper is set to not include the full path; a leading `/` is removed).
- Entra: the group sync and the overage lookup through Graph return both the object ID and the display name, so a mapping may name either. At login without overage, only the values of the groups claim are known; with a claim of object IDs, a mapping by display name applies only after the next group sync. The object ID is stable.

A new or deleted mapping applies to everyone at once: the API re-applies all mappings to the stored groups of every user (`reapplyAll`). Nobody needs to log in again.

### Deny by default (FR-IAM-12)

A user without a matching group is still created, but gets no workspace. The web app then shows only the message "Your account is not assigned to any workspace. Please contact your IT (group missing)." (German: „Ihr Konto ist keinem Workspace zugeordnet. Bitte wenden Sie sich an Ihre IT (Gruppe fehlt).“). Users with any admin role do not see this message, because they can still reach the administration.

Note: the login page also knows an error code `no_workspace` with the same text, but the API never redirects with it; the message comes from the app shell.

## Group sync and revocation

Rights must follow the IdP without a new login (FR-IAM-06, target: at most 15 minutes).

- **Schedule.** The worker runs the pg-boss queue `group-sync` with the cron `*/GROUP_SYNC_MINUTES * * * *`. `GROUP_SYNC_MINUTES` defaults to 15 and allows 1–59. The queue is a singleton, expires after 15 minutes and retries once.
- **By hand.** Tenant admins start a run with `POST /api/admin/group-sync` (button "Sync now" on Administration → Members, tab "People").
- **Keycloak.** Admin REST API `GET /admin/realms/<realm>/users/<id>/groups` with a client-credentials token of the sync client.
- **Entra.** Graph `GET /users/<oid>/transitiveMemberOf/microsoft.graph.group` with an app token; covers nested groups and overage, follows paging and honours `429 Retry-After`.
- **Who is checked.** Every user with login method `oidc`.
- Without a group source (Keycloak without sync client, Entra without tenant) the job does nothing.

Effects of a run:

| Case                                       | Result                                                                             |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| Groups changed                             | Memberships and tenant roles replaced with what the IdP says now                   |
| IdP answers `404` for the user             | The user is treated as having no groups and loses everything                       |
| User lost every membership and tenant role | Their open MCP tasks are cancelled with the message „Zugriff entzogen“ (FR-IAM-08) |
| IdP call fails for one user                | Counted as failed; that user's memberships stay unchanged                          |

Because rights are read from the database on every request, a revocation takes effect at the next request after the sync for every credential that acts as the person: the session cookie, personal MCP keys and IdP bearer tokens. The session cookie itself stays valid until it expires, but it carries no rights.

A user row with `disabled` set gets no principal at all.

## Local accounts

People with e-mail address and password, kept in the app database (`LOCAL_ACCOUNTS=true`, off by default). They work without an identity provider or next to one. Setup: [Local accounts with e-mail and password](../howtos/local-accounts.md).

- **better-auth stores them, yacRag serves them.** [local.ts](../../packages/auth/src/local.ts) creates a second better-auth instance with a database (tables `auth_*`), used on the server only: none of its HTTP routes is reachable and its sign-up is closed. Passwords are hashed with scrypt. The user ID is `account:<id>`, the method `password`.
- **The link proves the address.** Invitation and registration send the same link `<PUBLIC_URL>/invite#<token>`. Only after it does the person choose name and password, so nobody can prepare a password for a foreign address. The address counts as verified; grants and `SUPERADMIN_EMAILS` apply.
- **Links** work once, for 7 days (invitation) or 1 hour (new password), and only their hash is stored. A new link replaces the old one. The token is behind `#`, so it reaches no server log and no referrer. Opening the page does not use it up, because mail scanners open links.
- **Who sees a link.** The mail goes to the address. Without a mail server, or when sending fails, only a super admin gets the link in the answer. A workspace admin never does: they could invite an address from `SUPERADMIN_EMAILS` and accept the link themselves. The audit log never contains links.
- **Sessions** are rows in `auth_sessions`; the cookie carries the ID as `sid` and every request checks it. A new password ends all sessions, a changed one all others. Signing out deletes the row. With `LOCAL_ACCOUNTS` switched off, sessions and personal keys of local accounts stop working.
- **Same answer for every address.** Registration and "Forgot password?" answer `202` and do the work afterwards, so neither the text nor the duration tells whether an account exists. At most 3 mails per address and 30 requests per client and hour; the address limit is silent.
- **Passwords:** 12 to 128 characters, not the own address, not a common one (`checkPassword` in [local-accounts.ts](../../packages/services/src/local-accounts.ts)).
- **Lock.** Tenant admins lock any account, also one from the IdP: sessions, bearer tokens and personal MCP keys stop, open tasks are cancelled. A lock is for the person: it covers every account with the same verified address, ends open invitation links and keeps the address from getting another account. Signing in at the IdP changes nothing on a locked account, so a new address there does not release the old one. Addresses the IdP does not mark as verified are not matched: lock each account of the person then. Super admins are left to super admins. Nobody locks themselves, and without a local admin the last active super admin cannot be locked.
- **Both kinds on one instance.** An invitation creates an account at the IdP unless `account: "local"` is chosen. The same address may have both; each gets the rights of its grants.

Mails go out through [mail.ts](../../packages/core/src/mail.ts) directly from the API, not through the job queue: the inviting person sees at once whether it worked, and no link ends up in a job table. The texts are in [mail-texts.ts](../../packages/services/src/mail-texts.ts), in the language of the request.

## Invitations and e-mail grants

Besides group mappings, access can be granted to an e-mail address ([admin.ts](../../packages/services/src/admin.ts), `EmailGrantRepo` in [repos.ts](../../packages/db-app/src/repos.ts), table `email_grants`).

| Who                                             | May                                                                                                                           |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `superadmin` (local admin, `SUPERADMIN_EMAILS`) | Everything; every workspace as admin; grant and revoke `workspace_creator`, `tenant_admin` by e-mail (Administration → Roles) |
| `workspace_creator`                             | Create workspaces; the creator becomes admin of the new workspace through a grant on their own verified address               |
| Tenant admin                                    | Create workspaces (optionally with a first admin by e-mail), invite into every workspace                                      |
| Workspace admin                                 | Invite members and admins into their workspace, revoke invitations                                                            |

- **Applied with the groups.** `MembershipRepo.applyGroups` adds the grants of the user's address to the group grants at login and group sync (admin wins over member). Changing a grant re-applies the access of matching accounts at once.
- **Verified addresses only.** A grant applies only if the IdP marks the address as verified: Keycloak `email_verified`, Entra the optional claim `xms_edov`. Local accounts are verified by the link they were created with. Stored as `users.email_verified`; the `preferred_username` never counts. Without this anyone could claim an address.
- **IdP no longer knows the user.** The group sync then drops e-mail grants too, so personal MCP keys stop working.
- **Revoking** an invitation removes only that grant; access through a group mapping stays.
- **Superadmins from config.** At every API start `syncSuperadmins` ([seed.ts](../../packages/services/src/seed.ts)) makes the `config` grants of `superadmin` exactly `SUPERADMIN_EMAILS`. They cannot be revoked in the app (`409 config`). A superadmin from config gets every workspace with role `admin`, like the local admin.
- **Accounts.** With Keycloak, `AUTH_SYNC_CLIENT_*` and `INVITE_CREATE_ACCOUNTS=true`, an invitation for an address without a Keycloak account creates it (`KeycloakAccounts` in [accounts.ts](../../packages/auth/src/accounts.ts)) and sends Keycloak's "execute actions" mail (verify address, set password; valid 7 days; link back to `PUBLIC_URL`). The sync client needs the realm-management role `manage-users`, the realm needs SMTP, and `PUBLIC_URL` must be a valid redirect URI of `AUTH_CLIENT_ID`. Existing accounts get no mail. The answer says what happened: `existing`, `created` (with `mailSent`), `unmanaged` (no account creation configured; access applies at the person's first login) or `failed` (with `message`; the grant is stored anyway). For a local account, `created` means the link was made; `link` is filled only for super admins and only when no mail went out.
- **Routes:** `GET/POST /api/admin/workspaces/:id/invites`, `DELETE /api/admin/workspaces/:id/invites/:inviteId`, `GET/POST /api/admin/roles`, `DELETE /api/admin/roles/:id`, `POST /api/admin/roles/:id/resend`; `POST /api/admin/workspaces` accepts `adminEmail`.
- **Audit:** `invite.create`, `invite.revoke`, `invite.account`, `role.grant`, `role.revoke`, `superadmin.sync`.

## First start: default workspace and mappings

On API start, after the migrations, [seed.ts](../../packages/services/src/seed.ts) runs once per instance. It exists so the first IdP login lands in a workspace instead of "no workspace". This feature is listed under "Unreleased" in the CHANGELOG.

It runs only while the instance has **no workspace at all** and `DEFAULT_WORKSPACE` is not empty. Then it:

1. creates the workspace `DEFAULT_WORKSPACE` (default `Allgemein`);
2. creates the mappings that are configured:

   | Variable                        | Mapping                                                                         |
   | ------------------------------- | ------------------------------------------------------------------------------- |
   | `DEFAULT_WORKSPACE_GROUP`       | group → default workspace, role `member`                                        |
   | `DEFAULT_WORKSPACE_ADMIN_GROUP` | group → default workspace, role `admin`                                         |
   | `TENANT_ADMIN_GROUP`            | group → tenant role `tenant_admin` (skipped if the same mapping already exists) |

3. re-applies all mappings, so people who logged in before get their rights now;
4. writes the audit entry `workspace.seed` with actor `system`.

Set `DEFAULT_WORKSPACE=` (empty) to switch seeding off. Without the group variables the workspace exists, but nobody sees it until a tenant admin adds a mapping (deny by default still holds). Once a workspace exists, the variables are ignored; later changes go through the administration.

Example for the Keycloak dev realm:

```bash
DEFAULT_WORKSPACE=Allgemein
DEFAULT_WORKSPACE_GROUP=kb-allgemein
DEFAULT_WORKSPACE_ADMIN_GROUP=kb-allgemein-admins
TENANT_ADMIN_GROUP=kb-mandanten-admins
```

## Service keys

Service keys are for integrations and automations without a person (FR-IAM-14, FR-IAM-15). The implementation is in [keys.ts](../../packages/auth/src/keys.ts); better-auth's API-key plugin is not used because better-auth runs without a database.

| Property                 | Value                                                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Format                   | `kb_sk_` + 32 random bytes, base64url                                                                                         |
| Storage                  | SHA-256 hash in `service_keys`; the first 12 characters as display prefix; the plain key is shown once in the create response |
| Binding                  | One, several, or all workspaces (`allWorkspaces`, which includes workspaces created later)                                    |
| Role in bound workspaces | `member`                                                                                                                      |
| Required fields          | Name, at least one scope, expiry date                                                                                         |
| Lifetime                 | Expiry in the future and at most 365 days away                                                                                |
| Revocation               | `DELETE /api/admin/keys/:id`; takes effect at once                                                                            |
| Last used                | `lastUsedAt` updated on each use                                                                                              |
| Workspace deleted        | The workspace is removed from every key's binding; a key left without workspaces is revoked                                   |
| Managed by               | Tenant admins and the local admin (Administration → API)                                                                      |

Scopes:

| Scope          | Opens                                                                                                                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search:read`  | `POST /api/search`, `GET /api/documents` and `/api/documents/:id`, `/text`, `/file`, `GET /api/tags`, `GET /api/sources`; MCP `search`, `get_document`, `list_tags`, `list_sources`, `start_research` |
| `wiki:read`    | Reading wiki spaces, pages, folders, versions and images                                                                                                                                              |
| `wiki:write`   | Reading plus creating, changing, moving, deleting and restoring pages, folders and images (not spaces)                                                                                                |
| `ingest:write` | Push API (`/api/push/…`); sync agent uploads (`/api/agent/…`) when the key covers every workspace of the agent source                                                                                 |
| `mcp`          | Using the MCP server at all; tools still need the scope that matches them                                                                                                                             |

`mcp` alone opens nothing (CHANGELOG "Sicherheit", FR-IAM-14): MCP tools act within the key's other scopes. A request missing a scope gets `403 scope_required`. A push into a workspace outside the binding gets `403 workspace_forbidden`.

Limits: service keys never reach administration (`403 user_required`), chat or drafts. A rate limit per key (FR-IAM-15) is not implemented; the architecture document lists it as open.

## Personal MCP keys

Each person can create keys for their own AI clients under "My access" („Mein Zugang“, route `/profile`).

| Property    | Value                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------ |
| Format      | `kb_pk_` + 32 random bytes, base64url                                                                  |
| Storage     | SHA-256 hash in `personal_keys` (migration `0007_personal_keys`); plain key shown once                 |
| Lifetime    | Expiry required, at most 365 days                                                                      |
| Limit       | 10 active keys per person                                                                              |
| Who         | Only people with an IdP login (`kind: user`); the local admin cannot create them                       |
| Rights      | The person's rights **at request time**: memberships, tenant roles, disabled flag                      |
| Accepted by | The MCP server only, as `Authorization: Bearer` or in the URL `/mcp/<key>` for clients without headers |
| Routes      | `GET /api/me/keys`, `POST /api/me/keys`, `DELETE /api/me/keys/:id`                                     |
| Audit       | `personal_key.create`, `personal_key.revoke`                                                           |

The distinct prefix lets REST refuse personal keys by their look alone. Details on the MCP side are in [12-mcp.md](12-mcp.md).

## IdP bearer tokens

[bearer.ts](../../packages/auth/src/bearer.ts) accepts access tokens of the tenant's IdP for the REST API and the MCP server (FR-MCP-03, FR-WIK-08). The sync agent uses this path after `yacrag-agent login`.

| Check             | Keycloak                                                                       | Entra ID                                                         |
| ----------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Issuer            | `AUTH_ISSUER`                                                                  | `https://login.microsoftonline.com/<AUTH_TENANT_ID>/v2.0`        |
| Keys (JWKS)       | `<issuer>/protocol/openid-connect/certs`                                       | `https://login.microsoftonline.com/<tenant>/discovery/v2.0/keys` |
| Audience (any of) | `AUTH_CLIENT_ID`, `api://<AUTH_CLIENT_ID>`, `MCP_PUBLIC_URL`, `API_PUBLIC_URL` | same                                                             |
| Clock tolerance   | 30 seconds                                                                     | 30 seconds                                                       |

The audience `account` is deliberately not accepted, because every Keycloak client in a realm gets it. That is why the Keycloak clients need the audience mapper.

The token only identifies the person. Rights come from the stored memberships, not from the token's groups. A person who has never logged in to the web app has no user row and gets nothing. Audit entries from this path carry the actor type `mcp_client`.

## Audit log

Every write action is recorded with who did it, from the web UI, REST, MCP or a service key (NFR-06).

- Table `audit_log` in the app database: `at`, `actor`, `actor_type`, `action`, `target`, `details`.
- Actor types: `user`, `local_admin`, `service_key`, `mcp_client`, `system`.
- Read access: tenant admins through `GET /api/admin/audit` (`limit` 1–1000, default 200; `actor` exact match; `action` prefix match) and the page Administration → Audit, which also exports CSV.

Actions written by the code:

| Area           | Actions                                                                                                                                                                           |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Login          | `login`, `login.failed`                                                                                                                                                           |
| Accounts       | `account.create`, `account.signup`, `account.reset_requested`, `account.password_reset`, `account.password_change`, `account.lock`, `account.unlock`                              |
| Mail           | `mail.test`                                                                                                                                                                       |
| Personal keys  | `personal_key.create`, `personal_key.revoke`                                                                                                                                      |
| Service keys   | `key.create`, `key.revoke`                                                                                                                                                        |
| Workspaces     | `workspace.create`, `workspace.update`, `workspace.delete`, `workspace.seed`                                                                                                      |
| Group mappings | `mapping.create`, `mapping.delete`                                                                                                                                                |
| Sources        | `connector.create`, `connector.update`, `connector.delete`, `connector.sync`                                                                                                      |
| Settings       | `settings.update`                                                                                                                                                                 |
| Documents      | `document.patch`                                                                                                                                                                  |
| Push API       | `push.put`, `push.delete`                                                                                                                                                         |
| Wiki           | `wiki.space.create`, `wiki.space.delete`, `wiki.page.create`, `wiki.page.update`, `wiki.page.delete`, `wiki.folder.create`, `wiki.folder.delete`, `wiki.move`, `wiki.file.upload` |

Read access (searches, document reads) is not written to the audit log.

## Related

- [11-rest-api.md](11-rest-api.md): every route with its authentication
- [12-mcp.md](12-mcp.md): MCP authentication and tools
- [13-web-app.md](13-web-app.md): login page, `/api` proxy, admin pages
- [03-configuration.md](03-configuration.md): all environment variables
- [14-worker-and-jobs.md](14-worker-and-jobs.md): the group sync job
- [15-sync-agent.md](15-sync-agent.md): device login of the sync agent
