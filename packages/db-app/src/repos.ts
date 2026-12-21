import { randomUUID } from 'node:crypto';
import type {
  AccountKind,
  AuditEntry,
  ChatMessage,
  ChatSummary,
  Citation,
  Connector,
  ConnectorInput,
  GroupMapping,
  GroupMappingInput,
  KnowledgeBase,
  ServiceKey,
  PersonalKey,
  ServiceKeyScope,
  TenantRole,
  WikiPageSummary,
  WikiSpace,
  Workspace,
  WorkspaceRole,
} from '@yacrag/shared';
import { bool, isoOf, json, upsertSql, type SqlClient, type SqlRunner } from './sql.ts';

const now = () => new Date();

/* ---------------------------------------------------------------- Users ---- */

export interface UserRow {
  id: string;
  name: string;
  email: string | null;
  method: 'oidc' | 'password';
  disabled: boolean;
  lastLoginAt: string | null;
  /** The IdP confirmed the address (Keycloak `email_verified`); only verified addresses receive e-mail grants. */
  emailVerified: boolean;
}

const toUser = (r: Record<string, unknown>): UserRow => ({
  id: r.id as string,
  name: r.name as string,
  email: (r.email as string) ?? null,
  method: r.method as UserRow['method'],
  disabled: bool(r.disabled),
  lastLoginAt: isoOf(r.last_login_at),
  emailVerified: bool(r.email_verified),
});

export class UserRepo {
  constructor(private readonly db: SqlClient) {}

  /** Creates or updates a user at login (FR-IAM-10: the ID is the stable IdP ID, never the address). */
  async upsertLogin(u: {
    id: string;
    name: string;
    email: string | null;
    method: 'oidc' | 'password';
    emailVerified?: boolean;
  }) {
    const t = now();
    await this.db.exec(
      upsertSql(
        this.db.dialect,
        'users',
        ['id', 'name', 'email', 'method', 'created_at', 'last_login_at', 'disabled', 'email_verified'],
        ['id'],
        ['name', 'email', 'method', 'last_login_at', 'email_verified'],
      ),
      [u.id, u.name, u.email, u.method, t, t, false, Boolean(u.emailVerified)],
    );
  }

  /** Users whose verified e-mail is `email` (lower case); they receive the grants for that address. */
  async idsByVerifiedEmail(email: string): Promise<string[]> {
    const rows = await this.db.query<{ id: string; email_verified: unknown }>(
      'SELECT id, email_verified FROM users WHERE email = ?',
      [email.toLowerCase()],
    );
    return rows.filter((r) => bool(r.email_verified)).map((r) => r.id);
  }

  /**
   * Whether a locked account has this address. `verifiedOnly` leaves out accounts that merely claim it; without it,
   * they count too (Entra ID marks no address as verified by default).
   */
  async addressLocked(email: string, opts: { verifiedOnly: boolean }): Promise<boolean> {
    const rows = await this.db.query<{ email_verified: unknown }>(
      'SELECT email_verified FROM users WHERE email = ? AND disabled = ?',
      [email.toLowerCase(), true],
    );
    return rows.some((r) => !opts.verifiedOnly || bool(r.email_verified));
  }

  async get(id: string): Promise<UserRow | null> {
    const r = (await this.db.query<Record<string, unknown>>('SELECT * FROM users WHERE id = ?', [id]))[0];
    return r ? toUser(r) : null;
  }

  /** Locks or unlocks an account; a locked person has no session, no token and no personal key that works. */
  async setDisabled(id: string, disabled: boolean): Promise<void> {
    await this.db.exec('UPDATE users SET disabled = ? WHERE id = ?', [disabled, id]);
  }

  /** Accounts with the role `superadmin` that are not locked. */
  async activeSuperadmins(): Promise<string[]> {
    const rows = await this.db.query<{ id: string }>(
      "SELECT u.id FROM users u JOIN user_tenant_roles r ON r.user_id = u.id WHERE r.role = 'superadmin' AND u.disabled = ?",
      [false],
    );
    return rows.map((r) => r.id);
  }

  async list(): Promise<UserRow[]> {
    const rows = await this.db.query<Record<string, unknown>>('SELECT * FROM users ORDER BY name');
    return rows.map(toUser);
  }

  /** IdP users the group sync looks at (everyone who ever logged in through OIDC). */
  async oidcUsers(): Promise<string[]> {
    return (await this.db.query<{ id: string }>(`SELECT id FROM users WHERE method = 'oidc'`)).map((r) => r.id);
  }
}

/* ----------------------------------------------------------- Workspaces ---- */

const toWorkspace = (r: Record<string, unknown>): Workspace => ({
  id: r.id as string,
  name: r.name as string,
  description: (r.description as string) ?? null,
  instructions: (r.instructions as string) ?? null,
  analytics: bool(r.analytics),
  createdAt: isoOf(r.created_at)!,
});

export class WorkspaceRepo {
  constructor(private readonly db: SqlClient) {}

  async list(): Promise<Workspace[]> {
    return (await this.db.query<Record<string, unknown>>('SELECT * FROM workspaces ORDER BY name')).map(toWorkspace);
  }

  async allIds(): Promise<string[]> {
    return (await this.db.query<{ id: string }>('SELECT id FROM workspaces')).map((r) => r.id);
  }

  async get(id: string): Promise<Workspace | null> {
    const r = (await this.db.query<Record<string, unknown>>('SELECT * FROM workspaces WHERE id = ?', [id]))[0];
    return r ? toWorkspace(r) : null;
  }

  async create(input: { name: string; description?: string | null; instructions?: string | null }): Promise<Workspace> {
    const id = randomUUID();
    const t = now();
    const instructions = input.instructions ?? null;
    await this.db.exec(
      'INSERT INTO workspaces (id, name, description, instructions, created_at) VALUES (?, ?, ?, ?, ?)',
      [id, input.name, input.description ?? null, instructions, t],
    );
    return {
      id,
      name: input.name,
      description: input.description ?? null,
      instructions,
      analytics: false,
      createdAt: t.toISOString(),
    };
  }

  /** `instructions` undefined = unchanged. */
  async update(
    id: string,
    input: { name: string; description?: string | null; instructions?: string | null; analytics?: boolean },
  ): Promise<boolean> {
    const sets = ['name = ?', 'description = ?'];
    const args: unknown[] = [input.name, input.description ?? null];
    if (input.instructions !== undefined) {
      sets.push('instructions = ?');
      args.push(input.instructions);
    }
    if (input.analytics !== undefined) {
      sets.push('analytics = ?');
      args.push(input.analytics);
    }
    return (await this.db.exec(`UPDATE workspaces SET ${sets.join(', ')} WHERE id = ?`, [...args, id])) > 0;
  }

  /** Deletes a workspace and everything in the app database that hangs on it. RAG data is cleaned by a job. */
  async delete(id: string): Promise<boolean> {
    return this.db.tx(async (r) => {
      await r.exec('DELETE FROM memberships WHERE workspace_id = ?', [id]);
      await r.exec('DELETE FROM group_mappings WHERE workspace_id = ?', [id]);
      const spaces = await r.query<{ id: string }>('SELECT id FROM wiki_spaces WHERE workspace_id = ?', [id]);
      for (const s of spaces) {
        const pages = await r.query<{ id: string }>('SELECT id FROM wiki_pages WHERE space_id = ?', [s.id]);
        for (const p of pages) {
          await r.exec('DELETE FROM wiki_page_versions WHERE page_id = ?', [p.id]);
          await r.exec('DELETE FROM wiki_links WHERE from_page_id = ?', [p.id]);
        }
        await r.exec('DELETE FROM wiki_pages WHERE space_id = ?', [s.id]);
        await r.exec('DELETE FROM wiki_folders WHERE space_id = ?', [s.id]);
      }
      await r.exec('DELETE FROM wiki_spaces WHERE workspace_id = ?', [id]);
      await r.exec('DELETE FROM knowledge_bases WHERE workspace_id = ?', [id]);
      return (await r.exec('DELETE FROM workspaces WHERE id = ?', [id])) > 0;
    });
  }
}

/* ------------------------------------------------------- Knowledge bases ---- */

const toKb = (r: Record<string, unknown>): KnowledgeBase => ({
  id: r.id as string,
  workspaceId: r.workspace_id as string,
  name: r.name as string,
  sourceIds: json(r.source_ids, []),
  wikiSpaceIds: json(r.wiki_space_ids, []),
  folders: json(r.folders, []),
  color: (r.color as string | null) ?? null,
  isDefault: r.id === r.workspace_id,
  analytics: bool(r.analytics),
  title: (r.title as string | null) ?? null,
  accentLight: (r.accent_light as string | null) ?? null,
  accentDark: (r.accent_dark as string | null) ?? null,
  createdAt: isoOf(r.created_at)!,
});

type KbInput = Pick<KnowledgeBase, 'workspaceId' | 'name' | 'sourceIds' | 'wikiSpaceIds' | 'folders'> & {
  color?: string | null;
  analytics?: boolean;
  title?: string | null;
  accentLight?: string | null;
  accentDark?: string | null;
};

export class KnowledgeBaseRepo {
  constructor(private readonly db: SqlClient) {}

  async list(workspaceIds: string[]): Promise<KnowledgeBase[]> {
    if (!workspaceIds.length) return [];
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT * FROM knowledge_bases WHERE workspace_id IN (${workspaceIds.map(() => '?').join(',')})
       ORDER BY CASE WHEN id = workspace_id THEN 0 ELSE 1 END, name`,
      workspaceIds,
    );
    return rows.map(toKb);
  }

  async get(id: string): Promise<KnowledgeBase | null> {
    const r = (await this.db.query<Record<string, unknown>>('SELECT * FROM knowledge_bases WHERE id = ?', [id]))[0];
    return r ? toKb(r) : null;
  }

  async getMany(ids: string[]): Promise<KnowledgeBase[]> {
    if (!ids.length) return [];
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT * FROM knowledge_bases WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids,
    );
    return rows.map(toKb);
  }

  async create(k: KbInput): Promise<KnowledgeBase> {
    const id = randomUUID();
    const t = now();
    await this.db.exec(
      'INSERT INTO knowledge_bases (id, workspace_id, name, source_ids, wiki_space_ids, folders, color, analytics, title, accent_light, accent_dark, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        id,
        k.workspaceId,
        k.name,
        k.sourceIds,
        k.wikiSpaceIds,
        k.folders,
        k.color ?? null,
        Boolean(k.analytics),
        k.title ?? null,
        k.accentLight ?? null,
        k.accentDark ?? null,
        t,
      ],
    );
    return {
      id,
      ...k,
      color: k.color ?? null,
      analytics: Boolean(k.analytics),
      title: k.title ?? null,
      accentLight: k.accentLight ?? null,
      accentDark: k.accentDark ?? null,
      isDefault: false,
      createdAt: t.toISOString(),
    };
  }

  /** Creates the workspace's standard knowledge base (ID = workspace ID) if it is missing; an existing one stays. */
  async ensureDefault(workspaceId: string, name: string): Promise<void> {
    await this.db.exec(
      upsertSql(
        this.db.dialect,
        'knowledge_bases',
        ['id', 'workspace_id', 'name', 'source_ids', 'wiki_space_ids', 'folders', 'created_at'],
        ['id'],
        [],
      ),
      [workspaceId, workspaceId, name, [], [], [], now()],
    );
  }

  /** The workspace of a knowledge base never changes. */
  async update(id: string, k: Omit<KbInput, 'workspaceId'>): Promise<boolean> {
    return (
      (await this.db.exec(
        'UPDATE knowledge_bases SET name = ?, source_ids = ?, wiki_space_ids = ?, folders = ?, color = ?, analytics = ?, title = ?, accent_light = ?, accent_dark = ? WHERE id = ?',
        [
          k.name,
          k.sourceIds,
          k.wikiSpaceIds,
          k.folders,
          k.color ?? null,
          Boolean(k.analytics),
          k.title ?? null,
          k.accentLight ?? null,
          k.accentDark ?? null,
          id,
        ],
      )) > 0
    );
  }

  async delete(id: string): Promise<boolean> {
    return (await this.db.exec('DELETE FROM knowledge_bases WHERE id = ?', [id])) > 0;
  }
}

/* ------------------------------------------------- Group mapping & roles ---- */

const toMapping = (r: Record<string, unknown>): GroupMapping => ({
  id: r.id as string,
  idpGroup: r.idp_group as string,
  workspaceId: (r.workspace_id as string) ?? null,
  workspaceRole: (r.workspace_role as WorkspaceRole) ?? null,
  tenantRole: (r.tenant_role as GroupMapping['tenantRole']) ?? null,
});

export class GroupMappingRepo {
  constructor(private readonly db: SqlClient) {}

  async list(): Promise<GroupMapping[]> {
    return (await this.db.query<Record<string, unknown>>('SELECT * FROM group_mappings ORDER BY idp_group')).map(
      toMapping,
    );
  }

  async create(m: GroupMappingInput): Promise<GroupMapping> {
    const id = randomUUID();
    await this.db.exec(
      'INSERT INTO group_mappings (id, idp_group, workspace_id, workspace_role, tenant_role) VALUES (?, ?, ?, ?, ?)',
      [id, m.idpGroup, m.workspaceId, m.workspaceRole, m.tenantRole],
    );
    return { id, ...m };
  }

  async delete(id: string): Promise<boolean> {
    return (await this.db.exec('DELETE FROM group_mappings WHERE id = ?', [id])) > 0;
  }
}

/** What a set of IdP groups grants, after the group mapping (FR-IAM-03). */
export interface Grants {
  workspaces: Map<string, WorkspaceRole>;
  tenantRoles: Set<TenantRole>;
}

/** Applies the mapping to groups; the higher workspace role wins. */
export function grantsFor(groups: string[], mappings: GroupMapping[]): Grants {
  const set = new Set(groups);
  const workspaces = new Map<string, WorkspaceRole>();
  const tenantRoles = new Set<TenantRole>();
  for (const m of mappings) {
    if (!set.has(m.idpGroup)) continue;
    if (m.workspaceId && m.workspaceRole) {
      if (workspaces.get(m.workspaceId) !== 'admin') workspaces.set(m.workspaceId, m.workspaceRole);
    } else if (m.tenantRole) tenantRoles.add(m.tenantRole);
  }
  return { workspaces, tenantRoles };
}

/** Adds e-mail grants to the group grants; admin wins over member. */
export function mergeGrants(
  g: Grants,
  rows: { workspace_id: string | null; workspace_role: WorkspaceRole | null; tenant_role: TenantRole | null }[],
): Grants {
  for (const x of rows) {
    if (x.workspace_id && x.workspace_role) {
      if (g.workspaces.get(x.workspace_id) !== 'admin') g.workspaces.set(x.workspace_id, x.workspace_role);
    } else if (x.tenant_role) g.tenantRoles.add(x.tenant_role);
  }
  return g;
}

export interface Access {
  workspaces: { id: string; name: string; role: WorkspaceRole }[];
  tenantRoles: TenantRole[];
}

export class MembershipRepo {
  constructor(private readonly db: SqlClient) {}

  /**
   * Replaces a user's groups, memberships and instance roles with what the IdP says now (login and group sync,
   * FR-IAM-06), plus the e-mail grants of the user's verified address. `emailGrants: false` leaves those out, for
   * users the IdP no longer knows. Returns whether the user lost every access (FR-IAM-08).
   */
  async applyGroups(
    userId: string,
    groups: string[],
    mappings: GroupMapping[],
    opts: { emailGrants?: boolean } = {},
  ): Promise<{ lostAll: boolean }> {
    const g = grantsFor(groups, mappings);
    const t = now();
    return this.db.tx(async (r) => {
      if (opts.emailGrants !== false) {
        const byMail = await r.query<{
          workspace_id: string | null;
          workspace_role: WorkspaceRole | null;
          tenant_role: TenantRole | null;
          email_verified: unknown;
        }>(
          `SELECT g.workspace_id, g.workspace_role, g.tenant_role, u.email_verified FROM email_grants g
           JOIN users u ON u.email = g.email WHERE u.id = ?`,
          [userId],
        );
        mergeGrants(
          g,
          byMail.filter((x) => bool(x.email_verified)),
        );
      }
      const before = await r.query<{ n: number }>('SELECT count(*) AS n FROM memberships WHERE user_id = ?', [userId]);
      await r.exec('DELETE FROM user_groups WHERE user_id = ?', [userId]);
      for (const grp of new Set(groups)) {
        await r.exec('INSERT INTO user_groups (user_id, idp_group, synced_at) VALUES (?, ?, ?)', [userId, grp, t]);
      }
      await r.exec('DELETE FROM memberships WHERE user_id = ?', [userId]);
      for (const [ws, role] of g.workspaces) {
        await r.exec('INSERT INTO memberships (user_id, workspace_id, role, synced_at) VALUES (?, ?, ?, ?)', [
          userId,
          ws,
          role,
          t,
        ]);
      }
      await r.exec('DELETE FROM user_tenant_roles WHERE user_id = ?', [userId]);
      for (const role of g.tenantRoles) {
        await r.exec('INSERT INTO user_tenant_roles (user_id, role) VALUES (?, ?)', [userId, role]);
      }
      const had = Number(before[0]?.n ?? 0) > 0;
      return { lostAll: had && g.workspaces.size === 0 && g.tenantRoles.size === 0 };
    });
  }

  /** Re-applies mappings and e-mail grants to the stored groups of every account (after either changed). */
  async reapplyAll(mappings: GroupMapping[]): Promise<void> {
    const rows = await this.db.query<{ user_id: string; idp_group: string }>(
      'SELECT user_id, idp_group FROM user_groups',
    );
    const byUser = new Map<string, string[]>();
    for (const u of await this.db.query<{ id: string }>('SELECT id FROM users')) byUser.set(u.id, []);
    for (const r of rows) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r.idp_group]);
    for (const [user, groups] of byUser) await this.applyGroups(user, groups, mappings);
  }

  /** Re-applies mappings and e-mail grants to one user's stored groups (after a grant for them changed). */
  async reapplyUser(userId: string, mappings: GroupMapping[]): Promise<void> {
    const rows = await this.db.query<{ idp_group: string }>('SELECT idp_group FROM user_groups WHERE user_id = ?', [
      userId,
    ]);
    await this.applyGroups(
      userId,
      rows.map((r) => r.idp_group),
      mappings,
    );
  }

  /** Access of a user, read from the database on every request (FR-IAM-07). */
  async accessOf(userId: string): Promise<Access> {
    const ws = await this.db.query<{ id: string; name: string; role: WorkspaceRole }>(
      `SELECT w.id, w.name, m.role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = ? ORDER BY w.name`,
      [userId],
    );
    const roles = await this.db.query<{ role: TenantRole }>('SELECT role FROM user_tenant_roles WHERE user_id = ?', [
      userId,
    ]);
    return { workspaces: ws, tenantRoles: roles.map((r) => r.role) };
  }

  async list(workspaceId?: string) {
    return this.db.query<{
      user_id: string;
      user_name: string;
      workspace_id: string;
      role: WorkspaceRole;
      synced_at: unknown;
    }>(
      `SELECT m.user_id, u.name AS user_name, m.workspace_id, m.role, m.synced_at FROM memberships m
       JOIN users u ON u.id = m.user_id ${workspaceId ? 'WHERE m.workspace_id = ?' : ''} ORDER BY u.name`,
      workspaceId ? [workspaceId] : [],
    );
  }

  async countIn(workspaceId: string): Promise<number> {
    const r = await this.db.query<{ n: number }>('SELECT count(*) AS n FROM memberships WHERE workspace_id = ?', [
      workspaceId,
    ]);
    return Number(r[0]?.n ?? 0);
  }
}

/* ---------------------------------------------------------- E-mail grants ---- */

export interface EmailGrantRow {
  id: string;
  email: string;
  workspaceId: string | null;
  role: WorkspaceRole | null;
  tenantRole: TenantRole | null;
  source: 'invite' | 'config';
  invitedBy: string;
  createdAt: string;
  /** Kind of account the invitation is for; null = from before local accounts. */
  account: AccountKind | null;
  /** Name of an account with this verified address, if one logged in. */
  userName: string | null;
}

/** Invitations into workspaces and instance roles by e-mail; applied by `MembershipRepo.applyGroups`. */
export class EmailGrantRepo {
  constructor(private readonly db: SqlClient) {}

  private async select(where: string, params: unknown[]): Promise<EmailGrantRow[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT g.*, (SELECT min(u.name) FROM users u WHERE u.email = g.email AND u.email_verified = ?) AS user_name
       FROM email_grants g WHERE ${where} ORDER BY g.email`,
      [true, ...params],
    );
    return rows.map((r) => ({
      id: r.id as string,
      email: r.email as string,
      workspaceId: (r.workspace_id as string) ?? null,
      role: (r.workspace_role as WorkspaceRole) ?? null,
      tenantRole: (r.tenant_role as TenantRole) ?? null,
      source: r.source as EmailGrantRow['source'],
      invitedBy: r.invited_by as string,
      createdAt: isoOf(r.created_at)!,
      account: (r.account as AccountKind) ?? null,
      userName: (r.user_name as string) ?? null,
    }));
  }

  get(id: string) {
    return this.select('g.id = ?', [id]).then((r) => r[0] ?? null);
  }

  ofWorkspace(workspaceId: string) {
    return this.select('g.workspace_id = ?', [workspaceId]);
  }

  tenantRoles() {
    return this.select('g.tenant_role IS NOT NULL', []);
  }

  /**
   * Grants a workspace role or an instance role to an address. One row per address and workspace (or role): a
   * second invitation changes the role and keeps the row.
   */
  async upsert(g: {
    email: string;
    workspaceId?: string | null;
    role?: WorkspaceRole | null;
    tenantRole?: TenantRole | null;
    source: EmailGrantRow['source'];
    invitedBy: string;
    account?: AccountKind | null;
  }): Promise<EmailGrantRow> {
    const email = g.email.trim().toLowerCase();
    const found = g.workspaceId
      ? await this.db.query<{ id: string }>('SELECT id FROM email_grants WHERE email = ? AND workspace_id = ?', [
          email,
          g.workspaceId,
        ])
      : await this.db.query<{ id: string }>('SELECT id FROM email_grants WHERE email = ? AND tenant_role = ?', [
          email,
          g.tenantRole,
        ]);
    const id = found[0]?.id ?? randomUUID();
    if (found[0]) {
      await this.db.exec(
        'UPDATE email_grants SET workspace_role = ?, source = ?, invited_by = ?, account = ? WHERE id = ?',
        [g.role ?? null, g.source, g.invitedBy.slice(0, 191), g.account ?? null, id],
      );
    } else {
      await this.db.exec(
        'INSERT INTO email_grants (id, email, workspace_id, workspace_role, tenant_role, source, invited_by, account, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          id,
          email,
          g.workspaceId ?? null,
          g.role ?? null,
          g.tenantRole ?? null,
          g.source,
          g.invitedBy.slice(0, 191),
          g.account ?? null,
          now(),
        ],
      );
    }
    return (await this.get(id))!;
  }

  async delete(id: string): Promise<boolean> {
    return (await this.db.exec('DELETE FROM email_grants WHERE id = ?', [id])) > 0;
  }

  /** Whether the address still has an invitation or a role. */
  async anyFor(email: string): Promise<boolean> {
    return (await this.db.query('SELECT id FROM email_grants WHERE email = ? LIMIT 1', [email])).length > 0;
  }

  /** Grants of a deleted workspace. */
  async dropWorkspace(workspaceId: string): Promise<string[]> {
    const rows = await this.db.query<{ email: string }>(
      'SELECT DISTINCT email FROM email_grants WHERE workspace_id = ?',
      [workspaceId],
    );
    await this.db.exec('DELETE FROM email_grants WHERE workspace_id = ?', [workspaceId]);
    return rows.map((r) => r.email);
  }

  /** Makes the `config` grants of `role` exactly `emails`; returns every address whose grant changed. */
  async syncConfig(role: TenantRole, emails: string[]): Promise<string[]> {
    const want = new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean));
    const have = await this.db.query<{ id: string; email: string }>(
      "SELECT id, email FROM email_grants WHERE source = 'config' AND tenant_role = ?",
      [role],
    );
    const changed: string[] = [];
    for (const h of have) {
      if (want.has(h.email)) want.delete(h.email);
      else {
        await this.delete(h.id);
        changed.push(h.email);
      }
    }
    for (const email of want) {
      await this.upsert({ email, tenantRole: role, source: 'config', invitedBy: 'config' });
      changed.push(email);
    }
    return changed;
  }
}

/* -------------------------------------------------------- Local accounts ---- */

/** IDs of local accounts in `users`: this prefix and the ID in `auth_users`. */
export const LOCAL_ACCOUNT_PREFIX = 'account:';
export const isLocalAccount = (userId: string) => userId.startsWith(LOCAL_ACCOUNT_PREFIX);
const authId = (userId: string) => userId.slice(LOCAL_ACCOUNT_PREFIX.length);

/** What an open link is stored under in `auth_verifications.value`, so a new one replaces it. */
export const inviteLinkValue = (email: string) => `invite:${email.trim().toLowerCase()}`;

/**
 * Reads and tidies the tables of better-auth for local accounts. Accounts, passwords and links are written through
 * better-auth only (`packages/auth/src/local.ts`). User IDs are those of `users` (`account:…`).
 */
export class LocalAccountRepo {
  constructor(private readonly db: SqlClient) {}

  async idByEmail(email: string): Promise<string | null> {
    const r = await this.db.query<{ id: string }>('SELECT id FROM auth_users WHERE email = ?', [
      email.trim().toLowerCase(),
    ]);
    return r[0] ? `${LOCAL_ACCOUNT_PREFIX}${r[0].id}` : null;
  }

  /** Whether this session still exists; a password change, a reset and a lock end it. */
  async sessionActive(userId: string, sessionId: string): Promise<boolean> {
    if (!isLocalAccount(userId)) return false;
    const rows = await this.db.query(
      'SELECT id FROM auth_sessions WHERE id = ? AND user_id = ? AND expires_at > ? LIMIT 1',
      [sessionId, authId(userId), now()],
    );
    return rows.length > 0;
  }

  async endSession(sessionId: string): Promise<void> {
    await this.db.exec('DELETE FROM auth_sessions WHERE id = ?', [sessionId]);
  }

  /** Ends every session of an account, or every one but `keep`. */
  async endSessions(userId: string, keep?: string): Promise<void> {
    if (!isLocalAccount(userId)) return;
    if (keep) await this.db.exec('DELETE FROM auth_sessions WHERE user_id = ? AND id <> ?', [authId(userId), keep]);
    else await this.db.exec('DELETE FROM auth_sessions WHERE user_id = ?', [authId(userId)]);
  }

  /** Deletes the open invitation link of an address. */
  async dropInviteLinks(email: string): Promise<void> {
    await this.db.exec('DELETE FROM auth_verifications WHERE value = ?', [inviteLinkValue(email)]);
  }

  /** Deletes the open reset links of an account. */
  async dropResetLinks(userId: string): Promise<void> {
    if (isLocalAccount(userId)) await this.db.exec('DELETE FROM auth_verifications WHERE value = ?', [authId(userId)]);
  }

  /** Expired sessions and links. */
  async cleanup(): Promise<number> {
    const t = now();
    return (
      (await this.db.exec('DELETE FROM auth_sessions WHERE expires_at < ?', [t])) +
      (await this.db.exec('DELETE FROM auth_verifications WHERE expires_at < ?', [t]))
    );
  }
}

/* ----------------------------------------------------------- Connectors ---- */

export type StoredConnector = Connector & { secretsEnc: string | null; webhookHash: string | null };

function toConnector(r: Record<string, unknown>): StoredConnector {
  return {
    id: r.id as string,
    name: r.name as string,
    type: r.type as Connector['type'],
    config: json(r.config, {}),
    hasSecrets: Boolean(r.secrets_enc),
    secretsEnc: (r.secrets_enc as string) ?? null,
    workspaceIds: json(r.workspace_ids, []),
    scheduleMinutes: Number(r.schedule_minutes),
    scheduleCron: (r.schedule_cron as string | null) ?? null,
    chunking: json(r.chunking, null),
    chunkingRules: json(r.chunking_rules, []),
    paused: bool(r.paused),
    color: (r.color as string | null) ?? null,
    keepCopy: bool(r.keep_copy),
    webhook: Boolean(r.webhook_hash),
    webhookHash: (r.webhook_hash as string | null) ?? null,
    publicOnly: bool(r.public_only),
    createdAt: isoOf(r.created_at)!,
  };
}

export class ConnectorRepo {
  constructor(private readonly db: SqlClient) {}

  async list(): Promise<StoredConnector[]> {
    return (await this.db.query<Record<string, unknown>>('SELECT * FROM connectors ORDER BY name')).map(toConnector);
  }

  async get(id: string) {
    const r = (await this.db.query<Record<string, unknown>>('SELECT * FROM connectors WHERE id = ?', [id]))[0];
    return r ? toConnector(r) : null;
  }

  async create(
    input: Omit<ConnectorInput, 'scheduleCron'> & { scheduleCron?: string | null; publicOnly?: boolean },
    secretsEnc: string | null,
    id: string = randomUUID(),
  ) {
    await this.db.exec(
      `INSERT INTO connectors (id, name, type, config, secrets_enc, workspace_ids, schedule_minutes, schedule_cron, chunking,
         chunking_rules, paused, color, keep_copy, public_only, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.name,
        input.type,
        input.config,
        secretsEnc,
        input.workspaceIds,
        input.scheduleMinutes,
        input.scheduleCron ?? null,
        input.chunking ?? null,
        input.chunkingRules ?? [],
        input.paused,
        input.color ?? null,
        input.keepCopy ?? false,
        input.publicOnly ?? false,
        now(),
      ],
    );
    return (await this.get(id))!;
  }

  /** Ensures a built-in connector (wiki, push API) exists for a workspace; its id is fixed. */
  async ensureBuiltin(id: string, type: 'wiki' | 'api' | 'upload', name: string, workspaceId: string) {
    const existing = await this.get(id);
    if (existing) return existing;
    await this.db.exec(
      upsertSql(
        this.db.dialect,
        'connectors',
        [
          'id',
          'name',
          'type',
          'config',
          'secrets_enc',
          'workspace_ids',
          'schedule_minutes',
          'chunking',
          'chunking_rules',
          'paused',
          'created_at',
        ],
        ['id'],
        [],
      ),
      [id, name, type, {}, null, [workspaceId], 0, null, [], true, now()],
    );
    return (await this.get(id))!;
  }

  async update(
    id: string,
    patch: Partial<Omit<ConnectorInput, 'confirmReadableByAll' | 'secrets'>> & { publicOnly?: boolean },
    secretsEnc?: string | null,
  ): Promise<boolean> {
    const sets: string[] = [];
    const params: unknown[] = [];
    const col: Record<string, string> = {
      name: 'name',
      config: 'config',
      workspaceIds: 'workspace_ids',
      scheduleMinutes: 'schedule_minutes',
      scheduleCron: 'schedule_cron',
      chunking: 'chunking',
      chunkingRules: 'chunking_rules',
      paused: 'paused',
      color: 'color',
      keepCopy: 'keep_copy',
      publicOnly: 'public_only',
    };
    for (const [k, c] of Object.entries(col)) {
      if (k in patch) {
        sets.push(`${c} = ?`);
        params.push((patch as Record<string, unknown>)[k]);
      }
    }
    if (secretsEnc !== undefined) {
      sets.push('secrets_enc = ?');
      params.push(secretsEnc);
    }
    if (!sets.length) return true;
    params.push(id);
    return (await this.db.exec(`UPDATE connectors SET ${sets.join(', ')} WHERE id = ?`, params)) > 0;
  }

  /** Sets or clears the SHA-256 of the source's webhook token. */
  async setWebhookHash(id: string, hash: string | null): Promise<boolean> {
    return (await this.db.exec('UPDATE connectors SET webhook_hash = ? WHERE id = ?', [hash, id])) > 0;
  }

  async delete(id: string): Promise<boolean> {
    return (await this.db.exec('DELETE FROM connectors WHERE id = ?', [id])) > 0;
  }
}

/* --------------------------------------------------------- Service keys ---- */

export interface ServiceKeyRow extends ServiceKey {
  hash: string;
}

function toKey(r: Record<string, unknown>): ServiceKeyRow {
  return {
    id: r.id as string,
    name: r.name as string,
    prefix: r.prefix as string,
    hash: r.hash as string,
    workspaceIds: json(r.workspace_ids, []),
    allWorkspaces: bool(r.all_workspaces),
    scopes: json<ServiceKeyScope[]>(r.scopes, []),
    expiresAt: isoOf(r.expires_at)!,
    createdAt: isoOf(r.created_at)!,
    createdBy: r.created_by as string,
    lastUsedAt: isoOf(r.last_used_at),
    revokedAt: isoOf(r.revoked_at),
  };
}

export class ServiceKeyRepo {
  constructor(private readonly db: SqlClient) {}

  async create(k: Omit<ServiceKeyRow, 'createdAt' | 'lastUsedAt' | 'revokedAt'>) {
    await this.db.exec(
      `INSERT INTO service_keys (id, name, prefix, hash, workspace_ids, all_workspaces, scopes, expires_at, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        k.id,
        k.name,
        k.prefix,
        k.hash,
        k.workspaceIds,
        k.allWorkspaces,
        k.scopes,
        new Date(k.expiresAt),
        now(),
        k.createdBy,
      ],
    );
  }

  async byHash(hash: string): Promise<ServiceKeyRow | null> {
    const r = (await this.db.query<Record<string, unknown>>('SELECT * FROM service_keys WHERE hash = ?', [hash]))[0];
    return r ? toKey(r) : null;
  }

  async get(id: string): Promise<ServiceKeyRow | null> {
    const r = (await this.db.query<Record<string, unknown>>('SELECT * FROM service_keys WHERE id = ?', [id]))[0];
    return r ? toKey(r) : null;
  }

  async list(): Promise<ServiceKeyRow[]> {
    return (await this.db.query<Record<string, unknown>>('SELECT * FROM service_keys ORDER BY created_at DESC')).map(
      toKey,
    );
  }

  async touch(id: string) {
    await this.db.exec('UPDATE service_keys SET last_used_at = ? WHERE id = ?', [now(), id]);
  }

  async revoke(id: string): Promise<boolean> {
    return (
      (await this.db.exec('UPDATE service_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [now(), id])) >
      0
    );
  }

  /**
   * A deleted workspace leaves the binding of every key; keys bound to nothing else are revoked (FR-IAM-15).
   * Keys for all workspaces are not affected.
   */
  async dropWorkspace(workspaceId: string): Promise<{ revoked: number }> {
    let revoked = 0;
    for (const k of await this.list()) {
      if (k.allWorkspaces || !k.workspaceIds.includes(workspaceId)) continue;
      const rest = k.workspaceIds.filter((w) => w !== workspaceId);
      await this.db.exec('UPDATE service_keys SET workspace_ids = ? WHERE id = ?', [rest, k.id]);
      if (!rest.length && !k.revokedAt) {
        await this.revoke(k.id);
        revoked++;
      }
    }
    return { revoked };
  }
}

/* --------------------------------------------------------- Personal keys ---- */

export interface PersonalKeyRow extends PersonalKey {
  userId: string;
  hash: string;
}

function toPersonalKey(r: Record<string, unknown>): PersonalKeyRow {
  return {
    id: r.id as string,
    userId: r.user_id as string,
    name: r.name as string,
    prefix: r.prefix as string,
    hash: r.hash as string,
    expiresAt: isoOf(r.expires_at)!,
    createdAt: isoOf(r.created_at)!,
    lastUsedAt: isoOf(r.last_used_at),
    revokedAt: isoOf(r.revoked_at),
  };
}

export class PersonalKeyRepo {
  constructor(private readonly db: SqlClient) {}

  async create(k: Pick<PersonalKeyRow, 'id' | 'userId' | 'name' | 'prefix' | 'hash' | 'expiresAt'>) {
    await this.db.exec(
      'INSERT INTO personal_keys (id, user_id, name, prefix, hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [k.id, k.userId, k.name, k.prefix, k.hash, new Date(k.expiresAt), now()],
    );
  }

  async byHash(hash: string): Promise<PersonalKeyRow | null> {
    const r = (await this.db.query<Record<string, unknown>>('SELECT * FROM personal_keys WHERE hash = ?', [hash]))[0];
    return r ? toPersonalKey(r) : null;
  }

  /** Keys of one person, newest first. */
  async listOf(userId: string): Promise<PersonalKeyRow[]> {
    return (
      await this.db.query<Record<string, unknown>>(
        'SELECT * FROM personal_keys WHERE user_id = ? ORDER BY created_at DESC',
        [userId],
      )
    ).map(toPersonalKey);
  }

  async touch(id: string) {
    await this.db.exec('UPDATE personal_keys SET last_used_at = ? WHERE id = ?', [now(), id]);
  }

  /** Revokes a key of this person; another person's key counts as not found. */
  async revoke(id: string, userId: string): Promise<boolean> {
    return (
      (await this.db.exec(
        'UPDATE personal_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
        [now(), id, userId],
      )) > 0
    );
  }
}

/* ------------------------------------------------------------------ Wiki ---- */

export interface WikiPageRow extends WikiPageSummary {
  etag: string;
  deletedAt: string | null;
  workspaceId: string;
}

export class WikiRepo {
  constructor(private readonly db: SqlClient) {}

  private space(r: Record<string, unknown>): WikiSpace {
    return {
      id: r.id as string,
      workspaceId: r.workspace_id as string,
      name: r.name as string,
      slug: r.slug as string,
      createdAt: isoOf(r.created_at)!,
    };
  }

  private page(r: Record<string, unknown>): WikiPageRow {
    return {
      id: r.id as string,
      spaceId: r.space_id as string,
      path: r.path as string,
      title: r.title as string,
      version: Number(r.version),
      updatedAt: isoOf(r.updated_at)!,
      updatedBy: r.updated_by as string,
      etag: r.etag as string,
      deletedAt: isoOf(r.deleted_at),
      workspaceId: r.workspace_id as string,
    };
  }

  async spaces(workspaceIds: string[]): Promise<WikiSpace[]> {
    if (!workspaceIds.length) return [];
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT * FROM wiki_spaces WHERE workspace_id IN (${workspaceIds.map(() => '?').join(',')}) ORDER BY name`,
      workspaceIds,
    );
    return rows.map((r) => this.space(r));
  }

  async getSpace(id: string): Promise<WikiSpace | null> {
    const r = (await this.db.query<Record<string, unknown>>('SELECT * FROM wiki_spaces WHERE id = ?', [id]))[0];
    return r ? this.space(r) : null;
  }

  async createSpace(s: { workspaceId: string; name: string; slug: string }): Promise<WikiSpace> {
    const id = randomUUID();
    const t = now();
    await this.db.exec('INSERT INTO wiki_spaces (id, workspace_id, name, slug, created_at) VALUES (?, ?, ?, ?, ?)', [
      id,
      s.workspaceId,
      s.name,
      s.slug,
      t,
    ]);
    return { id, ...s, createdAt: t.toISOString() };
  }

  async renameSpace(id: string, name: string): Promise<boolean> {
    return (await this.db.exec('UPDATE wiki_spaces SET name = ? WHERE id = ?', [name, id])) > 0;
  }

  async deleteSpace(id: string): Promise<string[]> {
    return this.db.tx(async (r) => {
      const pages = await r.query<{ id: string }>('SELECT id FROM wiki_pages WHERE space_id = ?', [id]);
      for (const p of pages) {
        await r.exec('DELETE FROM wiki_page_versions WHERE page_id = ?', [p.id]);
        await r.exec('DELETE FROM wiki_links WHERE from_page_id = ?', [p.id]);
      }
      await r.exec('DELETE FROM wiki_pages WHERE space_id = ?', [id]);
      await r.exec('DELETE FROM wiki_folders WHERE space_id = ?', [id]);
      await r.exec('DELETE FROM wiki_spaces WHERE id = ?', [id]);
      return pages.map((p) => p.id);
    });
  }

  async pages(spaceId: string, includeDeleted = false): Promise<WikiPageRow[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT p.*, s.workspace_id FROM wiki_pages p JOIN wiki_spaces s ON s.id = p.space_id
       WHERE p.space_id = ? ${includeDeleted ? '' : 'AND p.deleted_at IS NULL'} ORDER BY p.path`,
      [spaceId],
    );
    return rows.map((r) => this.page(r));
  }

  /** Folder paths of a space, sorted; parents of a folder are not necessarily listed. */
  async folders(spaceId: string): Promise<string[]> {
    const rows = await this.db.query<{ path: string }>(
      'SELECT path FROM wiki_folders WHERE space_id = ? ORDER BY path',
      [spaceId],
    );
    return rows.map((r) => r.path);
  }

  /** Adds folders that do not exist yet; returns those it added. */
  async addFolders(spaceId: string, paths: string[], by: string): Promise<string[]> {
    if (!paths.length) return [];
    const have = new Set(await this.folders(spaceId));
    const added: string[] = [];
    for (const path of new Set(paths)) {
      if (have.has(path)) continue;
      try {
        await this.db.exec('INSERT INTO wiki_folders (space_id, path, created_at, created_by) VALUES (?, ?, ?, ?)', [
          spaceId,
          path,
          now(),
          by,
        ]);
        added.push(path);
      } catch (e) {
        // Created concurrently: fine.
        if (!/duplicate|unique/i.test((e as Error).message)) throw e;
      }
    }
    return added;
  }

  /** Moves the folder `from` and every folder below it to `to`. */
  async moveFolders(spaceId: string, from: string, to: string, by: string) {
    await this.db.tx(async (r) => {
      const rows = await r.query<{ path: string }>('SELECT path FROM wiki_folders WHERE space_id = ?', [spaceId]);
      const moved = rows.map((x) => x.path).filter((x) => x === from || x.startsWith(`${from}/`));
      for (const path of moved)
        await r.exec('DELETE FROM wiki_folders WHERE space_id = ? AND path = ?', [spaceId, path]);
      const keep = new Set(rows.map((x) => x.path).filter((x) => !moved.includes(x)));
      for (const path of moved.map((x) => to + x.slice(from.length))) {
        if (keep.has(path)) continue;
        await r.exec('INSERT INTO wiki_folders (space_id, path, created_at, created_by) VALUES (?, ?, ?, ?)', [
          spaceId,
          path,
          now(),
          by,
        ]);
      }
    });
  }

  /** Removes the folder `path` and every folder below it. */
  async deleteFolders(spaceId: string, path: string) {
    await this.db.exec("DELETE FROM wiki_folders WHERE space_id = ? AND (path = ? OR path LIKE ? ESCAPE '!')", [
      spaceId,
      path,
      `${path.replace(/[!%_]/g, (m) => `!${m}`)}/%`,
    ]);
  }

  async getPage(id: string): Promise<WikiPageRow | null> {
    const r = (
      await this.db.query<Record<string, unknown>>(
        'SELECT p.*, s.workspace_id FROM wiki_pages p JOIN wiki_spaces s ON s.id = p.space_id WHERE p.id = ?',
        [id],
      )
    )[0];
    return r ? this.page(r) : null;
  }

  async pageByPath(spaceId: string, path: string): Promise<WikiPageRow | null> {
    const r = (
      await this.db.query<Record<string, unknown>>(
        'SELECT p.*, s.workspace_id FROM wiki_pages p JOIN wiki_spaces s ON s.id = p.space_id WHERE p.space_id = ? AND p.path = ?',
        [spaceId, path],
      )
    )[0];
    return r ? this.page(r) : null;
  }

  /**
   * Writes a new version. `expectEtag` implements If-Match (FR-WIK-09): a mismatch returns `conflict`, never a
   * silent overwrite. The check and the update run in one transaction with a row lock.
   */
  async writeVersion(p: {
    pageId: string | null;
    spaceId: string;
    path: string;
    title: string;
    author: string;
    s3Key: (version: number, pageId: string) => string;
    etag: string;
    expectEtag: string | null;
    deleted?: boolean;
  }): Promise<
    { ok: true; pageId: string; version: number } | { ok: false; reason: 'conflict' | 'exists' | 'not_found' }
  > {
    return this.db.tx(async (r) => {
      const t = now();
      if (!p.pageId) {
        const clash = await r.query<{ id: string; deleted_at: unknown }>(
          'SELECT id, deleted_at FROM wiki_pages WHERE space_id = ? AND path = ?',
          [p.spaceId, p.path],
        );
        if (clash[0] && !clash[0].deleted_at) return { ok: false, reason: 'exists' };
        if (clash[0]) p.pageId = clash[0].id;
      }
      if (p.pageId) {
        const cur = (
          await r.query<{ version: number; etag: string; deleted_at: unknown }>(
            `SELECT version, etag, deleted_at FROM wiki_pages WHERE id = ? FOR UPDATE`,
            [p.pageId],
          )
        )[0];
        if (!cur) return { ok: false, reason: 'not_found' };
        if (p.expectEtag !== null && p.expectEtag !== cur.etag) return { ok: false, reason: 'conflict' };
        const version = Number(cur.version) + 1;
        const key = p.s3Key(version, p.pageId);
        await r.exec(
          `UPDATE wiki_pages SET path = ?, title = ?, version = ?, etag = ?, updated_at = ?, updated_by = ?, deleted_at = ? WHERE id = ?`,
          [p.path, p.title, version, p.etag, t, p.author, p.deleted ? t : null, p.pageId],
        );
        await r.exec(
          `INSERT INTO wiki_page_versions (page_id, version, path, title, s3_key, author, created_at, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [p.pageId, version, p.path, p.title, key, p.author, t, Boolean(p.deleted)],
        );
        return { ok: true, pageId: p.pageId, version };
      }
      const id = randomUUID();
      const key = p.s3Key(1, id);
      await r.exec(
        `INSERT INTO wiki_pages (id, space_id, path, title, version, etag, updated_at, updated_by) VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
        [id, p.spaceId, p.path, p.title, p.etag, t, p.author],
      );
      await r.exec(
        `INSERT INTO wiki_page_versions (page_id, version, path, title, s3_key, author, created_at, deleted) VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
        [id, p.path, p.title, key, p.author, t, false],
      );
      return { ok: true, pageId: id, version: 1 };
    });
  }

  async versions(pageId: string) {
    const rows = await this.db.query<Record<string, unknown>>(
      'SELECT * FROM wiki_page_versions WHERE page_id = ? ORDER BY version DESC',
      [pageId],
    );
    return rows.map((r) => ({
      version: Number(r.version),
      path: r.path as string,
      title: r.title as string,
      s3Key: r.s3_key as string,
      author: r.author as string,
      createdAt: isoOf(r.created_at)!,
      deleted: bool(r.deleted),
    }));
  }

  async currentKey(pageId: string): Promise<string | null> {
    const r = (
      await this.db.query<{ s3_key: string }>(
        'SELECT v.s3_key FROM wiki_page_versions v JOIN wiki_pages p ON p.id = v.page_id AND p.version = v.version WHERE p.id = ?',
        [pageId],
      )
    )[0];
    return r?.s3_key ?? null;
  }

  /** Stores the outgoing [[links]] of a page and resolves targets to pages of the same space. */
  async setLinks(pageId: string, spaceId: string, targets: string[]) {
    await this.db.tx(async (r) => {
      await r.exec('DELETE FROM wiki_links WHERE from_page_id = ?', [pageId]);
      for (const target of new Set(targets)) {
        const hit = (
          await r.query<{ id: string }>(
            'SELECT id FROM wiki_pages WHERE space_id = ? AND deleted_at IS NULL AND (path = ? OR title = ?)',
            [spaceId, target, target],
          )
        )[0];
        await r.exec('INSERT INTO wiki_links (from_page_id, target, to_page_id) VALUES (?, ?, ?)', [
          pageId,
          target.slice(0, 500),
          hit?.id ?? null,
        ]);
      }
    });
  }

  async backlinks(pageId: string) {
    return this.db.query<{ id: string; path: string; title: string }>(
      `SELECT p.id, p.path, p.title FROM wiki_links l JOIN wiki_pages p ON p.id = l.from_page_id
       WHERE l.to_page_id = ? AND p.deleted_at IS NULL ORDER BY p.path`,
      [pageId],
    );
  }
}

/* ------------------------------------------------------- Chats & drafts ---- */

/** An answer as the analytics read it; who asked is deliberately not part of it. */
export interface AnalyticsRow {
  id: string;
  workspaceId: string | null;
  askedAt: string;
  question: string;
  answer: string;
  citations: Citation[];
  notFound: boolean;
  category: string | null;
  feedback: { rating: 'up' | 'down'; comment: string | null } | null;
}

export interface AnalyticsSummary {
  answers: number;
  up: number;
  down: number;
  notFound: number;
  uncategorized: number;
  categories: { name: string; count: number }[];
}

const feedbackOf = (r: Record<string, unknown>): { rating: 'up' | 'down'; comment: string | null } | null =>
  r.rating === 'up' || r.rating === 'down'
    ? { rating: r.rating, comment: (r.feedback_comment as string | null) ?? null }
    : null;

export class ChatRepo {
  constructor(private readonly db: SqlClient) {}

  /**
   * `q` finds chats by title or by any message, case-insensitive; `%` and `_` in `q` are literal. `workspaceId`
   * limits the list to chats started in that workspace.
   */
  async list(userId: string, q?: string, workspaceId?: string): Promise<ChatSummary[]> {
    const like = q ? `%${q.toLowerCase().replace(/[!%_]/g, (m) => `!${m}`)}%` : '';
    const where = ['user_id = ?'];
    const args: unknown[] = [userId];
    if (workspaceId) {
      where.push('workspace_id = ?');
      args.push(workspaceId);
    }
    if (q) {
      where.push(`(LOWER(title) LIKE ? ESCAPE '!'
             OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.chat_id = chats.id AND LOWER(m.content) LIKE ? ESCAPE '!'))`);
      args.push(like, like);
    }
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT * FROM chats WHERE ${where.join(' AND ')} ORDER BY pinned DESC, updated_at DESC LIMIT 200`,
      args,
    );
    // Knowledge bases chosen in the chats' questions, so the sidebar can file each chat under them.
    const kbs = new Map<string, Set<string>>();
    if (rows.length) {
      const ids = rows.map((r) => r.id as string);
      const msgs = await this.db.query<Record<string, unknown>>(
        `SELECT chat_id, kb_ids FROM chat_messages WHERE kb_ids IS NOT NULL AND chat_id IN (${ids.map(() => '?').join(', ')})`,
        ids,
      );
      for (const m of msgs) {
        const set = kbs.get(m.chat_id as string) ?? new Set<string>();
        for (const k of json<string[]>(m.kb_ids, [])) if (typeof k === 'string') set.add(k);
        kbs.set(m.chat_id as string, set);
      }
    }
    return rows.map((r) => ({
      id: r.id as string,
      title: r.title as string,
      pinned: bool(r.pinned),
      updatedAt: isoOf(r.updated_at)!,
      workspaceId: (r.workspace_id as string | null) ?? null,
      kbIds: [...(kbs.get(r.id as string) ?? [])],
    }));
  }

  async get(id: string, userId: string) {
    const r = (
      await this.db.query<Record<string, unknown>>('SELECT * FROM chats WHERE id = ? AND user_id = ?', [id, userId])
    )[0];
    return r
      ? {
          id: r.id as string,
          title: r.title as string,
          pinned: bool(r.pinned),
          workspaceId: (r.workspace_id as string | null) ?? null,
          model: (r.model as string | null) ?? null,
        }
      : null;
  }

  /** Remembers the model last used in the chat. */
  async setModel(id: string, model: string | null) {
    await this.db.exec('UPDATE chats SET model = ? WHERE id = ?', [model, id]);
  }

  async create(userId: string, title: string, workspaceId: string | null = null): Promise<string> {
    const id = randomUUID();
    const t = now();
    await this.db.exec(
      'INSERT INTO chats (id, user_id, title, pinned, created_at, updated_at, workspace_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, userId, title.slice(0, 300), false, t, t, workspaceId],
    );
    return id;
  }

  async update(id: string, userId: string, patch: { title?: string; pinned?: boolean }) {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.title !== undefined) {
      sets.push('title = ?');
      params.push(patch.title.slice(0, 300));
    }
    if (patch.pinned !== undefined) {
      sets.push('pinned = ?');
      params.push(patch.pinned);
    }
    if (!sets.length) return false;
    params.push(id, userId);
    return (await this.db.exec(`UPDATE chats SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, params)) > 0;
  }

  async delete(id: string, userId: string) {
    return this.db.tx(async (r) => {
      const n = await r.exec('DELETE FROM chats WHERE id = ? AND user_id = ?', [id, userId]);
      if (n) await r.exec('DELETE FROM chat_messages WHERE chat_id = ?', [id]);
      return n > 0;
    });
  }

  async messages(chatId: string): Promise<ChatMessage[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      'SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY created_at, id',
      [chatId],
    );
    return rows.map((r) => ({
      id: r.id as string,
      role: r.role as ChatMessage['role'],
      content: r.content as string,
      citations: json<Citation[]>(r.citations, []),
      createdAt: isoOf(r.created_at)!,
      feedback: feedbackOf(r),
      model: (r.model as string | null) ?? null,
      searches: json<ChatMessage['searches']>(r.searches, []),
    }));
  }

  /**
   * Rates an answer of the person's own chat; `rating: null` removes the rating. False when the chat is not theirs
   * or the message is not an answer in it.
   */
  async setFeedback(
    chatId: string,
    userId: string,
    messageId: string,
    rating: 'up' | 'down' | null,
    comment: string | null,
  ) {
    if (!(await this.get(chatId, userId))) return false;
    const n = await this.db.exec(
      "UPDATE chat_messages SET rating = ?, feedback_comment = ?, rated_at = ? WHERE id = ? AND chat_id = ? AND role = 'assistant'",
      [rating, rating ? (comment?.slice(0, 1000) ?? null) : null, rating ? now() : null, messageId, chatId],
    );
    return n > 0;
  }

  /**
   * Answers for the analytics, newest first, each with the question asked right before it. Never returns who asked.
   * `workspaceIds: null` = every chat, also the old ones without a workspace.
   */
  async answers(opts: {
    workspaceIds: string[] | null;
    from?: Date;
    to?: Date;
    rating?: 'up' | 'down' | 'none';
    notFoundOnly?: boolean;
    /** A category name; `''` = not categorized yet. */
    category?: string;
    /** Only answers asked with this knowledge base chosen. */
    kbId?: string;
    q?: string;
    limit: number;
    offset: number;
  }): Promise<{ items: AnalyticsRow[]; total: number; summary: AnalyticsSummary }> {
    const where = ["m.role = 'assistant'", 'm.analytics = ?'];
    const args: unknown[] = [true];
    if (opts.kbId) {
      where.push(`${this.db.dialect === 'pg' ? 'm.kb_ids::text' : 'CAST(m.kb_ids AS CHAR)'} LIKE ?`);
      args.push(`%"${opts.kbId}"%`);
    }
    if (opts.workspaceIds) {
      if (!opts.workspaceIds.length)
        return {
          items: [],
          total: 0,
          summary: { answers: 0, up: 0, down: 0, notFound: 0, uncategorized: 0, categories: [] },
        };
      where.push(`c.workspace_id IN (${opts.workspaceIds.map(() => '?').join(', ')})`);
      args.push(...opts.workspaceIds);
    }
    if (opts.from) {
      where.push('m.created_at >= ?');
      args.push(opts.from);
    }
    if (opts.to) {
      where.push('m.created_at < ?');
      args.push(opts.to);
    }
    if (opts.rating === 'none') where.push('m.rating IS NULL');
    else if (opts.rating) {
      where.push('m.rating = ?');
      args.push(opts.rating);
    }
    if (opts.notFoundOnly) {
      where.push('m.not_found = ?');
      args.push(true);
    }
    if (opts.q) {
      const like = `%${opts.q.toLowerCase().replace(/[!%_]/g, (x) => `!${x}`)}%`;
      where.push(`(LOWER(m.content) LIKE ? ESCAPE '!' OR EXISTS (SELECT 1 FROM chat_messages u WHERE u.chat_id = m.chat_id
        AND u.role = 'user' AND u.created_at <= m.created_at AND LOWER(u.content) LIKE ? ESCAPE '!'))`);
      args.push(like, like);
    }
    // Counts per category ignore the category filter, so every category stays visible while one is chosen.
    const perCategory = await this.db.query<{ category: string | null; n: unknown }>(
      `SELECT m.category AS category, count(*) AS n FROM chat_messages m JOIN chats c ON c.id = m.chat_id
       WHERE ${where.join(' AND ')} GROUP BY m.category`,
      [...args],
    );
    if (opts.category === '') where.push('m.category IS NULL');
    else if (opts.category) {
      where.push('m.category = ?');
      args.push(opts.category);
    }
    const from = `FROM chat_messages m JOIN chats c ON c.id = m.chat_id WHERE ${where.join(' AND ')}`;
    const sums =
      (
        await this.db.query<Record<string, unknown>>(
          `SELECT count(*) AS answers,
           SUM(CASE WHEN m.rating = 'up' THEN 1 ELSE 0 END) AS up,
           SUM(CASE WHEN m.rating = 'down' THEN 1 ELSE 0 END) AS down,
           SUM(CASE WHEN m.not_found = ? THEN 1 ELSE 0 END) AS not_found
         ${from}`,
          [true, ...args],
        )
      )[0] ?? {};
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT m.id, m.content, m.citations, m.created_at, m.rating, m.feedback_comment, m.category, m.not_found, c.workspace_id,
         (SELECT u.content FROM chat_messages u WHERE u.chat_id = m.chat_id AND u.role = 'user' AND u.created_at <= m.created_at
           ORDER BY u.created_at DESC LIMIT 1) AS question
       ${from} ORDER BY m.created_at DESC LIMIT ? OFFSET ?`,
      [...args, opts.limit, opts.offset],
    );
    const num = (v: unknown) => Number(v ?? 0);
    return {
      total: num(sums.answers),
      summary: {
        answers: num(sums.answers),
        up: num(sums.up),
        down: num(sums.down),
        notFound: num(sums.not_found),
        uncategorized: num(perCategory.find((r) => r.category === null)?.n),
        categories: perCategory
          .filter((r): r is { category: string; n: unknown } => r.category !== null)
          .map((r) => ({ name: r.category, count: num(r.n) }))
          .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      },
      items: rows.map((r) => ({
        id: r.id as string,
        workspaceId: (r.workspace_id as string | null) ?? null,
        askedAt: isoOf(r.created_at)!,
        question: (r.question as string | null) ?? '',
        answer: r.content as string,
        citations: json<Citation[]>(r.citations, []),
        notFound: Boolean(r.not_found),
        category: (r.category as string | null) ?? null,
        feedback: feedbackOf(r),
      })),
    };
  }

  /** Answers without a category (newest first), each with the question before it; for the categorizer. */
  async uncategorized(workspaceIds: string[] | null, limit: number): Promise<{ id: string; question: string }[]> {
    if (workspaceIds && !workspaceIds.length) return [];
    const ws = workspaceIds ? ` AND c.workspace_id IN (${workspaceIds.map(() => '?').join(', ')})` : '';
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT m.id,
         (SELECT u.content FROM chat_messages u WHERE u.chat_id = m.chat_id AND u.role = 'user' AND u.created_at <= m.created_at
           ORDER BY u.created_at DESC LIMIT 1) AS question
       FROM chat_messages m JOIN chats c ON c.id = m.chat_id
       WHERE m.role = 'assistant' AND m.analytics = ? AND m.category IS NULL${ws} ORDER BY m.created_at DESC LIMIT ?`,
      [true, ...(workspaceIds ?? []), limit],
    );
    return rows.map((r) => ({ id: r.id as string, question: (r.question as string | null) ?? '' }));
  }

  async setCategory(messageId: string, category: string | null) {
    await this.db.exec('UPDATE chat_messages SET category = ? WHERE id = ?', [
      category?.slice(0, 100) ?? null,
      messageId,
    ]);
  }

  /** Clears the categories of the answers in these workspaces (null = all), so they are sorted again. */
  async clearCategories(workspaceIds: string[] | null) {
    if (workspaceIds && !workspaceIds.length) return;
    const ws = workspaceIds
      ? ` AND chat_id IN (SELECT id FROM chats WHERE workspace_id IN (${workspaceIds.map(() => '?').join(', ')}))`
      : '';
    await this.db.exec(`UPDATE chat_messages SET category = NULL WHERE role = 'assistant'${ws}`, workspaceIds ?? []);
  }

  /** `analytics`: the answer counts for the analytics (switched on when it was asked); `kbIds`: the chosen knowledge bases. */
  async addMessage(
    chatId: string,
    role: 'user' | 'assistant',
    content: string,
    citations: Citation[] = [],
    meta: {
      analytics?: boolean;
      kbIds?: string[];
      model?: string | null;
      /** Answers: no search found anything (the fixed answer). */
      notFound?: boolean;
      searches?: ChatMessage['searches'];
    } = {},
  ) {
    const id = randomUUID();
    const t = now();
    const answer = role === 'assistant';
    await this.db.exec(
      `INSERT INTO chat_messages (id, chat_id, role, content, citations, created_at, analytics, kb_ids, model, not_found, searches)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        chatId,
        role,
        content,
        citations,
        t,
        Boolean(meta.analytics),
        meta.kbIds?.length ? meta.kbIds : null,
        meta.model ?? null,
        answer ? Boolean(meta.notFound) : null,
        answer && meta.searches?.length ? meta.searches : null,
      ],
    );
    await this.db.exec('UPDATE chats SET updated_at = ? WHERE id = ?', [t, chatId]);
    return id;
  }

  /** Deletes chats older than the retention (NFR-07, Q9 open: default from settings). */
  async deleteOlderThan(cutoff: Date): Promise<number> {
    const old = await this.db.query<{ id: string }>('SELECT id FROM chats WHERE updated_at < ?', [cutoff]);
    for (const c of old) {
      await this.db.exec('DELETE FROM chat_messages WHERE chat_id = ?', [c.id]);
      await this.db.exec('DELETE FROM chats WHERE id = ?', [c.id]);
    }
    return old.length;
  }
}

export interface DraftRow {
  id: string;
  userId: string;
  chatId: string | null;
  title: string;
  version: number;
  wikiPageId: string | null;
  adoptedVersion: number | null;
  updatedAt: string;
  expiresAt: string;
  /** Workspace chosen in the top bar when the draft was made; null = all workspaces. */
  workspaceId: string | null;
}

/** Drafts live 30 days after their last change (FR-DOC-05, Q22). */
export const DRAFT_DAYS = 30;

export class DraftRepo {
  constructor(private readonly db: SqlClient) {}

  private map(r: Record<string, unknown>): DraftRow {
    return {
      id: r.id as string,
      userId: r.user_id as string,
      chatId: (r.chat_id as string) ?? null,
      title: r.title as string,
      version: Number(r.version),
      wikiPageId: (r.wiki_page_id as string) ?? null,
      adoptedVersion: r.adopted_version == null ? null : Number(r.adopted_version),
      updatedAt: isoOf(r.updated_at)!,
      expiresAt: isoOf(r.expires_at)!,
      workspaceId: (r.workspace_id as string | null) ?? null,
    };
  }

  /** `workspaceId` limits the list to drafts made in that workspace. */
  async list(userId: string, workspaceId?: string): Promise<DraftRow[]> {
    return (
      await this.db.query<Record<string, unknown>>(
        `SELECT * FROM drafts WHERE user_id = ?${workspaceId ? ' AND workspace_id = ?' : ''} ORDER BY updated_at DESC`,
        workspaceId ? [userId, workspaceId] : [userId],
      )
    ).map((r) => this.map(r));
  }

  async get(id: string, userId: string): Promise<DraftRow | null> {
    const r = (
      await this.db.query<Record<string, unknown>>('SELECT * FROM drafts WHERE id = ? AND user_id = ?', [id, userId])
    )[0];
    return r ? this.map(r) : null;
  }

  /** Adds a version (new draft when `id` is null); the S3 key is decided by the caller. */
  async addVersion(p: {
    id: string | null;
    userId: string;
    chatId: string | null;
    workspaceId?: string | null;
    title: string;
    s3Key: (id: string, v: number) => string;
  }) {
    return this.db.tx(async (r) => {
      const t = now();
      const expires = new Date(t.getTime() + DRAFT_DAYS * 86400_000);
      let id = p.id;
      let version = 1;
      if (id) {
        const cur = (
          await r.query<{ version: number }>('SELECT version FROM drafts WHERE id = ? AND user_id = ? FOR UPDATE', [
            id,
            p.userId,
          ])
        )[0];
        if (!cur) return null;
        version = Number(cur.version) + 1;
        await r.exec('UPDATE drafts SET title = ?, version = ?, updated_at = ?, expires_at = ? WHERE id = ?', [
          p.title,
          version,
          t,
          expires,
          id,
        ]);
      } else {
        id = randomUUID();
        await r.exec(
          'INSERT INTO drafts (id, user_id, chat_id, title, version, updated_at, expires_at, workspace_id) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
          [id, p.userId, p.chatId, p.title, t, expires, p.workspaceId ?? null],
        );
      }
      const key = p.s3Key(id, version);
      await r.exec('INSERT INTO draft_versions (draft_id, version, s3_key, created_at) VALUES (?, ?, ?, ?)', [
        id,
        version,
        key,
        t,
      ]);
      return { id, version, key };
    });
  }

  async versionKey(id: string, version: number): Promise<string | null> {
    const r = (
      await this.db.query<{ s3_key: string }>('SELECT s3_key FROM draft_versions WHERE draft_id = ? AND version = ?', [
        id,
        version,
      ])
    )[0];
    return r?.s3_key ?? null;
  }

  async versions(id: string) {
    return (
      await this.db.query<{ version: number; created_at: unknown }>(
        'SELECT version, created_at FROM draft_versions WHERE draft_id = ? ORDER BY version DESC',
        [id],
      )
    ).map((r) => ({ version: Number(r.version), createdAt: isoOf(r.created_at)! }));
  }

  async markAdopted(id: string, wikiPageId: string, version: number) {
    await this.db.exec('UPDATE drafts SET wiki_page_id = ?, adopted_version = ? WHERE id = ?', [
      wikiPageId,
      version,
      id,
    ]);
  }

  async delete(id: string, userId: string): Promise<string[]> {
    return this.db.tx(async (r) => {
      const keys = (
        await r.query<{ s3_key: string }>('SELECT s3_key FROM draft_versions WHERE draft_id = ?', [id])
      ).map((x) => x.s3_key);
      const n = await r.exec('DELETE FROM drafts WHERE id = ? AND user_id = ?', [id, userId]);
      if (!n) return [];
      await r.exec('DELETE FROM draft_versions WHERE draft_id = ?', [id]);
      return keys;
    });
  }

  /** Expired drafts with their S3 keys, for the retention job. */
  async expired(at: Date): Promise<{ id: string; userId: string }[]> {
    return (
      await this.db.query<{ id: string; user_id: string }>('SELECT id, user_id FROM drafts WHERE expires_at < ?', [at])
    ).map((r) => ({
      id: r.id,
      userId: r.user_id,
    }));
  }
}

/* ------------------------------------------------ Preferences, settings ---- */

export class KeyValueRepo {
  constructor(
    private readonly db: SqlClient,
    private readonly table: 'preferences' | 'settings',
  ) {}

  private get keyCol() {
    return this.table === 'preferences' ? 'user_id' : 'name';
  }
  private get valCol() {
    return this.table === 'preferences' ? 'data' : 'value';
  }

  async get<T>(key: string, fallback: T): Promise<T> {
    const r = (
      await this.db.query<Record<string, unknown>>(
        `SELECT ${this.valCol} AS v FROM ${this.table} WHERE ${this.keyCol} = ?`,
        [key],
      )
    )[0];
    return r ? json<T>(r.v, fallback) : fallback;
  }

  async set(key: string, value: unknown) {
    await this.db.exec(
      upsertSql(this.db.dialect, this.table, [this.keyCol, this.valCol], [this.keyCol], [this.valCol]),
      [key, value],
    );
  }
}

/* ----------------------------------------------------------------- Audit ---- */

export class AuditRepo {
  constructor(private readonly db: SqlClient) {}

  async add(e: Omit<AuditEntry, 'id' | 'at'>) {
    await this.db.exec(
      'INSERT INTO audit_log (at, actor, actor_type, action, target, details) VALUES (?, ?, ?, ?, ?, ?)',
      [now(), e.actor.slice(0, 191), e.actorType, e.action.slice(0, 100), e.target?.slice(0, 500) ?? null, e.details],
    );
  }

  async list(opts: { limit?: number; actor?: string; action?: string } = {}): Promise<AuditEntry[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.actor) {
      where.push('actor = ?');
      params.push(opts.actor);
    }
    if (opts.action) {
      where.push('action LIKE ?');
      params.push(`${opts.action}%`);
    }
    params.push(Math.min(opts.limit ?? 200, 1000));
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT * FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
      params,
    );
    return rows.map((r) => ({
      id: String(r.id),
      at: isoOf(r.at)!,
      actor: r.actor as string,
      actorType: r.actor_type as AuditEntry['actorType'],
      action: r.action as string,
      target: (r.target as string) ?? null,
      details: json(r.details, {}),
    }));
  }
}

/* --------------------------------------------------------- Auth handoff ---- */

/** Short-lived handoff between the OIDC callback and the session start; works across instances (in the DB). */
export class HandoffRepo {
  constructor(private readonly db: SqlClient) {}

  async put(id: string, data: unknown, seconds: number) {
    await this.db.exec('DELETE FROM auth_handoff WHERE expires_at < ?', [now()]);
    await this.db.exec(
      upsertSql(this.db.dialect, 'auth_handoff', ['id', 'data', 'expires_at'], ['id'], ['data', 'expires_at']),
      [id, data, new Date(Date.now() + seconds * 1000)],
    );
  }

  async take<T>(id: string): Promise<T | null> {
    return this.db.tx(async (r: SqlRunner) => {
      const row = (
        await r.query<{ data: unknown; expires_at: unknown }>(
          'SELECT data, expires_at FROM auth_handoff WHERE id = ?',
          [id],
        )
      )[0];
      await r.exec('DELETE FROM auth_handoff WHERE id = ?', [id]);
      if (!row || new Date(row.expires_at as string) < now()) return null;
      return json<T>(row.data, null as T);
    });
  }
}

/* -------------------------------------------------------------- Taxonomy ---- */
