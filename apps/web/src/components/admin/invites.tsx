import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Send, Trash2 } from 'lucide-react';
import type { WorkspaceRole } from '@yacrag/shared';
import { AppSelect } from '@/components/app-select';
import { ConfirmDialog, CopyButton, Empty, ErrorBox, Loading, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { authConfigQuery } from '@/lib/queries';
import type { AccountKind, AdminWorkspace, Invite, InviteResult } from '@/lib/types';
import { TablePager, usePagination } from '@/components/table-pager';

const M = defineMessages({
  de: {
    existing: 'Konto vorhanden – die Person kann sich direkt anmelden.',
    createdMail: 'Konto angelegt. Einladungs-E-Mail verschickt.',
    createdNoMail: (message: string | null) =>
      `Konto angelegt, aber die Einladungs-E-Mail wurde nicht verschickt${message ? ` (${message})` : ''}. Die Person setzt ihr Passwort über „Passwort vergessen“.`,
    localMail: 'Einladungs-E-Mail verschickt. Der Link darin gilt 7 Tage.',
    localLink: (message: string | null) =>
      `${message ? `Die E-Mail wurde nicht verschickt (${message}).` : 'Es ist kein Mailserver eingerichtet.'} Geben Sie diesen Link selbst weiter, aber nur an die Person mit dieser Adresse. Er gilt 7 Tage und funktioniert einmal:`,
    localNoMail: (message: string | null) =>
      `Die Einladung ist gespeichert, aber die E-Mail wurde nicht verschickt${message ? ` (${message})` : ': es ist kein Mailserver eingerichtet'}. Ein Super-Admin kann die Einladung erneut senden und bekommt dabei den Link.`,
    copyLink: 'Link kopieren',
    accountKind: 'Konto',
    local: 'E-Mail und Passwort',
    localShort: 'Lokales Konto',
    unmanaged:
      'Die Plattform legt keine Konten an. Der Zugang gilt, sobald sich die Person mit dieser E-Mail-Adresse anmeldet.',
    failed: (message: string | null) =>
      `Konto konnte nicht angelegt werden${message ? ` (${message})` : ''}. Die Einladung ist gespeichert.`,
    signedInAs: (name: string) => `angemeldet als ${name}`,
    pending: 'ausstehend',
    title: 'Einladungen',
    workspace: 'Workspace',
    email: 'E-Mail',
    role: 'Rolle',
    status: 'Status',
    invitedBy: 'Eingeladen von',
    date: 'Datum',
    member: 'Mitglied',
    admin: 'Admin',
    noInvites: 'Noch keine Einladungen.',
    revoke: 'Zurückziehen',
    resend: 'Einladung erneut senden',
    resendDone: 'Einladung erneut gesendet',
    alreadySetUp: 'Konto ist schon eingerichtet – die Person kann sich anmelden (sonst „Passwort vergessen“).',
    revokeTitle: 'Einladung zurückziehen',
    revokeText: (email: string) =>
      `Die Einladung für ${email} wird zurückgezogen. Zugang über Gruppen-Zuordnungen bleibt bestehen.`,
    revoked: 'Einladung zurückgezogen',
    inviteTo: (name: string) => `Person in „${name}“ einladen`,
    emailPlaceholder: 'name@example.org',
    invite: 'Einladen',
    groupHint:
      'Personen bekommen Zugang auch über Gruppen-Zuordnungen. Eine zurückgezogene Einladung entfernt keinen Zugang, der über eine Gruppe besteht.',
  },
  en: {
    existing: 'Account exists – the person can sign in now.',
    createdMail: 'Account created. Invitation e-mail sent.',
    createdNoMail: (message: string | null) =>
      `Account created, but the invitation e-mail was not sent${message ? ` (${message})` : ''}. The person sets a password via “Forgot password”.`,
    localMail: 'Invitation e-mail sent. The link in it is valid for 7 days.',
    localLink: (message: string | null) =>
      `${message ? `The e-mail was not sent (${message}).` : 'No mail server is set up.'} Pass this link on yourself, but only to the person with this address. It is valid for 7 days and works once:`,
    localNoMail: (message: string | null) =>
      `The invitation is stored, but the e-mail was not sent${message ? ` (${message})` : ': no mail server is set up'}. A super admin can send the invitation again and gets the link.`,
    copyLink: 'Copy link',
    accountKind: 'Account',
    local: 'E-mail and password',
    localShort: 'Local account',
    unmanaged: 'The platform does not create accounts. Access applies as soon as the person signs in with this e-mail.',
    failed: (message: string | null) =>
      `The account could not be created${message ? ` (${message})` : ''}. The invitation is stored.`,
    signedInAs: (name: string) => `signed in as ${name}`,
    pending: 'pending',
    title: 'Invitations',
    workspace: 'Workspace',
    email: 'E-mail',
    role: 'Role',
    status: 'Status',
    invitedBy: 'Invited by',
    date: 'Date',
    member: 'Member',
    admin: 'Admin',
    noInvites: 'No invitations yet.',
    revoke: 'Revoke',
    resend: 'Send invitation again',
    resendDone: 'Invitation sent again',
    alreadySetUp: 'The account is already set up – the person can sign in (or use “Forgot password”).',
    revokeTitle: 'Revoke invitation',
    revokeText: (email: string) =>
      `The invitation for ${email} is revoked. Access through group mappings stays in place.`,
    revoked: 'Invitation revoked',
    inviteTo: (name: string) => `Invite a person to “${name}”`,
    emailPlaceholder: 'name@example.org',
    invite: 'Invite',
    groupHint:
      'People also get access through group mappings. Revoking an invitation does not remove access that comes from a group.',
  },
});

/** What happened to the account behind an invited e-mail, as a short notice. */
export function InviteOutcome({ result }: { result: InviteResult }) {
  const t = useT(M);
  const local = result.invite.account === 'local';
  const [kind, text] =
    result.account === 'existing'
      ? ['ok', t.existing]
      : local && result.account === 'created'
        ? result.mailSent
          ? ['ok', t.localMail]
          : ['warn', result.link ? t.localLink(result.message) : t.localNoMail(result.message)]
        : result.account === 'created'
          ? result.mailSent
            ? ['ok', t.createdMail]
            : ['warn', t.createdNoMail(result.message)]
          : result.account === 'unmanaged'
            ? ['info', t.unmanaged]
            : ['err', t.failed(result.message)];
  return (
    <div className={`notice ${kind} small`}>
      <b>{result.invite.email}</b>: {text}
      {result.link ? <SecretLink link={result.link} /> : null}
    </div>
  );
}

/** A link that lets its owner in, shown once to a super admin. */
export function SecretLink({ link }: { link: string }) {
  const t = useT(M);
  return (
    <div className="mcp-value">
      <code className="mono">{link}</code>
      <CopyButton text={link} iconOnly label={t.copyLink} />
    </div>
  );
}

/**
 * Which kind of account an invitation creates. Only a question on instances with both; `kind` is undefined
 * elsewhere, and the API decides.
 */
export function useAccountChoice() {
  const cfg = useQuery(authConfigQuery);
  const [chosen, setChosen] = useState<AccountKind>('idp');
  const both = Boolean(cfg.data?.oidc && cfg.data.accounts);
  return { both, kind: both ? chosen : undefined, setKind: setChosen, provider: cfg.data?.oidc?.provider ?? null };
}

export function AccountChoice({ id, choice }: { id: string; choice: ReturnType<typeof useAccountChoice> }) {
  const t = useT(M);
  if (!choice.both) return null;
  return (
    <div className="field" style={{ marginBottom: 0 }}>
      <label htmlFor={id}>{t.accountKind}</label>
      <AppSelect
        id={id}
        className="select"
        value={choice.kind ?? 'idp'}
        onChange={(v) => choice.setKind(v as AccountKind)}
        options={[
          { value: 'idp', label: choice.provider === 'entra' ? 'Entra ID' : 'Keycloak' },
          { value: 'local', label: t.local },
        ]}
      />
    </div>
  );
}

/** Whether someone has signed in with the invited e-mail yet. */
export function InviteStatus({ invite }: { invite: Invite }) {
  const t = useT(M);
  return invite.userName ? (
    <span className="st ok">{t.signedInAs(invite.userName)}</span>
  ) : (
    <span className="st warn">{t.pending}</span>
  );
}

/** Invitations by e-mail into the workspaces the signed-in person administers. */
export function WorkspaceInvites({ workspaces }: { workspaces: AdminWorkspace[] }) {
  const t = useT(M);
  const qc = useQueryClient();
  const toast = useToast();
  const [chosen, setChosen] = useState<string | null>(null);
  const ws = workspaces.find((w) => w.id === chosen) ?? workspaces[0];
  const invites = useQuery({
    queryKey: ['admin-invites', ws?.id],
    queryFn: () => api<Invite[]>(`/api/admin/workspaces/${ws?.id}/invites`),
    enabled: Boolean(ws),
  });
  const choice = useAccountChoice();
  const [del, setDel] = useState<Invite | null>(null);
  const [resending, setResending] = useState<string | null>(null);
  const [resent, setResent] = useState<InviteResult | null>(null);
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['admin-invites', ws?.id] });
    await qc.invalidateQueries({ queryKey: ['admin-workspaces'] });
  };
  const { pageItems, pager } = usePagination(invites.data, ws?.id ?? null);
  if (!ws) return null;

  const resend = async (i: Invite) => {
    setResending(i.id);
    setResent(null);
    try {
      const res = await api<InviteResult>(`/api/admin/workspaces/${ws.id}/invites/${i.id}/resend`, { method: 'POST' });
      if (res.mailSent) toast.ok(t.resendDone, i.email);
      setResent(res);
    } catch (e) {
      toast.error(e, t.resend);
    } finally {
      setResending(null);
    }
  };

  return (
    <div className="grid2" style={{ marginTop: 12 }}>
      <div className="card">
        <div className="row" style={{ marginBottom: 8 }}>
          <h5 style={{ margin: 0 }}>{t.title}</h5>
          <span style={{ flex: 1 }} />
          {workspaces.length > 1 ? (
            <AppSelect
              className="select"
              aria-label={t.workspace}
              value={ws.id}
              onChange={(v) => setChosen(v)}
              options={workspaces.map((w) => ({ value: w.id, label: w.name }))}
            />
          ) : (
            <span className="small muted">{ws.name}</span>
          )}
        </div>
        {invites.isPending ? <Loading /> : null}
        {invites.error ? <ErrorBox error={invites.error} /> : null}
        {invites.data && !invites.data.length ? <Empty>{t.noInvites}</Empty> : null}
        {invites.data?.length ? (
          <table className="t">
            <thead>
              <tr>
                <th>{t.email}</th>
                <th>{t.role}</th>
                <th>{t.status}</th>
                <th>{t.invitedBy}</th>
                <th>{t.date}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pageItems.map((i) => (
                <tr key={i.id}>
                  <td>
                    {i.email}
                    {choice.both && i.account === 'local' ? <div className="small muted">{t.localShort}</div> : null}
                  </td>
                  <td>{i.role === 'admin' ? t.admin : t.member}</td>
                  <td>
                    <InviteStatus invite={i} />
                  </td>
                  <td className="small">{i.invitedBy}</td>
                  <td className="small muted">{fmtDate(i.createdAt)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {!i.userName ? (
                      <button
                        type="button"
                        className="ib"
                        title={t.resend}
                        aria-label={t.resend}
                        disabled={resending === i.id}
                        onClick={() => void resend(i)}
                      >
                        {resending === i.id ? <span className="spinner" /> : <Send className="i" />}
                      </button>
                    ) : null}
                    <button type="button" className="ib" title={t.revoke} onClick={() => setDel(i)}>
                      <Trash2 className="i" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <TablePager {...pager} />
        {resent && !resent.mailSent ? (
          resent.account === 'existing' ? (
            <div className="notice info small" style={{ marginTop: 8 }}>
              <b>{resent.invite.email}</b>: {t.alreadySetUp}
            </div>
          ) : (
            <InviteOutcome result={resent} />
          )
        ) : null}
      </div>
      <InviteForm key={ws.id} workspace={ws} onSaved={refresh} />
      {del ? (
        <ConfirmDialog
          title={t.revokeTitle}
          text={t.revokeText(del.email)}
          confirmLabel={t.revoke}
          onClose={() => setDel(null)}
          onConfirm={async () => {
            await api(`/api/admin/workspaces/${ws.id}/invites/${del.id}`, { method: 'DELETE' });
            toast.ok(t.revoked, del.email);
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function InviteForm({ workspace, onSaved }: { workspace: AdminWorkspace; onSaved: () => Promise<void> }) {
  const t = useT(M);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<WorkspaceRole>('member');
  const choice = useAccountChoice();
  const oidc = Boolean(choice.provider);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<InviteResult | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await api<InviteResult>(`/api/admin/workspaces/${workspace.id}/invites`, {
        method: 'POST',
        body: { email: email.trim(), role, account: choice.kind },
      });
      setResult(res);
      setEmail('');
      await onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card" onSubmit={submit}>
      <h5>{t.inviteTo(workspace.name)}</h5>
      <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
        <div className="field" style={{ flex: 1, marginBottom: 0 }}>
          <label htmlFor="inv-email">{t.email}</label>
          <input
            id="inv-email"
            type="email"
            className="input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t.emailPlaceholder}
            maxLength={320}
            required
          />
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="inv-role">{t.role}</label>
          <AppSelect
            id="inv-role"
            className="select"
            value={role}
            onChange={(v) => setRole(v as WorkspaceRole)}
            options={[
              { value: 'member', label: t.member },
              { value: 'admin', label: t.admin },
            ]}
          />
        </div>
        <AccountChoice id="inv-account" choice={choice} />
        <button type="submit" className="btn pri" disabled={busy || !email.trim()}>
          {busy ? <span className="spinner" /> : <Plus className="i" />}
          {t.invite}
        </button>
      </div>
      {result ? <InviteOutcome result={result} /> : null}
      {error ? <ErrorBox error={error} /> : null}
      {oidc ? (
        <div className="small muted" style={{ marginTop: 8 }}>
          {t.groupHint}
        </div>
      ) : null}
    </form>
  );
}
