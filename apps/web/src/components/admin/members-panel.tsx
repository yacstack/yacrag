import { useQueries, useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Users } from 'lucide-react';
import { Empty, ErrorBox, Loading, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { useAdminWorkspaces } from '@/lib/admin-connectors';
import { fmtRelative, intlLocale } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe } from '@/lib/queries';
import { useWorkspace } from '@/lib/workspace';
import type { AdminUser, WorkspaceMember } from '@/lib/types';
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
      'Nur Anzeige: Änderungen erfolgen über Gruppen im Identitätsanbieter (Tab „Gruppen“) oder über Einladungen (Tab „Einladungen“).',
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
      'View only: changes are made through groups in the identity provider (tab “Groups”) or through invitations (tab “Invitations”).',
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
      <div className="row" style={{ marginBottom: 8 }}>
        <input
          className="input wide"
          placeholder={t.searchPlaceholder}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="small muted" style={{ marginBottom: 8 }}>
        {t.readOnly}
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
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      <TablePager {...pager} />
    </>
  );
}
