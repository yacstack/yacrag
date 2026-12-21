import type { AppDb } from '@yacrag/db-app';
import { log } from '@yacrag/core';
import type { GroupSource } from './groups.ts';
import type { OidcIdentity } from './oidc.ts';

/**
 * Login: user row from the token, groups → memberships and roles (FR-IAM-03/06). Groups from an Entra overage are
 * resolved through Graph right away, so the first request already has the right workspaces.
 */
export async function applyLogin(db: AppDb, identity: OidcIdentity, source: GroupSource | null) {
  await db.users.upsertLogin({
    id: identity.id,
    name: identity.name,
    email: identity.email,
    emailVerified: identity.emailVerified,
    method: 'oidc',
  });
  let groups = identity.groups;
  if (identity.groupsOverage && source) {
    groups = (await source.groupsOf(identity.id.replace(/^[a-z]+:/, '')).catch(() => null)) ?? groups;
  }
  await db.memberships.applyGroups(identity.id, groups, await db.mappings.list());
  const access = await db.memberships.accessOf(identity.id);
  return access;
}

/**
 * Periodic group sync for every IdP user (FR-IAM-06, 15 minutes). Returns users who lost every access, so their
 * open MCP tasks can be cancelled (FR-IAM-08). Users the IdP no longer knows lose everything.
 */
export async function syncAllGroups(
  db: AppDb,
  source: GroupSource,
): Promise<{ checked: number; lostAll: string[]; failed: number }> {
  const mappings = await db.mappings.list();
  const lostAll: string[] = [];
  let failed = 0;
  const users = await db.users.oidcUsers();
  for (const uid of users) {
    try {
      const groups = await source.groupsOf(uid.replace(/^[a-z]+:/, ''));
      // A user the IdP no longer knows loses e-mail grants too, so personal MCP keys stop working.
      const res = await db.memberships.applyGroups(uid, groups ?? [], mappings, { emailGrants: groups !== null });
      if (res.lostAll) lostAll.push(uid);
    } catch (e) {
      failed++;
      log('warn', 'groups.sync_user_failed', { error: e as Error });
    }
  }
  return { checked: users.length, lostAll, failed };
}
