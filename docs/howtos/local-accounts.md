---
title: Local accounts with e-mail and password
summary: Let people sign in to yacRag with e-mail address and password, without an identity provider or next to one - SMTP, invitations, optional self-registration, password reset, locking, and Mailpit for development.
tags: [yacrag, howto, accounts, smtp, login]
language: en
---

# Local accounts with e-mail and password

This guide sets up accounts that live in yacRag itself. People get them by invitation, choose their own password through a link in a mail, and reset it themselves. An identity provider is not needed, but both work side by side: company staff through Keycloak or Entra ID, external people with a local account.

Local accounts are off by default. Without `LOCAL_ACCOUNTS=true` nothing changes.

## Before you start

- A running instance with the local admin ([Set up an instance](setup.md)). The local admin (`ADMIN_USER`) stays the emergency access.
- `PUBLIC_URL` is the address people open in the browser. The links in the mails start with it.
- An SMTP server and a sender address. It works without one too, see [Without a mail server](#without-a-mail-server).

## Steps

### 1. Set the variables

```bash
LOCAL_ACCOUNTS=true

SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURITY=starttls
SMTP_USER=yacrag@example.com
SMTP_PASSWORD=<password of the mailbox>
MAIL_FROM=yacRag <noreply@example.com>
```

| `SMTP_SECURITY` | Meaning                                                                                              |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| `starttls`      | Default, usually port 587. Sending fails if the server offers no encryption; there is no plain text. |
| `tls`           | Encrypted from the start, usually port 465. Set `SMTP_PORT=465` with it.                             |
| `none`          | No encryption, for Mailpit or a relay in the same network. Refused with a password in production.    |

Restart the API. If a setting is missing or wrong, it stops with `Invalid configuration` and names the setting.

### 2. Send a test mail

Sign in as super admin and open Administration → Settings → General. The card "Outgoing e-mail and local accounts" shows the server, the sender and what is switched on. Enter your address and choose "Send test e-mail". If the server refuses the mail, the card shows its answer.

If mails end up in the spam folder, check the SPF, DKIM and DMARC records of the sender's domain.

### 3. Invite people

Administration → Members → Invitations: enter the address, choose the role, "Invite". On an instance that also has an identity provider, you choose the kind of account as well; the default stays the identity provider.

The person gets a mail with a link, sets name and password, and is signed in. The link works once and for 7 days. "Send invitation again" creates a new link; the one before stops working. Revoking the last invitation of an address makes its open link invalid.

A tenant role for an address (Administration → Users → Roles) invites the same way. Addresses in `SUPERADMIN_EMAILS` get no mail by themselves: choose "Send invitation" next to them in that list.

### 4. Optional: self-registration

```bash
SIGNUP_EMAIL_DOMAINS=example.com, example.org
```

The sign-in page then offers "Create account". Only addresses of exactly these domains get a mail; subdomains have to be listed on their own. The page answers the same for every address, so nobody learns which addresses exist or which domains are allowed. Self-registration needs SMTP.

A new account has no workspace and sees nothing until an admin invites the address into one.

## Without a mail server

Leave `SMTP_HOST` empty. When a **super admin** invites someone or starts a password reset, the page shows the link once, to copy and pass on over a trusted channel. Other admins can invite, but do not see the link, because whoever has it counts as the owner of the address. "Forgot password?" is not offered.

The same happens when the mail server refuses a mail.

## Passwords and locked accounts

| Task                | Where                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Forgotten password  | "Forgot password?" on the sign-in page. The link is valid for 1 hour and ends all sessions.                                |
| Change the password | "My access & MCP" → "Change password". All other sessions end.                                                             |
| Start a reset       | Administration → Members, key symbol next to the person (super admin)                                                      |
| Lock, unlock        | Administration → Members, lock symbol next to the person (tenant admin). Also works for people from the identity provider. |

A password has 12 to 128 characters. Very common ones and the own address are refused; there are no rules about digits or special characters.

A lock works at once: sessions, access tokens and personal MCP keys stop, running tasks are cancelled. Chats and documents stay. It covers every account of the person with the same verified address, and the address gets no new one until it is unlocked. Nobody can lock themselves, and only super admins can lock a super admin.

After 10 failed attempts from one client, or 30 for one address, sign-in is blocked for 15 minutes. An address gets at most 3 mails for registration or a new password per hour.

## Development with Mailpit

[Mailpit](https://mailpit.axllent.org) catches all mails and delivers none.

```bash
pnpm db:up         # Mailpit joins the network of the dev stack
pnpm mail:up       # inbox: http://localhost:8025
```

Then uncomment the block in `.env` (it comes from [.env.example](../../.env.example)) and restart `pnpm dev`. The dev Keycloak sends its invitation mails there as well. Its realm is only imported once: for a realm from before 0.2.9 enter host `mailpit` and port `1025` under Realm settings → Email.

`pnpm mail:down` stops it. The mails are gone afterwards.

## Troubleshooting

| Symptom                                                     | Cause                                                   | Fix                                                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The card in the settings says that no mail server is set up | `SMTP_HOST` is empty for the API                        | Set it and restart the API                                                                 |
| Test mail fails with an authentication error                | Wrong user or password, or SMTP sign-in is switched off | Check them with the provider; many need an app password                                    |
| Test mail fails with a time-out                             | Port blocked, or `starttls` and `tls` mixed up          | Port 587 with `starttls`, port 465 with `tls`; many hosters block outgoing mail by default |
| "The link has expired or was already used"                  | Older than 7 days (reset: 1 hour), used, or a newer one | "Send invitation again", or "Forgot password?"                                             |
| Signed in, but "no access to a workspace yet"               | Registered without an invitation                        | Invite the address into a workspace; it applies at once                                    |
| Links lead to the wrong address                             | `PUBLIC_URL`                                            | Set the public address of the web app and restart the API                                  |

## See also

- [Authentication and permissions](../kb/10-auth-and-permissions.md#local-accounts): how it works inside
- [Configuration](../kb/03-configuration.md#local-accounts-and-outgoing-mail): every variable
- [Single sign-on with Keycloak](keycloak-sso.md), [with Entra ID](entra-sso.md)
