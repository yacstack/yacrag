import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { GroupMappingsPanel } from '@/components/admin/group-mappings';
import { WorkspaceInvites } from '@/components/admin/invites';
import { MembersPanel } from '@/components/admin/members-panel';
import { RolesPanel } from '@/components/admin/roles-panel';
import { PageHead } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { useAdminWorkspaces } from '@/lib/admin-connectors';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe } from '@/lib/queries';
import { useWorkspace } from '@/lib/workspace';

const TABS = ['people', 'invites', 'groups', 'roles'] as const;
/** Which sidebar entry a tab belongs to: the workspace's members or the instance-wide users. */
const SECTION = { people: 'people', invites: 'people', groups: 'groups', roles: 'groups' } as const;
type Tab = (typeof TABS)[number];

export const Route = createFileRoute('/_app/admin/users')({
  validateSearch: (s: Record<string, unknown>): { tab?: Tab } => ({
    tab: TABS.includes(s.tab as Tab) ? (s.tab as Tab) : undefined,
  }),
  component: UsersPage,
});

const M = defineMessages({
  de: {
    title: 'Benutzer',
    membersTitle: 'Mitglieder',
    tabs: 'Bereiche',
    people: 'Personen',
    invites: 'Einladungen',
    groups: 'Gruppen',
    roles: 'Rollen',
  },
  en: {
    title: 'Users',
    membersTitle: 'Members',
    tabs: 'Sections',
    people: 'People',
    invites: 'Invitations',
    groups: 'Groups',
    roles: 'Roles',
  },
});

/**
 * User management in one place: who has access (people), invitations by e-mail per workspace, IdP group
 * mappings (tenant admins) and instance roles by e-mail (superadmins). Each tab shows only to those allowed.
 */
function UsersPage() {
  const t = useT(M);
  const access = accessOf(useMe());
  const navigate = useNavigate();
  const { workspaceId } = useWorkspace();
  const workspaces = useAdminWorkspaces();
  const allowed: Record<Tab, boolean> = {
    people: access.workspaceAdmin,
    invites: access.workspaceAdmin,
    groups: access.tenantAdmin,
    roles: access.superadmin,
  };
  // Two pages in the sidebar: "Mitglieder" (people, invitations; follows the workspace) and "Benutzer" (groups, roles; global).
  const want = Route.useSearch().tab;
  const all = TABS.filter((x) => allowed[x]);
  const section = SECTION[want ?? all[0] ?? 'people'];
  const tabs = all.filter((x) => SECTION[x] === section);
  const tab = want && tabs.includes(want) ? want : tabs[0];
  const invitable = (workspaces.data ?? []).filter(
    (w) => access.isWorkspaceAdmin(w.id) && (!workspaceId || w.id === workspaceId),
  );

  return (
    <div className="content">
      <PageHead title={section === 'people' ? t.membersTitle : t.title} />
      {tabs.length > 1 ? (
        <div className="seg" role="tablist" aria-label={t.tabs} style={{ marginBottom: 12 }}>
          {tabs.map((x) => (
            <button
              key={x}
              type="button"
              role="tab"
              aria-selected={tab === x}
              className={tab === x ? 'on' : ''}
              onClick={() => void navigate({ to: '/admin/users', search: { tab: x }, replace: true })}
            >
              {t[x]}
            </button>
          ))}
        </div>
      ) : null}
      {tab === 'people' ? <MembersPanel /> : null}
      {tab === 'invites' ? <WorkspaceInvites workspaces={invitable} /> : null}
      {tab === 'groups' ? <GroupMappingsPanel /> : null}
      {tab === 'roles' ? <RolesPanel /> : null}
    </div>
  );
}
