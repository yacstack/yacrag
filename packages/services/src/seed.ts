import type { AppDb } from '@yacrag/db-app';
import { log, type Config } from '@yacrag/core';
import type { GroupMappingInput } from '@yacrag/shared';

type SeedConfig = Pick<
  Config,
  'DEFAULT_WORKSPACE' | 'DEFAULT_WORKSPACE_GROUP' | 'DEFAULT_WORKSPACE_ADMIN_GROUP' | 'TENANT_ADMIN_GROUP'
>;
type SeedDb = Pick<AppDb, 'workspaces' | 'mappings' | 'memberships' | 'audit'>;

/**
 * First start of an instance: creates the default workspace and the group mappings from the configuration, so
 * the first IdP login lands in a workspace instead of "no workspace". Runs only while there is no workspace at
 * all; once an admin has created or deleted workspaces, the configuration is not applied again.
 */
export async function seedDefaults(c: SeedConfig, app: SeedDb): Promise<{ workspaceId: string } | null> {
  const name = c.DEFAULT_WORKSPACE.trim();
  if (!name || (await app.workspaces.allIds()).length > 0) return null;

  const ws = await app.workspaces.create({ name });
  const wanted: GroupMappingInput[] = [];
  if (c.DEFAULT_WORKSPACE_GROUP)
    wanted.push({ idpGroup: c.DEFAULT_WORKSPACE_GROUP, workspaceId: ws.id, workspaceRole: 'member', tenantRole: null });
  if (c.DEFAULT_WORKSPACE_ADMIN_GROUP)
    wanted.push({
      idpGroup: c.DEFAULT_WORKSPACE_ADMIN_GROUP,
      workspaceId: ws.id,
      workspaceRole: 'admin',
      tenantRole: null,
    });
  const existing = await app.mappings.list();
  if (
    c.TENANT_ADMIN_GROUP &&
    !existing.some((m) => m.idpGroup === c.TENANT_ADMIN_GROUP && m.tenantRole === 'tenant_admin')
  )
    wanted.push({ idpGroup: c.TENANT_ADMIN_GROUP, workspaceId: null, workspaceRole: null, tenantRole: 'tenant_admin' });
  for (const m of wanted) await app.mappings.create(m);
  // Users who logged in before the seed get their memberships now, not only at the next login or group sync.
  if (wanted.length) await app.memberships.reapplyAll(await app.mappings.list());

  const details = { name, mappings: wanted.map((m) => ({ group: m.idpGroup, role: m.workspaceRole ?? m.tenantRole })) };
  await app.audit.add({ actor: 'system', actorType: 'system', action: 'workspace.seed', target: ws.id, details });
  log('info', 'seed.workspace', details);
  return { workspaceId: ws.id };
}

/**
 * Makes the `superadmin` grants exactly `SUPERADMIN_EMAILS` at every API start, and re-applies the access of
 * every account whose address was added or removed. Removing an address from the list removes the role.
 */
export async function syncSuperadmins(
  c: Pick<Config, 'SUPERADMIN_EMAILS'>,
  app: Pick<AppDb, 'grants' | 'users' | 'memberships' | 'mappings' | 'audit'>,
): Promise<string[]> {
  const changed = await app.grants.syncConfig('superadmin', c.SUPERADMIN_EMAILS);
  if (!changed.length) return changed;
  const mappings = await app.mappings.list();
  for (const email of changed)
    for (const id of await app.users.idsByVerifiedEmail(email)) await app.memberships.reapplyUser(id, mappings);
  await app.audit.add({
    actor: 'system',
    actorType: 'system',
    action: 'superadmin.sync',
    target: null,
    details: { changed },
  });
  log('info', 'seed.superadmins', { changed: changed.length });
  return changed;
}
