import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { KeyRound, Lock, LockOpen, Users } from 'lucide-react';
import { SecretLink } from '@/components/admin/invites';
import { ConfirmDialog, Empty, ErrorBox, Loading, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { useAdminWorkspaces } from '@/lib/admin-connectors';
import { fmtRelative, intlLocale } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { authConfigQuery, useMe } from '@/lib/queries';
import { useWorkspace } from '@/lib/workspace';
import type { AdminUser, ResetLinkResult, WorkspaceMember } from '@/lib/types';
import { TablePager, usePagination } from '@/components/table-pager';

interface PersonRow {
  id: string;
  name: string;
  email: string | null;
  method: string | null;
  disabled: boolean;
  lastLoginAt: string | null;
  memberships: { workspace: string; role: 'member' | 'admin' }[];
}

const M = defineMessages({
  de: {
    syncStarted: 'Gruppen-Abgleich gestartet',
    syncStartedHint: 'Die Liste zeigt das Ergebnis nach dem Abgleich.',
    syncFailed: 'Abgleich fehlgeschlagen',
    groupSync: 'Gruppen-Sync',
    groupSyncHint:
      'Abgleich mit dem Identitätsanbieter alle 15 Minuten · Entzug wirkt nach höchstens 15 Minuten, offene MCP-Tasks werden abgebrochen',
    syncNow: 'Jetzt abgleichen',
    searchPlaceholder: 'Person, E-Mail oder Workspace suchen …',
    readOnly:
      'Zugang vergeben Sie über Gruppen im Identitätsanbieter (Tab „Gruppen“) oder über Einladungen (Tab „Einladungen“).',
    readOnlyLocal: 'Zugang vergeben Sie über Einladungen (Tab „Einladungen“).',
    ownWorkspaces: ' Sie sehen die Mitglieder der Workspaces, die Sie verwalten.',
    shownWorkspace: (name: string) =>
      ` Gezeigt: Workspace ${name}; Personen ohne Workspace erscheinen bei „Workspace: alle“.`,
    empty: 'Keine Personen gefunden.',
    person: 'Person',
    workspaces: 'Workspaces',
    roles: 'Rollen',
    lastLogin: 'Letzte Anmeldung',
    status: 'Status',
    workspaceAdmin: (list: string) => `Workspace-Admin (${list})`,
    member: 'Mitglied',
    disabled: 'gesperrt',
    noWorkspace: 'ohne Workspace',
    active: 'aktiv',
    localAccount: 'Lokales Konto',
    lock: 'Sperren',
    unlock: 'Entsperren',
    lockTitle: 'Konto sperren',
    lockText: (name: string) =>
      `${name} wird sofort abgemeldet und kann sich nicht mehr anmelden. Persönliche MCP-Schlüssel funktionieren nicht mehr, laufende Aufgaben werden abgebrochen. Chats und Dokumente bleiben erhalten.`,
    locked: 'Konto gesperrt',
    unlocked: 'Konto entsperrt',
    reset: 'Neues Passwort',
    resetTitle: 'Neues Passwort anfordern',
    resetText: (name: string) =>
      `${name} bekommt einen Link, um ein neues Passwort festzulegen. Bis dahin gilt das alte.`,
    resetSend: 'Link erzeugen',
    resetSent: 'E-Mail mit dem Link verschickt',
    resetLink: (name: string, message: string | null) =>
      `${message ? `Die E-Mail wurde nicht verschickt (${message}).` : 'Es ist kein Mailserver eingerichtet.'} Geben Sie diesen Link selbst weiter, aber nur an ${name}. Er gilt eine Stunde und funktioniert einmal:`,
  },
  en: {
    syncStarted: 'Group sync started',
    syncStartedHint: 'The list shows the result once the sync is done.',
    syncFailed: 'Sync failed',
    groupSync: 'Group sync',
    groupSyncHint:
      'Syncs with the identity provider every 15 minutes · removals take effect within 15 minutes, open MCP tasks are cancelled',
    syncNow: 'Sync now',
    searchPlaceholder: 'Search person, email or workspace …',
    readOnly:
      'You grant access through groups in the identity provider (tab “Groups”) or through invitations (tab “Invitations”).',
    readOnlyLocal: 'You grant access through invitations (tab “Invitations”).',
    ownWorkspaces: ' You see the members of the workspaces you manage.',
    shownWorkspace: (name: string) =>
      ` Shown: workspace ${name}; people without a workspace appear under “Workspace: all”.`,
    empty: 'No people found.',
    person: 'Person',
    workspaces: 'Workspaces',
    roles: 'Roles',
    lastLogin: 'Last sign-in',
    status: 'Status',
    workspaceAdmin: (list: string) => `Workspace admin (${list})`,
    member: 'Member',
    disabled: 'blocked',
    noWorkspace: 'no workspace',
    active: 'active',
    localAccount: 'Local account',
    lock: 'Lock',
    unlock: 'Unlock',
    lockTitle: 'Lock account',
    lockText: (name: string) =>
      `${name} is signed out at once and cannot sign in any more. Personal MCP keys stop working and running tasks are cancelled. Chats and documents are kept.`,
    locked: 'Account locked',
    unlocked: 'Account unlocked',
    reset: 'New password',
    resetTitle: 'Request a new password',
    resetText: (name: string) => `${name} gets a link to set a new password. Until then the old one stays valid.`,
    resetSend: 'Create link',
    resetSent: 'E-mail with the link sent',
    resetLink: (name: string, message: string | null) =>
      `${message ? `The e-mail was not sent (${message}).` : 'No mail server is set up.'} Pass this link on yourself, but only to ${name}. It is valid for one hour and works once:`,
  },
});

/** S15: who is in which workspace with which role, as the last group sync left it (FR-ADM-04). */
export function MembersPanel() {
  const t = useT(M);
  const me = useMe();
  const access = accessOf(me);
  const toast = useToast();
  const [q, setQ] = useState('');
  const [syncing, setSyncing] = useState(false);
  const qc = useQueryClient();
  const cfg = useQuery(authConfigQuery);
  const oidc = Boolean(cfg.data?.oidc);
  const [locking, setLocking] = useState<PersonRow | null>(null);
  const [resetting, setResetting] = useState<PersonRow | null>(null);
  const [resetLink, setResetLink] = useState<{ name: string; message: string | null; link: string } | null>(null);
  const setLocked = async (r: PersonRow, locked: boolean) => {
    await api(`/api/admin/users/${encodeURIComponent(r.id)}/${locked ? 'lock' : 'unlock'}`, { method: 'POST' });
    toast.ok(locked ? t.locked : t.unlocked, r.name);
    await qc.invalidateQueries({ queryKey: ['admin-users'] });
  };
  const requestReset = async (r: PersonRow) => {
    setResetLink(null);
    const res = await api<ResetLinkResult>(`/api/admin/users/${encodeURIComponent(r.id)}/password-reset`, {
      method: 'POST',
    });
    if (res.link) setResetLink({ name: r.name, message: res.message, link: res.link });
    else toast.ok(t.resetSent, r.email ?? r.name);
  };
  const workspaces = useAdminWorkspaces();
  const users = useQuery({
    queryKey: ['admin-users'],
    queryFn: () => api<AdminUser[]>('/api/admin/users'),
    enabled: access.tenantAdmin,
  });
  // With a workspace chosen at the top, only its members show.
  const { workspaceId } = useWorkspace();
  const visible = (workspaces.data ?? []).filter(
    (w) => access.isWorkspaceAdmin(w.id) && (!workspaceId || w.id === workspaceId),
  );
  const members = useQueries({
    queries: visible.map((w) => ({
      queryKey: ['admin-members', w.id],
      queryFn: () => api<WorkspaceMember[]>(`/api/admin/workspaces/${w.id}/members`),
    })),
  });
  const membersError = members.find((m) => m.error)?.error;
  const loading = workspaces.isPending || members.some((m) => m.isPending) || (access.tenantAdmin && users.isPending);

  const rows = useMemo(() => {
    const byId = new Map<string, PersonRow>();
    for (const u of users.data ?? []) {
      byId.set(u.id, {
        id: u.id,
        name: u.name,
        email: u.email,
        method: u.method,
        disabled: u.disabled,
        lastLoginAt: u.lastLoginAt,
        memberships: [],
      });
    }
    const wsName = new Map(visible.map((w) => [w.id, w.name]));
    for (const m of members.flatMap((x) => x.data ?? [])) {
      const row = byId.get(m.userId) ?? {
        id: m.userId,
        name: m.userName,
        email: null,
        method: null,
        disabled: false,
        lastLoginAt: null,
        memberships: [],
      };
      row.memberships.push({ workspace: wsName.get(m.workspaceId) ?? m.workspaceId, role: m.role });
      byId.set(m.userId, row);
    }
    const needle = q.trim().toLowerCase();
    return [...byId.values()]
      .filter((r) => !workspaceId || r.memberships.length)
      .filter(
        (r) =>
          !needle ||
          r.name.toLowerCase().includes(needle) ||
          (r.email ?? '').toLowerCase().includes(needle) ||
          r.memberships.some((m) => m.workspace.toLowerCase().includes(needle)),
      )
      .sort((a, b) => a.name.localeCompare(b.name, intlLocale()));
  }, [users.data, members, visible, q, workspaceId]);
  const { pageItems, pager } = usePagination(rows, `${q}|${workspaceId ?? ''}`);

  const syncNow = async () => {
    setSyncing(true);
    try {
      await api('/api/admin/group-sync', { method: 'POST' });
      toast.ok(t.syncStarted, t.syncStartedHint);
    } catch (e) {
      toast.error(e, t.syncFailed);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <>
      {oidc ? (
        <div className="card" style={{ marginBottom: 12 }}>
          <div className="row">
            <b>{t.groupSync}</b>
            <span className="small muted">{t.groupSyncHint}</span>
            <span style={{ flex: 1 }} />
            {access.tenantAdmin ? (
              <button type="button" className="btn" disabled={syncing} onClick={syncNow}>
                {syncing ? <span className="spinner" /> : <Users className="i" />}
                {t.syncNow}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="row" style={{ marginBottom: 8 }}>
        <input
          className="input wide"
          placeholder={t.searchPlaceholder}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="small muted" style={{ marginBottom: 8 }}>
        {oidc ? t.readOnly : t.readOnlyLocal}
        {!access.tenantAdmin ? t.ownWorkspaces : ''}
        {workspaceId ? t.shownWorkspace(visible[0]?.name ?? '') : ''}
      </div>
      {loading ? <Loading /> : null}
      {users.error ? <ErrorBox error={users.error} /> : null}
      {membersError ? <ErrorBox error={membersError} /> : null}
      {!loading && !rows.length ? <Empty>{t.empty}</Empty> : null}
      {rows.length ? (
        <table className="t">
          <thead>
            <tr>
              <th>{t.person}</th>
              <th>{t.workspaces}</th>
              <th>{t.roles}</th>
              {access.tenantAdmin ? <th>{t.lastLogin}</th> : null}
              <th>{t.status}</th>
              {access.tenantAdmin ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {pageItems.map((r) => {
              const admins = r.memberships.filter((m) => m.role === 'admin');
              return (
                <tr key={r.id}>
                  <td>
                    {r.name}
                    {r.email ? <div className="small muted">{r.email}</div> : null}
                    {oidc && r.method === 'password' ? <div className="small muted">{t.localAccount}</div> : null}
                  </td>
                  <td>{r.memberships.length ? r.memberships.map((m) => m.workspace).join(', ') : '–'}</td>
                  <td className="small">
                    {admins.length
                      ? t.workspaceAdmin(admins.map((m) => m.workspace).join(', '))
                      : r.memberships.length
                        ? t.member
                        : '–'}
                  </td>
                  {access.tenantAdmin ? <td className="small">{fmtRelative(r.lastLoginAt)}</td> : null}
                  <td>
                    {r.disabled ? (
                      <span className="st err">{t.disabled}</span>
                    ) : !r.memberships.length ? (
                      <span className="st warn">{t.noWorkspace}</span>
                    ) : (
                      <span className="st ok">{t.active}</span>
                    )}
                  </td>
                  {access.tenantAdmin ? (
                    <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                      {access.superadmin && r.method === 'password' && !r.disabled ? (
                        <button
                          type="button"
                          className="ib"
                          title={t.reset}
                          aria-label={`${t.reset}: ${r.name}`}
                          onClick={() => setResetting(r)}
                        >
                          <KeyRound className="i" />
                        </button>
                      ) : null}
                      {r.id !== me.id ? (
                        <button
                          type="button"
                          className="ib"
                          title={r.disabled ? t.unlock : t.lock}
                          aria-label={`${r.disabled ? t.unlock : t.lock}: ${r.name}`}
                          onClick={() => {
                            if (r.disabled) setLocked(r, false).catch((e: unknown) => toast.error(e, t.unlock));
                            else setLocking(r);
                          }}
                        >
                          {r.disabled ? <LockOpen className="i" /> : <Lock className="i" />}
                        </button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      <TablePager {...pager} />
      {resetLink ? (
        <div className="notice warn small" style={{ marginTop: 8 }}>
          {t.resetLink(resetLink.name, resetLink.message)}
          <SecretLink link={resetLink.link} />
        </div>
      ) : null}
      {locking ? (
        <ConfirmDialog
          title={t.lockTitle}
          text={t.lockText(locking.name)}
          confirmLabel={t.lock}
          onClose={() => setLocking(null)}
          onConfirm={() => setLocked(locking, true)}
        />
      ) : null}
      {resetting ? (
        <ConfirmDialog
          title={t.resetTitle}
          text={t.resetText(resetting.name)}
          confirmLabel={t.resetSend}
          danger={false}
          onClose={() => setResetting(null)}
          onConfirm={() => requestReset(resetting)}
        />
      ) : null}
    </>
  );
}
