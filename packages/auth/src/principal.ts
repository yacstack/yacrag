import type { ServiceKeyScope, TenantRole, WorkspaceRole } from '@yacrag/shared';
import { isLocalAccount, type AppDb } from '@yacrag/db-app';
import { verifyPersonalKey, verifyServiceKey } from './keys.ts';
import { decodeSession, type Session } from './session.ts';

/** The local admin's fixed user ID (FR-IAM-13). */
export const LOCAL_ADMIN_ID = 'local:admin';

/**
 * Who is calling and what they may read, resolved from the app database on every request (FR-IAM-07):
 * users from their synchronised memberships, the local admin with full access, service keys from their binding.
 */
export interface Principal {
  kind: 'user' | 'local_admin' | 'service_key';
  id: string;
  name: string;
  tenantRoles: TenantRole[];
  /** Readable workspaces with the caller's role. Service keys: role `member`. */
  workspaces: { id: string; name: string; role: WorkspaceRole }[];
  scopes: ServiceKeyScope[] | null;
  /** For audit entries. */
  actorType: 'user' | 'local_admin' | 'service_key' | 'mcp_client' | 'system';
}

export const workspaceIds = (p: Principal) => p.workspaces.map((w) => w.id);
export const isSuperAdmin = (p: Principal) => p.tenantRoles.includes('superadmin');
export const isTenantAdmin = (p: Principal) => isSuperAdmin(p) || p.tenantRoles.includes('tenant_admin');
export const canCreateWorkspaces = (p: Principal) => isTenantAdmin(p) || p.tenantRoles.includes('workspace_creator');
export const isWorkspaceAdmin = (p: Principal, ws: string) =>
  isTenantAdmin(p) || p.workspaces.some((w) => w.id === ws && w.role === 'admin');
export const canRead = (p: Principal, ws: string) => p.workspaces.some((w) => w.id === ws);
export const hasScope = (p: Principal, scope: ServiceKeyScope) =>
  p.kind !== 'service_key' || (p.scopes ?? []).includes(scope);

async function allWorkspaces(db: AppDb, role: WorkspaceRole) {
  return (await db.workspaces.list()).map((w) => ({ id: w.id, name: w.name, role }));
}

export interface PrincipalOptions {
  /** `LOCAL_ACCOUNTS`: switched off, nobody gets in with a local account, not even with a session or key from before. */
  localAccounts?: boolean;
}

/** Principal of a logged-in user or of the local admin. */
export async function principalOfSession(
  db: AppDb,
  s: Session,
  opts: PrincipalOptions = {},
): Promise<Principal | null> {
  if (s.uid === LOCAL_ADMIN_ID && s.method === 'password') {
    return {
      kind: 'local_admin',
      id: LOCAL_ADMIN_ID,
      name: s.name,
      tenantRoles: ['superadmin'],
      workspaces: await allWorkspaces(db, 'admin'),
      scopes: null,
      actorType: 'local_admin',
    };
  }
  // Local accounts: the session has to exist still; a new password and a lock delete it.
  if (isLocalAccount(s.uid) && !(opts.localAccounts && s.sid && (await db.localAccounts.sessionActive(s.uid, s.sid))))
    return null;
  return principalOfUser(db, s.uid);
}

/** A person with their current rights; null if unknown or locked. */
async function principalOfUser(db: AppDb, uid: string): Promise<Principal | null> {
  const user = await db.users.get(uid);
  if (!user || user.disabled) return null;
  const access = await db.memberships.accessOf(uid);
  // Superadmins (SUPERADMIN_EMAILS) work like the local admin: every workspace as admin.
  if (access.tenantRoles.includes('superadmin'))
    return {
      kind: 'user',
      id: user.id,
      name: user.name,
      tenantRoles: access.tenantRoles,
      workspaces: await allWorkspaces(db, 'admin'),
      scopes: null,
      actorType: 'user',
    };
  // Instance admins see every workspace for administration, but read content only where they are members.
  return {
    kind: 'user',
    id: user.id,
    name: user.name,
    tenantRoles: access.tenantRoles,
    workspaces: access.workspaces,
    scopes: null,
    actorType: 'user',
  };
}

/** Principal of a service key (FR-IAM-14): exactly the bound workspaces, or all of them at request time. */
export async function principalOfKey(db: AppDb, plain: string): Promise<Principal | null> {
  const k = await verifyServiceKey(db, plain);
  if (!k) return null;
  void db.keys.touch(k.id).catch(() => undefined);
  const all = await db.workspaces.list();
  const ws = k.allWorkspaces ? all : all.filter((w) => k.workspaceIds.includes(w.id));
  return {
    kind: 'service_key',
    id: `key:${k.id}`,
    name: k.name,
    tenantRoles: [],
    workspaces: ws.map((w) => ({ id: w.id, name: w.name, role: 'member' as const })),
    scopes: k.scopes,
    actorType: 'service_key',
  };
}

/**
 * Principal of a personal MCP key: the person who created it, with their rights at request time (memberships,
 * disabled account). Only the MCP server accepts these keys.
 */
export async function principalOfPersonalKey(
  db: AppDb,
  plain: string,
  opts: PrincipalOptions = {},
): Promise<Principal | null> {
  const k = await verifyPersonalKey(db, plain);
  if (!k || (isLocalAccount(k.userId) && !opts.localAccounts)) return null;
  const p = await principalOfUser(db, k.userId);
  if (!p) return null;
  void db.personalKeys.touch(k.id).catch(() => undefined);
  return { ...p, actorType: 'mcp_client' };
}

export async function principalOfCookie(
  db: AppDb,
  cookie: string | undefined,
  secret: string,
  opts: PrincipalOptions = {},
): Promise<Principal | null> {
  const s = decodeSession(cookie, secret);
  return s ? principalOfSession(db, s, opts) : null;
}
