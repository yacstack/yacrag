import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Plus, Send, Trash2 } from 'lucide-react';
import { AccountChoice, InviteOutcome, InviteStatus, useAccountChoice } from '@/components/admin/invites';
import { AppSelect } from '@/components/app-select';
import { ConfirmDialog, Empty, ErrorBox, Loading, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { qk, useMe } from '@/lib/queries';
import type { GrantableTenantRole, Invite, InviteResult } from '@/lib/types';
import { TablePager, usePagination } from '@/components/table-pager';

const GRANTABLE: GrantableTenantRole[] = ['workspace_creator', 'tenant_admin'];

const M = defineMessages({
  de: {
    roles: {
      superadmin: 'Super-Admin',
      tenant_admin: 'Mandanten-Admin',
      workspace_creator: 'Darf Workspaces anlegen',
    } as Record<string, string>,
    onlySuperadmins: 'Nur Super-Admins vergeben Instanz-Rollen.',
    grants: 'Rollen per E-Mail',
    email: 'E-Mail',
    role: 'Rolle',
    status: 'Status',
    source: 'Herkunft',
    date: 'Datum',
    sourceInvite: (by: string) => `vergeben von ${by}`,
    sourceConfig: 'aus SUPERADMIN_EMAILS',
    configHint: 'Festgelegt in der Server-Konfiguration; hier nicht änderbar.',
    noGrants: 'Noch keine Rollen per E-Mail vergeben.',
    revoke: 'Entziehen',
    resend: 'Einladung senden',
    revokeTitle: 'Rolle entziehen',
    revokeText: (role: string, email: string) =>
      `${email} verliert die Rolle „${role}“. Rollen aus Gruppen-Zuordnungen bleiben bestehen.`,
    revoked: 'Rolle entzogen',
    grantTitle: 'Rolle vergeben',
    emailPlaceholder: 'name@example.org',
    grant: 'Vergeben',
    hint: 'Die Rolle gilt, sobald sich die Person mit dieser E-Mail-Adresse anmeldet. Rollen aus Gruppen-Zuordnungen (Tab „Gruppen“) stehen nicht in dieser Liste. Super-Admins legt die Server-Konfiguration fest (SUPERADMIN_EMAILS).',
  },
  en: {
    roles: {
      superadmin: 'Super admin',
      tenant_admin: 'Tenant admin',
      workspace_creator: 'Workspace creator',
    },
    onlySuperadmins: 'Only super admins grant instance roles.',
    grants: 'Roles by e-mail',
    email: 'E-mail',
    role: 'Role',
    status: 'Status',
    source: 'Source',
    date: 'Date',
    sourceInvite: (by: string) => `granted by ${by}`,
    sourceConfig: 'from SUPERADMIN_EMAILS',
    configHint: 'Set in the server configuration; cannot be changed here.',
    noGrants: 'No roles granted by e-mail yet.',
    revoke: 'Revoke',
    resend: 'Send invitation',
    revokeTitle: 'Revoke role',
    revokeText: (role: string, email: string) =>
      `${email} loses the role “${role}”. Roles from group mappings stay in place.`,
    revoked: 'Role revoked',
    grantTitle: 'Grant role',
    emailPlaceholder: 'name@example.org',
    grant: 'Grant',
    hint: 'The role applies as soon as the person signs in with this e-mail. Roles from group mappings (tab “Groups”) are not listed here. Super admins are set in the server configuration (SUPERADMIN_EMAILS).',
  },
});

/** Instance roles granted by e-mail (superadmins only). */
export function RolesPanel() {
  const t = useT(M);
  const me = useMe();
  const access = accessOf(me);
  const qc = useQueryClient();
  const toast = useToast();
  const grants = useQuery({
    queryKey: ['admin-roles'],
    queryFn: () => api<Invite[]>('/api/admin/roles'),
    enabled: access.superadmin,
  });
  const [del, setDel] = useState<Invite | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [sent, setSent] = useState<InviteResult | null>(null);
  const send = async (g: Invite) => {
    setSending(g.id);
    setSent(null);
    try {
      setSent(await api<InviteResult>(`/api/admin/roles/${g.id}/resend`, { method: 'POST' }));
    } catch (e) {
      toast.error(e, t.resend);
    } finally {
      setSending(null);
    }
  };
  const { pageItems, pager } = usePagination(grants.data);
  const roleName = (r: string | null) => (r ? (t.roles[r] ?? r) : '–');
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['admin-roles'] });
    await qc.invalidateQueries({ queryKey: qk.me });
  };

  if (!access.superadmin) return <div className="notice err">{t.onlySuperadmins}</div>;

  return (
    <>
      <div className="grid2">
        <div className="card">
          <h5>{t.grants}</h5>
          {grants.isPending ? <Loading /> : null}
          {grants.error ? <ErrorBox error={grants.error} /> : null}
          {grants.data && !grants.data.length ? <Empty>{t.noGrants}</Empty> : null}
          {grants.data?.length ? (
            <table className="t">
              <thead>
                <tr>
                  <th>{t.email}</th>
                  <th>{t.role}</th>
                  <th>{t.status}</th>
                  <th>{t.source}</th>
                  <th>{t.date}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pageItems.map((g) => (
                  <tr key={g.id}>
                    <td>{g.email}</td>
                    <td>{roleName(g.tenantRole)}</td>
                    <td>
                      <InviteStatus invite={g} />
                    </td>
                    <td className="small">
                      {g.source === 'config' ? (
                        <span className="chip" title={t.configHint}>
                          {t.sourceConfig}
                        </span>
                      ) : (
                        t.sourceInvite(g.invitedBy)
                      )}
                    </td>
                    <td className="small muted">{g.source === 'config' ? '–' : fmtDate(g.createdAt)}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {!g.userName ? (
                        <button
                          type="button"
                          className="ib"
                          title={t.resend}
                          aria-label={t.resend}
                          disabled={sending === g.id}
                          onClick={() => void send(g)}
                        >
                          {sending === g.id ? <span className="spinner" /> : <Send className="i" />}
                        </button>
                      ) : null}
                      {g.source === 'invite' ? (
                        <button type="button" className="ib" title={t.revoke} onClick={() => setDel(g)}>
                          <Trash2 className="i" />
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <TablePager {...pager} />
          {sent ? <InviteOutcome result={sent} /> : null}
        </div>
        <GrantForm onSaved={refresh} />
      </div>
      {del ? (
        <ConfirmDialog
          title={t.revokeTitle}
          text={t.revokeText(roleName(del.tenantRole), del.email)}
          confirmLabel={t.revoke}
          onClose={() => setDel(null)}
          onConfirm={async () => {
            await api(`/api/admin/roles/${del.id}`, { method: 'DELETE' });
            toast.ok(t.revoked, del.email);
            await refresh();
          }}
        />
      ) : null}
    </>
  );
}

function GrantForm({ onSaved }: { onSaved: () => Promise<void> }) {
  const t = useT(M);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<GrantableTenantRole>('workspace_creator');
  const choice = useAccountChoice();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<InviteResult | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await api<InviteResult>('/api/admin/roles', {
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
      <h5>{t.grantTitle}</h5>
      <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
        <div className="field" style={{ flex: 1, marginBottom: 0 }}>
          <label htmlFor="rg-email">{t.email}</label>
          <input
            id="rg-email"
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
          <label htmlFor="rg-role">{t.role}</label>
          <AppSelect
            id="rg-role"
            className="select"
            value={role}
            onChange={(v) => setRole(v as GrantableTenantRole)}
            options={GRANTABLE.map((r) => ({ value: r, label: t.roles[r] }))}
          />
        </div>
        <AccountChoice id="rg-account" choice={choice} />
        <button type="submit" className="btn pri" disabled={busy || !email.trim()}>
          {busy ? <span className="spinner" /> : <Plus className="i" />}
          {t.grant}
        </button>
      </div>
      {result ? <InviteOutcome result={result} /> : null}
      {error ? <ErrorBox error={error} /> : null}
      <div className="small muted" style={{ marginTop: 8 }}>
        {t.hint}
      </div>
    </form>
  );
}
