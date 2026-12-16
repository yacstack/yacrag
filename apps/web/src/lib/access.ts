import { defineMessages, msg } from './i18n';
import type { MeResponse } from './types';

const M = defineMessages({
  de: {
    superadmin: 'Super-Admin',
    tenantAdmin: 'Mandanten-Admin',
    workspaceAdmin: 'Workspace-Admin',
    workspaceCreator: 'Darf Workspaces anlegen',
    member: 'Mitglied',
  },
  en: {
    superadmin: 'Super admin',
    tenantAdmin: 'Tenant admin',
    workspaceAdmin: 'Workspace admin',
    workspaceCreator: 'Workspace creator',
    member: 'Member',
  },
});

/** What the signed-in person may administer; mirrors the checks in `@yacrag/auth` (the API decides in the end). */
export function accessOf(me: MeResponse) {
  const superadmin = me.tenantRoles.includes('superadmin');
  const tenantAdmin = superadmin || me.tenantRoles.includes('tenant_admin');
  // May create workspaces (and becomes their admin); tenant admins always may.
  const workspaceCreator = tenantAdmin || me.tenantRoles.includes('workspace_creator');
  const adminWorkspaces = tenantAdmin ? me.workspaces : me.workspaces.filter((w) => w.role === 'admin');
  const workspaceAdmin = tenantAdmin || adminWorkspaces.length > 0;
  return {
    superadmin,
    tenantAdmin,
    workspaceCreator,
    workspaceAdmin,
    adminWorkspaces,
    anyAdmin: tenantAdmin || workspaceAdmin || workspaceCreator,
    isWorkspaceAdmin: (id: string) => tenantAdmin || me.workspaces.some((w) => w.id === id && w.role === 'admin'),
  };
}
export type Access = ReturnType<typeof accessOf>;

export function roleLabel(me: MeResponse): string {
  const a = accessOf(me);
  const t = msg(M);
  if (a.superadmin) return t.superadmin;
  if (a.tenantAdmin) return t.tenantAdmin;
  if (a.adminWorkspaces.length) return t.workspaceAdmin;
  if (a.workspaceCreator) return t.workspaceCreator;
  return t.member;
}
