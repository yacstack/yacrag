import { createFileRoute } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Square } from 'lucide-react';
import { useState } from 'react';
import { ChangePassword } from '@/components/change-password';
import { McpGuide } from '@/components/mcp-guide';
import { PersonalKeys } from '@/components/personal-keys';
import { BackButton, CopyButton, Empty, ErrorBox, Loading, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe } from '@/lib/queries';
import type { TaskRow } from '@/lib/types';
import { usePageNames, usePageTitle } from '@/lib/page-title';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/profile')({
  component: ProfilePage,
});

const M = defineMessages({
  de: {
    tenantRoles: {
      superadmin: 'Super-Admin',
      tenant_admin: 'Mandanten-Admin',
      workspace_creator: 'Darf Workspaces anlegen',
    } as Record<string, string>,
    myWorkspaces: 'Meine Workspaces und Rollen',
    workspace: 'Workspace',
    role: 'Rolle',
    workspaceAdmin: 'Workspace-Admin',
    member: 'Mitglied',
    noWorkspace: 'Keinem Workspace zugeordnet.',
    instanceRoles: 'Instanz-Rollen: ',
    rolesOidc:
      'Rollen kommen aus den Gruppen Ihres Identitätsanbieters (regelmäßig abgeglichen) und aus Einladungen per E-Mail.',
    rolesInvited: 'Rollen kommen aus Einladungen an Ihre E-Mail-Adresse.',
    rolesLocal: 'Lokaler Notfall-Zugang mit vollen Rechten in allen Workspaces.',
    name: 'Name',
    email: 'E-Mail',
    id: 'ID',
    connectAi: 'KI verbinden (MCP)',
    serverUrl: 'Server-URL',
    noMcpUrl: 'Die MCP-Adresse ist für diese Instanz nicht hinterlegt (MCP_PUBLIC_URL).',
    myKeys: 'Meine MCP-Schlüssel',
    keysHint:
      'Ein Schlüssel verbindet einen KI-Client mit Ihrem Zugang: Er sieht genau das, was Sie sehen, auch wenn sich Ihre Rechte ändern. Pro Client einen eigenen Schlüssel anlegen.',
    guides: 'Anleitungen',
    keysOnlyUsers: 'MCP-Schlüssel gibt es nur für Personen mit eigenem Konto, nicht für den Notfall-Zugang.',
    connectedClients: 'Verbundene Clients',
    connectedClientsHint:
      'Die Liste verbundener Clients ist noch nicht verfügbar. Zugriffe von KI-Clients stehen im Audit-Log.',
    myTasks: 'Meine Aufgaben (MCP-Tasks und Hintergrundjobs)',
    noTasks: 'Keine laufenden oder letzten Aufgaben.',
    task: 'Aufgabe',
    started: 'Gestartet',
    status: 'Status',
    cancel: 'Abbrechen',
    cancelRequested: 'Abbruch angefordert',
    personalGrants: 'Persönliche Freigaben',
    grantsHint: (admin: boolean) =>
      `Delegierte Anmeldungen (z. B. Microsoft 365 für eine OneDrive-Quelle) richtet ein Workspace-Admin an der Quelle ein${admin ? ' (Verwaltung → Quellen)' : ''}. Eine persönliche Übersicht ist noch nicht verfügbar.`,
  },
  en: {
    tenantRoles: {
      superadmin: 'Super admin',
      tenant_admin: 'Tenant admin',
      workspace_creator: 'Workspace creator',
    },
    myWorkspaces: 'My workspaces and roles',
    workspace: 'Workspace',
    role: 'Role',
    workspaceAdmin: 'Workspace admin',
    member: 'Member',
    noWorkspace: 'Not assigned to any workspace.',
    instanceRoles: 'Instance roles: ',
    rolesOidc: 'Roles come from the groups of your identity provider (synced regularly) and from e-mail invitations.',
    rolesInvited: 'Roles come from invitations to your e-mail address.',
    rolesLocal: 'Local emergency access with full rights in all workspaces.',
    name: 'Name',
    email: 'Email',
    id: 'ID',
    connectAi: 'Connect AI (MCP)',
    serverUrl: 'Server URL',
    noMcpUrl: 'The MCP address is not configured for this instance (MCP_PUBLIC_URL).',
    myKeys: 'My MCP keys',
    keysHint:
      'A key connects an AI client to your access: it sees exactly what you see, even when your rights change. Create a separate key for each client.',
    guides: 'Guides',
    keysOnlyUsers: 'MCP keys are only available to people with an account of their own, not for the emergency access.',
    connectedClients: 'Connected clients',
    connectedClientsHint:
      'The list of connected clients is not available yet. Access by AI clients is recorded in the audit log.',
    myTasks: 'My tasks (MCP tasks and background jobs)',
    noTasks: 'No running or recent tasks.',
    task: 'Task',
    started: 'Started',
    status: 'Status',
    cancel: 'Cancel',
    cancelRequested: 'Cancellation requested',
    personalGrants: 'Personal grants',
    grantsHint: (admin: boolean) =>
      `Delegated sign-ins (e.g. Microsoft 365 for a OneDrive source) are set up on the source by a workspace admin${admin ? ' (Administration → Sources)' : ''}. A personal overview is not available yet.`,
  },
});

const TASK_STATUS: Record<TaskRow['status'], string> = {
  working: 'info',
  input_required: 'warn',
  completed: 'ok',
  failed: 'err',
  cancelled: 'err',
};

/** My access and MCP (S09). */
function ProfilePage() {
  const t = useT(M);
  const pageName = usePageNames().profile;
  usePageTitle(pageName);
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const access = accessOf(me);
  const web = useQuery({
    queryKey: ['web-config'],
    queryFn: () => fetch('/web-config.json').then((r) => r.json() as Promise<{ mcpUrl: string | null }>),
    staleTime: Infinity,
  });
  const tasks = useQuery({ queryKey: ['tasks'], queryFn: () => api<TaskRow[]>('/api/tasks'), refetchInterval: 15_000 });
  const { pageItems: taskRows, pager: taskPager } = usePagination(tasks.data);
  // The MCP endpoint is /mcp below MCP_PUBLIC_URL; the clients need the full address.
  const mcpUrl = web.data?.mcpUrl ? `${web.data.mcpUrl.replace(/\/+$/, '')}/mcp` : null;
  // The key just created, shown once; the guide puts it into its snippets until the page is left.
  const [newKey, setNewKey] = useState<string | null>(null);

  return (
    <div className="content">
      <div className="row" style={{ marginBottom: 12 }}>
        <BackButton to="/chat" />
        <h4 className="title">{pageName}</h4>
      </div>
      <div className="grid2">
        <div>
          <div className="card">
            <h5>{t.myWorkspaces}</h5>
            {me.workspaces.length ? (
              <table className="t">
                <thead>
                  <tr>
                    <th>{t.workspace}</th>
                    <th>{t.role}</th>
                  </tr>
                </thead>
                <tbody>
                  {me.workspaces.map((w) => (
                    <tr key={w.id}>
                      <td>{w.name}</td>
                      <td>{w.role === 'admin' ? t.workspaceAdmin : t.member}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="notice warn">{t.noWorkspace}</div>
            )}
            {me.tenantRoles.length ? (
              <div style={{ marginTop: 10 }}>
                <span className="small muted">{t.instanceRoles}</span>
                {me.tenantRoles.map((r) => (
                  <span key={r} className="chip">
                    {t.tenantRoles[r] ?? r}
                  </span>
                ))}
              </div>
            ) : null}
            <div className="small muted" style={{ marginTop: 6 }}>
              {me.method === 'oidc' ? t.rolesOidc : me.kind === 'user' ? t.rolesInvited : t.rolesLocal}
            </div>
            <div className="kv" style={{ marginTop: 10 }}>
              <div>{t.name}</div>
              <div>{me.name}</div>
              <div>{t.email}</div>
              <div>{me.email ?? '–'}</div>
              <div>{t.id}</div>
              <div className="mono small">{me.id}</div>
            </div>
          </div>
          {me.kind === 'user' && me.method === 'password' ? <ChangePassword /> : null}
        </div>
        <div className="card">
          <h5>{t.connectAi}</h5>
          <div className="small muted">{t.serverUrl}</div>
          {web.isPending ? <Loading /> : null}
          {mcpUrl ? (
            <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
              <input className="input mono wide" readOnly value={mcpUrl} onFocus={(e) => e.target.select()} />
              <CopyButton text={mcpUrl} />
            </div>
          ) : web.data ? (
            <div className="notice warn small">{t.noMcpUrl}</div>
          ) : null}
          {mcpUrl && me.kind === 'user' ? (
            <>
              <h5 style={{ marginTop: 14 }}>{t.myKeys}</h5>
              <div className="small muted">{t.keysHint}</div>
              <PersonalKeys onCreated={setNewKey} />
              <h5 style={{ marginTop: 14 }}>{t.guides}</h5>
              <McpGuide endpoint={mcpUrl} apiKey={newKey} />
            </>
          ) : mcpUrl ? (
            <div className="small muted" style={{ marginTop: 10 }}>
              {t.keysOnlyUsers}
            </div>
          ) : null}
          <h5 style={{ marginTop: 14 }}>{t.connectedClients}</h5>
          <div className="small muted">{t.connectedClientsHint}</div>
        </div>
      </div>
      <div className="card" style={{ marginTop: 12 }}>
        <h5>{t.myTasks}</h5>
        {tasks.isPending ? <Loading /> : null}
        {tasks.error ? <ErrorBox error={tasks.error} /> : null}
        {tasks.data && !tasks.data.length ? <Empty>{t.noTasks}</Empty> : null}
        {tasks.data?.length ? (
          <table className="t">
            <thead>
              <tr>
                <th>{t.task}</th>
                <th>{t.started}</th>
                <th>{t.status}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {taskRows.map((task) => (
                <tr key={task.id}>
                  <td>
                    {task.kind}
                    {task.statusMessage ? <div className="small muted">{task.statusMessage}</div> : null}
                    {task.error ? (
                      <div className="small" style={{ color: 'var(--err)' }}>
                        {task.error}
                      </div>
                    ) : null}
                  </td>
                  <td className="small muted">{fmtDateTime(task.createdAt)}</td>
                  <td>
                    <span className={`st ${TASK_STATUS[task.status]}`}>{task.status}</span>
                  </td>
                  <td>
                    {(task.status === 'working' || task.status === 'input_required') && !task.cancelRequested ? (
                      <button
                        type="button"
                        className="btn sm danger"
                        onClick={async () => {
                          try {
                            await api(`/api/tasks/${task.id}/cancel`, { method: 'POST' });
                            await qc.invalidateQueries({ queryKey: ['tasks'] });
                          } catch (e) {
                            toast.error(e);
                          }
                        }}
                      >
                        <Square className="i" />
                        {t.cancel}
                      </button>
                    ) : task.cancelRequested && task.status === 'working' ? (
                      <span className="small muted">{t.cancelRequested}</span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <TablePager {...taskPager} />
      </div>
      <div className="card" style={{ marginTop: 12 }}>
        <h5>{t.personalGrants}</h5>
        <div className="small muted">{t.grantsHint(access.workspaceAdmin)}</div>
      </div>
    </div>
  );
}
