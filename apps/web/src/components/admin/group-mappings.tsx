import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { GroupMapping, GroupMappingInput } from '@yacrag/shared';
import { AppSelect } from '@/components/app-select';
import { ConfirmDialog, ErrorBox, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { useAdminWorkspaces } from '@/lib/admin-connectors';
import { defineMessages, useT } from '@/lib/i18n';
import { authConfigQuery, qk } from '@/lib/queries';
import { useWorkspace } from '@/lib/workspace';
import type { AdminWorkspace, GrantableTenantRole } from '@/lib/types';
import { TablePager, usePagination } from '@/components/table-pager';

const PROVIDER: Record<string, string> = { entra: 'Entra', keycloak: 'Keycloak' };
const TENANT_ROLES: GrantableTenantRole[] = ['workspace_creator', 'tenant_admin'];

const M = defineMessages({
  de: {
    tenantRoles: {
      workspace_creator: 'Darf Workspaces anlegen',
      tenant_admin: 'Mandanten-Admin',
    } as Record<string, string>,
    workspace: 'Workspace',
    groupMappings: 'Gruppen-Zuordnungen',
    member: 'Mitglied',
    workspaceAdmin: 'Workspace-Admin',
    removeMapping: 'Zuordnung entfernen',
    noMappings: 'Noch keine Zuordnungen. Ohne Zuordnung sieht niemand Inhalte (deny by default).',
    removeMappingText: (group: string) => `Mitglieder der Gruppe „${group}“ verlieren die Rolle sofort.`,
    remove: 'Entfernen',
    mappingRemoved: 'Zuordnung entfernt',
    groupMapped: 'Gruppe zugeordnet',
    groupMappedHint: (group: string) => `${group} – gilt sofort für alle Mitglieder der Gruppe.`,
    mapGroup: 'Gruppe zuordnen',
    group: (idp: string) => `Gruppe (${idp})`,
    groupPlaceholder: 'z. B. sg-vertrieb',
    target: 'Ziel',
    pleaseChoose: 'bitte wählen',
    tenantRole: 'Mandanten-Rolle',
    role: 'Rolle',
    add: 'Hinzufügen',
    noPeople:
      'Keine Pflege einzelner Personen: Wer in der Gruppe ist, bekommt die Rolle. Bei Shibboleth: Attribut-Wert, z. B.',
    shibbolethMapped: ', in Keycloak als Gruppe gemappt.',
  },
  en: {
    tenantRoles: { workspace_creator: 'Workspace creator', tenant_admin: 'Tenant admin' },
    workspace: 'Workspace',
    groupMappings: 'Group mappings',
    member: 'Member',
    workspaceAdmin: 'Workspace admin',
    removeMapping: 'Remove mapping',
    noMappings: 'No mappings yet. Without a mapping nobody sees any content (deny by default).',
    removeMappingText: (group: string) => `Members of the group “${group}” lose the role immediately.`,
    remove: 'Remove',
    mappingRemoved: 'Mapping removed',
    groupMapped: 'Group mapped',
    groupMappedHint: (group: string) => `${group} – applies immediately to all members of the group.`,
    mapGroup: 'Map group',
    group: (idp: string) => `Group (${idp})`,
    groupPlaceholder: 'e.g. sg-sales',
    target: 'Target',
    pleaseChoose: 'please choose',
    tenantRole: 'Tenant role',
    role: 'Role',
    add: 'Add',
    noPeople:
      'No management of individual people: whoever is in the group gets the role. With Shibboleth: an attribute value, e.g.',
    shibbolethMapped: ', mapped as a group in Keycloak.',
  },
});

/** Which IdP groups grant which workspace role or tenant role (tenant admins). */
export function GroupMappingsPanel() {
  const t = useT(M);
  const qc = useQueryClient();
  const toast = useToast();
  const cfg = useQuery(authConfigQuery);
  const workspaces = useAdminWorkspaces();
  const mappings = useQuery({
    queryKey: ['admin-mappings'],
    queryFn: () => api<GroupMapping[]>('/api/admin/mappings'),
  });
  // With a workspace chosen at the top, only its mappings show (tenant roles always).
  const { workspaceId } = useWorkspace();
  const shown = (mappings.data ?? []).filter((m) => !workspaceId || m.tenantRole || m.workspaceId === workspaceId);
  const { pageItems, pager } = usePagination(shown, workspaceId ?? '');
  const [del, setDel] = useState<GroupMapping | null>(null);
  const idp = PROVIDER[cfg.data?.oidc?.provider ?? ''] ?? 'IdP';
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['admin-mappings'] });
    await qc.invalidateQueries({ queryKey: ['admin-workspaces'] });
    await qc.invalidateQueries({ queryKey: qk.me });
  };

  return (
    <div className="grid2">
      <div className="card">
        <h5>{t.groupMappings}</h5>
        {mappings.error ? <ErrorBox error={mappings.error} /> : null}
        <table className="t">
          <tbody>
            {pageItems.map((m) => (
              <tr key={m.id}>
                <td>
                  <span className="chip">
                    {idp}: {m.idpGroup}
                  </span>
                </td>
                <td>
                  {m.tenantRole
                    ? (t.tenantRoles[m.tenantRole] ?? m.tenantRole)
                    : `${workspaces.data?.find((w) => w.id === m.workspaceId)?.name ?? m.workspaceId} · ${m.workspaceRole === 'admin' ? t.workspaceAdmin : t.member}`}
                </td>
                <td>
                  <button type="button" className="ib" title={t.removeMapping} onClick={() => setDel(m)}>
                    <Trash2 className="i" />
                  </button>
                </td>
              </tr>
            ))}
            {mappings.data && !mappings.data.length ? (
              <tr>
                <td className="small muted">{t.noMappings}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
        <TablePager {...pager} />
      </div>
      <MappingForm workspaces={workspaces.data ?? []} idp={idp} onSaved={refresh} />
      {del ? (
        <ConfirmDialog
          title={t.removeMapping}
          text={t.removeMappingText(del.idpGroup)}
          confirmLabel={t.remove}
          onClose={() => setDel(null)}
          onConfirm={async () => {
            await api(`/api/admin/mappings/${del.id}`, { method: 'DELETE' });
            toast.ok(t.mappingRemoved);
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function MappingForm({
  workspaces,
  idp,
  onSaved,
}: {
  workspaces: AdminWorkspace[];
  idp: string;
  onSaved: () => Promise<void>;
}) {
  const t = useT(M);
  const toast = useToast();
  const [group, setGroup] = useState('');
  const [target, setTarget] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const isTenant = target.startsWith('role:');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!target) return;
    setBusy(true);
    setError(null);
    const body: GroupMappingInput = isTenant
      ? {
          idpGroup: group.trim(),
          workspaceId: null,
          workspaceRole: null,
          tenantRole: target.slice(5) as GrantableTenantRole,
        }
      : { idpGroup: group.trim(), workspaceId: target.slice(3), workspaceRole: role, tenantRole: null };
    try {
      await api('/api/admin/mappings', { method: 'POST', body });
      toast.ok(t.groupMapped, t.groupMappedHint(group.trim()));
      setGroup('');
      await onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card" onSubmit={submit}>
      <h5>{t.mapGroup}</h5>
      <div className="field">
        <label htmlFor="m-group">{t.group(idp)}</label>
        <input
          id="m-group"
          className="input"
          value={group}
          onChange={(e) => setGroup(e.target.value)}
          placeholder={t.groupPlaceholder}
          required
          maxLength={500}
        />
      </div>
      <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
        <div className="field" style={{ flex: 1, marginBottom: 0 }}>
          <label htmlFor="m-target">{t.target}</label>
          <AppSelect
            id="m-target"
            className="select"
            value={target}
            onChange={(v) => setTarget(v)}
            required
            options={[{ value: '', label: t.pleaseChoose }]}
            groups={[
              { label: t.workspace, options: workspaces.map((w) => ({ value: `ws:${w.id}`, label: w.name })) },
              {
                label: t.tenantRole,
                options: TENANT_ROLES.map((r) => ({ value: `role:${r}`, label: t.tenantRoles[r] })),
              },
            ]}
          />
        </div>
        {!isTenant ? (
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="m-role">{t.role}</label>
            <AppSelect
              id="m-role"
              className="select"
              value={role}
              onChange={(v) => setRole(v as 'member' | 'admin')}
              options={[
                { value: 'member', label: t.member },
                { value: 'admin', label: t.workspaceAdmin },
              ]}
            />
          </div>
        ) : null}
        <button type="submit" className="btn pri" disabled={busy || !group.trim() || !target}>
          {busy ? <span className="spinner" /> : <Plus className="i" />}
          {t.add}
        </button>
      </div>
      {error ? <ErrorBox error={error} /> : null}
      <div className="small muted" style={{ marginTop: 8 }}>
        {t.noPeople} <code>isMemberOf = urn:…:vertrieb</code>
        {t.shibbolethMapped}
      </div>
    </form>
  );
}
