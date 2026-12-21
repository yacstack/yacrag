import { randomUUID } from 'node:crypto';
import {
  canCreateWorkspaces,
  createAccountProvisioner,
  createServiceKey,
  isSuperAdmin,
  isTenantAdmin,
  isWorkspaceAdmin,
  type AccountProvisioner,
  type Principal,
} from '@yacrag/auth';
import {
  assertPublicUrl,
  buildConnector,
  isPushCapable,
  normalizeDomain,
  resolveS3Source,
  type DomainRules,
  type PlatformS3,
  type S3SourceConfig,
} from '@yacrag/connectors';
import { decryptSecret, encryptSecret, listLlmModels, log } from '@yacrag/core';
import { isLocalAccount, type EmailGrantRow, type StoredConnector } from '@yacrag/db-app';
import { QUEUES, type CleanupJob, type SyncJob } from '@yacrag/db-rag';
import {
  BUILTIN_SOURCE_TYPES,
  DEFAULT_DOCUMENT_TYPE_LABELS,
  DEFAULT_SCHEDULE_TIMEZONE,
  HYBRID_DEFAULTS,
  KEEP_COPY_TYPES,
  PROMPT_DEFAULTS,
  promptsWithDefaults,
  type Prompts,
  isExperimentalSourceType,
  parseConnectorConfig,
  WEB_DEFAULT_DEPTH,
  WEB_DEFAULT_MAX_PAGES,
  WEB_MAX_PAGES,
  WEB_UNSET_MAX_PAGES,
  SCHEDULE_ONCE,
  WEB_MIN_SCHEDULE_MINUTES,
  cronProblem,
  DEFAULT_API_LOCALE,
  type AccountKind,
  type ApiLocale,
  type Connector,
  type ConnectorCreate,
  type ConnectorInput,
  type DocumentTypeLabels,
  type GroupMappingInput,
  type Invite,
  type InviteInput,
  type InviteResult,
  type MailState,
  type ResetLinkResult,
  type RoleGrantInput,
  type ServiceKey,
  type ServiceKeyCreated,
  type ServiceKeyInput,
  type WorkspaceCreateInput,
  type WorkspaceInput,
} from '@yacrag/shared';
import { ServiceError, badRequest, forbidden, notFound } from './errors.ts';
import { missingSourceTypes } from './extensions.ts';
import { newWebhookToken, queuePush, sourceHookUrl } from './hooks.ts';
import { ensureDefaultKbs } from './knowledge-bases.ts';
import { LocalAccountService } from './local-accounts.ts';
import { testMail } from './mail-texts.ts';
import type { Runtime } from './runtime.ts';

/**
 * Administration (FR-ADM, FR-IAM): workspaces, group mapping, connectors, service keys, settings, re-tagging, audit.
 * Service keys never administer anything (`user_required`).
 */
function human(p: Principal) {
  if (p.kind === 'service_key') throw forbidden('user_required', 'Nur für angemeldete Personen');
}
function tenantAdmin(p: Principal) {
  human(p);
  if (!isTenantAdmin(p)) throw forbidden();
}
function superadmin(p: Principal) {
  human(p);
  if (!isSuperAdmin(p)) throw forbidden();
}
type GrantableRole = RoleGrantInput['role'];

/** Secrets and the webhook hash never leave the server; `hasSecrets` and `webhook` say whether they are set. */
const publicConnector = (c: StoredConnector): Connector => {
  const { secretsEnc, webhookHash, ...rest } = c;
  return { ...rest, hasSecrets: Boolean(secretsEnc), webhook: Boolean(webhookHash) };
};

const isBuiltin = (type: string) => (BUILTIN_SOURCE_TYPES as readonly string[]).includes(type);

function keepCopyAllowed(type: string) {
  if (!(KEEP_COPY_TYPES as readonly string[]).includes(type))
    throw badRequest(`Quellen vom Typ ${type} liegen schon im Plattformspeicher (keepCopy)`);
}

/** The platform's own S3 access, offered to S3 sources with `platformCredentials`. */
export const platformS3 = (c: Runtime['c']): PlatformS3 => ({
  endpoint: c.S3_ENDPOINT,
  region: c.S3_REGION,
  forcePathStyle: c.S3_FORCE_PATH_STYLE,
  bucket: c.S3_BUCKET,
  accessKeyId: c.S3_ACCESS_KEY,
  secretAccessKey: c.S3_SECRET_KEY,
});

/** Sources whose changes can be pushed (Graph change notifications). */
/**
 * Website sources: a new one gets the default depth (crawl) and number of documents. More than WEB_MAX_PAGES
 * documents only for super admins; a higher number one of them stored may stay when someone else edits the source.
 */
function webLimits(
  p: Principal,
  config: Record<string, unknown>,
  cur?: Record<string, unknown>,
): Record<string, unknown> {
  const next = cur
    ? config
    : {
        ...config,
        ...(config.mode !== 'sitemap' && config.depth === undefined ? { depth: WEB_DEFAULT_DEPTH } : {}),
        maxPages: config.maxPages ?? WEB_DEFAULT_MAX_PAGES,
      };
  const pages = (c: Record<string, unknown>) => (typeof c.maxPages === 'number' ? c.maxPages : WEB_UNSET_MAX_PAGES);
  if (!isSuperAdmin(p) && pages(next) > WEB_MAX_PAGES && (!cur || pages(next) > pages(cur)))
    throw badRequest(`Höchstens ${WEB_MAX_PAGES} Dokumente je Website-Quelle; mehr legt nur ein Super-Admin fest`);
  return next;
}

/** Website sources fetch once or at most hourly, by interval or cron. */
function webSchedule(minutes: number, cron: string | null | undefined) {
  if (cron) {
    const problem = cronProblem(cron, undefined, WEB_MIN_SCHEDULE_MINUTES);
    if (problem) throw badRequest(`Website-Quelle: ${problem}`);
  } else if (minutes !== SCHEDULE_ONCE && minutes < WEB_MIN_SCHEDULE_MINUTES)
    throw badRequest('Website-Quellen laufen einmalig oder höchstens stündlich');
}

const wantsPush = (c: { type: string; config: unknown }) =>
  c.type === 'sharepoint' && Boolean((c.config as { push?: boolean }).push);

/** JSON with sorted keys, to compare configs regardless of key order. */
const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );

/**
 * Config keys that only filter or present what the connection already reaches. A change of any other key (URL,
 * host, bucket, prefix, site, branch, courses …) points the stored credentials at something new.
 */
const PRESENTATION_KEYS = new Set([
  'include',
  'exclude',
  'followOnly',
  'uriBase',
  'webBase',
  'obsidian',
  'mode',
  'depth',
  'maxPages',
  'delayMs',
  'files',
  'pages',
  'forums',
  'push',
]);

/** Whether a config change touches more than filters and presentation (see `PRESENTATION_KEYS`). */
export function targetChanged(before: unknown, after: unknown): boolean {
  const a = (before ?? {}) as Record<string, unknown>;
  const b = (after ?? {}) as Record<string, unknown>;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].some((k) => !PRESENTATION_KEYS.has(k) && stable(a[k]) !== stable(b[k]));
}

const keyView = (k: ServiceKey & { hash?: string }): ServiceKey => {
  const { hash: _h, ...rest } = k;
  return rest;
};

export const SETTINGS_DEFAULTS = {
  documentTypes: ['Richtlinie', 'Prozess', 'Anleitung', 'Protokoll', 'Vertrag', 'Präsentation', 'Bericht', 'Sonstiges'],
  /** Labels of the document types per UI language, display only (FR-TAX-08); missing = the stored name. */
  documentTypeLabels: DEFAULT_DOCUMENT_TYPE_LABELS as DocumentTypeLabels,
  chunking: null as null | Record<string, unknown>,
  metatagBlocklist: [] as string[],
  chatRetentionDays: 30,
  /** Analytics of chat questions for the whole instance; off by default. Workspaces and knowledge bases switch it on for themselves. */
  analyticsEnabled: false,
  /** Categories the language model sorts chat questions into for the analytics. */
  analyticsCategories: [
    'Richtlinien & Regeln',
    'Prozesse & Abläufe',
    'IT & Technik',
    'Personal',
    'Produkte & Kunden',
    'Sonstiges',
  ],
  /** Display name of the instance (login, sidebar, MCP server name); null = `INSTANCE_NAME`. Super admin only. */
  instanceName: null as string | null,
  /** Domains sources of workspace admins may use; empty = every public domain. Super admin only. */
  sourceDomainAllow: [] as string[],
  /** Domains sources of workspace admins may never use. Super admin only. */
  sourceDomainDeny: [] as string[],
  /** Source types switched off for the whole instance: no new sources, no syncs. Super admin only. */
  sourceTypesDisabled: [] as string[],
  /** Time zone in which cron schedules of sources run (IANA name). */
  scheduleTimezone: DEFAULT_SCHEDULE_TIMEZONE as string,
  /** Weights and limits of the hybrid search (RRF over vector and BM25 lists); search, chat, research and MCP. */
  hybridSearch: HYBRID_DEFAULTS,
  /** Models of the LLM provider people may choose in the chat besides the default; null = every chat model of the provider. */
  chatModels: null as string[] | null,
  /** Model a new chat starts with; null = `LLM_MODEL`. */
  defaultChatModel: null as string | null,
  /** System prompt of every chat; empty = none. Workspace instructions are appended. */
  chatSystemPrompt: '',
  /** Instructions to the language model for keywords, summary, document type, categories, OCR, research and the search tool; empty = default. */
  prompts: { ...PROMPT_DEFAULTS } as Prompts,
  /** Look of the interface: primary and link colours (light, dark), font, corners. */
  appearance: {
    accentLight: null as string | null,
    accentDark: null as string | null,
    linkLight: null as string | null,
    linkDark: null as string | null,
    font: 'standard' as string,
    corners: 'rounded' as string,
  },
};

/** Settings only the super admin changes. */
const SUPERADMIN_SETTINGS = ['instanceName', 'sourceDomainAllow', 'sourceDomainDeny', 'sourceTypesDisabled'] as const;

const domainList = (xs: string[]) =>
  [...new Set(xs.map(normalizeDomain).filter((d): d is string => Boolean(d)))].sort();
export type Settings = typeof SETTINGS_DEFAULTS;

const inviteView = (g: EmailGrantRow): Invite => ({ ...g });
/** What the audit log keeps of an invitation: never the link. */
const provisionAudit = (email: string, { account, mailSent, message }: InviteResult) => ({
  email,
  account,
  mailSent,
  message,
});

export class AdminService {
  private accountsCache: AccountProvisioner | null | undefined;
  private localCache: LocalAccountService | undefined;
  constructor(private readonly rt: Runtime) {}

  /** Accounts with e-mail address and password (`LOCAL_ACCOUNTS`). */
  get local(): LocalAccountService {
    this.localCache ??= new LocalAccountService(this.rt, () => this.instanceName());
    return this.localCache;
  }

  /** Creates IdP accounts for invitations (Keycloak with sync client); null = invitations only grant access. */
  private get accounts(): AccountProvisioner | null {
    if (this.accountsCache === undefined) this.accountsCache = createAccountProvisioner(this.rt.c);
    return this.accountsCache;
  }

  private audit(p: Principal, action: string, target: string | null, details: Record<string, unknown> = {}) {
    return this.rt.app.audit.add({ actor: p.id, actorType: p.actorType, action, target, details });
  }

  /* ------------------------------------------------------------ Workspaces ---- */

  async workspaces(p: Principal) {
    human(p);
    const all = await this.rt.app.workspaces.list();
    const visible = isTenantAdmin(p) ? all : all.filter((w) => isWorkspaceAdmin(p, w.id));
    return Promise.all(visible.map(async (w) => ({ ...w, members: await this.rt.app.memberships.countIn(w.id) })));
  }

  /**
   * Tenant admins and workspace creators create workspaces. A creator who is no tenant admin becomes admin of the
   * new workspace through an e-mail grant of their own verified address. `adminEmail` invites a first admin.
   */
  async createWorkspace(p: Principal, input: WorkspaceCreateInput, locale: ApiLocale = DEFAULT_API_LOCALE) {
    human(p);
    if (!canCreateWorkspaces(p)) throw forbidden();
    const self = isTenantAdmin(p) ? null : await this.rt.app.users.get(p.id);
    if (self && (!self.email || !self.emailVerified))
      throw badRequest(
        'Ihr Konto hat keine bestätigte E-Mail-Adresse; ohne sie lässt sich der neue Workspace Ihnen nicht zuordnen.',
      );
    const { adminEmail, adminAccount, ...ws } = input;
    const account = this.accountKind(adminAccount);
    if (adminEmail && account === 'local') await this.local.refuseLocked(adminEmail);
    const w = await this.rt.app.workspaces.create(ws);
    await ensureDefaultKbs(this.rt.app, [w.id]);
    await this.audit(p, 'workspace.create', w.id, { name: w.name });
    if (self?.email) await this.grant(p, { email: self.email, workspaceId: w.id, role: 'admin' });
    const invite = adminEmail
      ? await this.inviteAndProvision(p, { email: adminEmail, workspaceId: w.id, role: 'admin', account }, locale)
      : null;
    return { ...w, invite };
  }

  /* ----------------------------------------------------------- Invitations ---- */

  /** Stores a grant and applies it right away to every account with that verified address. */
  private async grant(
    p: Principal,
    g: {
      email: string;
      workspaceId?: string;
      role?: 'member' | 'admin';
      tenantRole?: GrantableRole;
      account?: AccountKind | null;
    },
  ) {
    const row = await this.rt.app.grants.upsert({ ...g, source: 'invite', invitedBy: p.name || p.id });
    await this.reapplyEmail(row.email);
    await this.audit(p, g.workspaceId ? 'invite.create' : 'role.grant', row.id, {
      email: row.email,
      workspaceId: g.workspaceId,
      role: g.role ?? g.tenantRole,
    });
    return row;
  }

  private async reapplyEmail(email: string) {
    const mappings = await this.rt.app.mappings.list();
    for (const id of await this.rt.app.users.idsByVerifiedEmail(email))
      await this.rt.app.memberships.reapplyUser(id, mappings);
  }

  /**
   * Kind of account an invitation creates. With both kinds on the instance the inviting person chooses; without a
   * choice it is the identity provider, as before local accounts.
   */
  private accountKind(wanted: AccountKind | undefined | null): AccountKind {
    if (wanted === 'local' && !this.local.enabled) throw badRequest('Lokale Konten sind nicht eingeschaltet');
    if (this.rt.c.AUTH_PROVIDER === 'none') return this.local.enabled ? 'local' : 'idp';
    return wanted ?? 'idp';
  }

  private async inviteAndProvision(
    p: Principal,
    g: Parameters<AdminService['grant']>[1] & { account: AccountKind },
    locale: ApiLocale,
  ): Promise<InviteResult> {
    if (g.account === 'local') await this.local.refuseLocked(g.email);
    const row = await this.grant(p, g);
    const out = await this.provision(p, row, g.account, locale, 'invite');
    if (out.account !== 'existing' && out.account !== 'unmanaged')
      await this.audit(p, 'invite.account', row.id, provisionAudit(row.email, out));
    if (out.account === 'failed') log('warn', 'invite.account_failed', { message: out.message });
    return out;
  }

  /**
   * Creates the account for an invited address, or sends its mail again. The link of a local account goes back to
   * super admins only: whoever has it counts as the owner of the address.
   */
  private async provision(
    p: Principal,
    g: EmailGrantRow,
    kind: AccountKind,
    locale: ApiLocale,
    action: 'invite' | 'resend',
  ): Promise<InviteResult> {
    const invite = inviteView(g);
    if (kind === 'local') {
      const out = await this.local.invite(g.email, { locale, invitedBy: p.name || null });
      return { invite, ...out, link: isSuperAdmin(p) ? out.link : null };
    }
    if (action === 'invite' && (await this.rt.app.users.idsByVerifiedEmail(g.email)).some((id) => !isLocalAccount(id)))
      return { invite, account: 'existing', mailSent: false, message: null };
    if (!this.accounts) return { invite, account: 'unmanaged', mailSent: false, message: null };
    return { invite, ...(await this.accounts[action](g.email)) };
  }

  async invites(p: Principal, workspaceId: string): Promise<Invite[]> {
    human(p);
    if (!isWorkspaceAdmin(p, workspaceId)) throw forbidden();
    return (await this.rt.app.grants.ofWorkspace(workspaceId)).map(inviteView);
  }

  /** Workspace admins invite members and admins into their workspace. */
  async invite(
    p: Principal,
    workspaceId: string,
    input: InviteInput,
    locale: ApiLocale = DEFAULT_API_LOCALE,
  ): Promise<InviteResult> {
    human(p);
    if (!isWorkspaceAdmin(p, workspaceId)) throw forbidden();
    if (!(await this.rt.app.workspaces.get(workspaceId))) throw notFound();
    const account = this.accountKind(input.account);
    return this.inviteAndProvision(p, { email: input.email, workspaceId, role: input.role, account }, locale);
  }

  /** Sends the invitation mail again, for an invitation nobody has signed in with yet. */
  async resendInvite(
    p: Principal,
    workspaceId: string,
    inviteId: string,
    locale: ApiLocale = DEFAULT_API_LOCALE,
  ): Promise<InviteResult> {
    human(p);
    if (!isWorkspaceAdmin(p, workspaceId)) throw forbidden();
    const g = await this.rt.app.grants.get(inviteId);
    if (!g || g.workspaceId !== workspaceId) throw notFound();
    return this.sendAgain(p, g, locale);
  }

  private async sendAgain(p: Principal, g: EmailGrantRow, locale: ApiLocale): Promise<InviteResult> {
    if (g.userName) throw badRequest('Die Person hat sich bereits angemeldet; eine Einladungs-E-Mail ist nicht nötig.');
    const kind = g.account === 'local' && !this.local.enabled ? 'idp' : this.accountKind(g.account);
    const out = await this.provision(p, g, kind, locale, 'resend');
    if (out.account !== 'unmanaged') await this.audit(p, 'invite.resend', g.id, provisionAudit(g.email, out));
    if (out.account === 'failed') log('warn', 'invite.resend_failed', { message: out.message });
    return out;
  }

  /** Removes an invitation; access through group mappings stays. */
  async revokeInvite(p: Principal, workspaceId: string, inviteId: string) {
    human(p);
    if (!isWorkspaceAdmin(p, workspaceId)) throw forbidden();
    const g = await this.rt.app.grants.get(inviteId);
    if (!g || g.workspaceId !== workspaceId) throw notFound();
    await this.rt.app.grants.delete(g.id);
    await this.reapplyEmail(g.email);
    await this.local.withdraw(g.email);
    await this.audit(p, 'invite.revoke', g.id, { email: g.email, workspaceId });
  }

  /* ----------------------------------------------------- Instance roles ---- */

  async roleGrants(p: Principal): Promise<Invite[]> {
    superadmin(p);
    return (await this.rt.app.grants.tenantRoles()).map(inviteView);
  }

  /** Superadmins grant instance roles by e-mail, e.g. `workspace_creator`. */
  async grantRole(p: Principal, input: RoleGrantInput, locale: ApiLocale = DEFAULT_API_LOCALE): Promise<InviteResult> {
    superadmin(p);
    const account = this.accountKind(input.account);
    return this.inviteAndProvision(p, { email: input.email, tenantRole: input.role, account }, locale);
  }

  /** Sends the mail of a role grant again; also for the addresses in SUPERADMIN_EMAILS, which get none by themselves. */
  async resendRole(p: Principal, id: string, locale: ApiLocale = DEFAULT_API_LOCALE): Promise<InviteResult> {
    superadmin(p);
    const g = await this.rt.app.grants.get(id);
    if (!g || !g.tenantRole) throw notFound();
    return this.sendAgain(p, g, locale);
  }

  async revokeRole(p: Principal, id: string) {
    superadmin(p);
    const g = await this.rt.app.grants.get(id);
    if (!g || !g.tenantRole) throw notFound();
    if (g.source === 'config')
      throw new ServiceError(409, 'config', 'Diese Rolle kommt aus SUPERADMIN_EMAILS und wird dort geändert.');
    await this.rt.app.grants.delete(g.id);
    await this.reapplyEmail(g.email);
    await this.local.withdraw(g.email);
    await this.audit(p, 'role.revoke', g.id, { email: g.email, role: g.tenantRole });
  }

  async updateWorkspace(p: Principal, id: string, input: WorkspaceInput) {
    human(p);
    if (!isWorkspaceAdmin(p, id)) throw forbidden();
    if (!(await this.rt.app.workspaces.update(id, input))) throw notFound();
    await this.audit(p, 'workspace.update', id, {
      name: input.name,
      ...(input.instructions !== undefined ? { instructions: true } : {}),
      ...(input.analytics !== undefined ? { analytics: input.analytics } : {}),
    });
  }

  /**
   * Deleting a workspace: app rows go now; documents, chunks and S3 objects through the `cleanup` job (they live
   * in the other database). Keys bound only to this workspace are revoked (FR-IAM-14).
   */
  async deleteWorkspace(p: Principal, id: string) {
    tenantAdmin(p);
    const connectors = (await this.rt.app.connectors.list()).filter((c) => c.workspaceIds.includes(id));
    const spaces = await this.rt.app.wiki.spaces([id]);
    if (!(await this.rt.app.workspaces.delete(id))) throw notFound();
    for (const email of await this.rt.app.grants.dropWorkspace(id)) await this.local.withdraw(email);
    for (const s of spaces)
      for await (const o of this.rt.storage.list(`wiki/${s.id}/`)) await this.rt.storage.delete(o.key);
    const { revoked } = await this.rt.app.keys.dropWorkspace(id);
    for (const c of connectors) {
      const rest = c.workspaceIds.filter((w) => w !== id);
      if (rest.length && !isBuiltin(c.type)) {
        await this.rt.app.connectors.update(c.id, { workspaceIds: rest });
      } else {
        await this.rt.app.connectors.delete(c.id);
        await this.rt.jobs.send(QUEUES.cleanup, { kind: 'connector-deleted', connectorId: c.id } satisfies CleanupJob);
      }
    }
    await this.rt.jobs.send(QUEUES.cleanup, { kind: 'workspace-deleted', workspaceId: id } satisfies CleanupJob);
    await this.audit(p, 'workspace.delete', id, { revokedKeys: revoked });
  }

  async members(p: Principal, workspaceId: string) {
    human(p);
    if (!isWorkspaceAdmin(p, workspaceId)) throw forbidden();
    return (await this.rt.app.memberships.list(workspaceId)).map((m) => ({
      userId: m.user_id,
      userName: m.user_name,
      workspaceId: m.workspace_id,
      role: m.role,
    }));
  }

  /* --------------------------------------------------------- Group mapping ---- */

  async mappings(p: Principal) {
    tenantAdmin(p);
    return this.rt.app.mappings.list();
  }

  /** A new or removed mapping applies to everyone right away, not just at the next login. */
  async createMapping(p: Principal, input: GroupMappingInput) {
    tenantAdmin(p);
    const m = await this.rt.app.mappings.create(input);
    await this.rt.app.memberships.reapplyAll(await this.rt.app.mappings.list());
    await this.audit(p, 'mapping.create', m.id, { ...input });
    return m;
  }

  async deleteMapping(p: Principal, id: string) {
    tenantAdmin(p);
    if (!(await this.rt.app.mappings.delete(id))) throw notFound();
    await this.rt.app.memberships.reapplyAll(await this.rt.app.mappings.list());
    await this.audit(p, 'mapping.delete', id);
  }

  async triggerGroupSync(p: Principal) {
    tenantAdmin(p);
    return { jobId: await this.rt.jobs.send(QUEUES.groupSync, {}) };
  }

  /* ------------------------------------------------------------ Connectors ---- */

  private canManage(p: Principal, workspaceIds: string[]) {
    human(p);
    if (!isTenantAdmin(p) && !workspaceIds.every((w) => isWorkspaceAdmin(p, w))) throw forbidden();
  }

  /**
   * Who may set up a connection (FR-IAM-05). Workspace admins connect external sources of their workspaces (web
   * site, Git, BookStack, SharePoint, S3, Sync-Agent); the server reaches only public addresses for them
   * (`publicOnly`, checked here and on every request in the worker). Server folders read the server's own disk and
   * stay with the tenant admin.
   */
  /** Knowledge bases a new source goes into: not the standard one, in one of its workspaces, administered by the caller. */
  private async kbsForNewSource(p: Principal, kbIds: string[], workspaceIds: string[]) {
    const ids = [...new Set(kbIds)];
    const kbs = await this.rt.app.kbs.getMany(ids);
    for (const id of ids) {
      const kb = kbs.find((k) => k.id === id);
      if (!kb || !isWorkspaceAdmin(p, kb.workspaceId)) throw notFound('Wissensbasis nicht gefunden');
      if (kb.isDefault) throw badRequest('Die Standard-Wissensbasis enthält jede Quelle ihres Workspace schon');
      if (!workspaceIds.includes(kb.workspaceId))
        throw badRequest(`Wissensbasis ${kb.name} gehört zu keinem Workspace der Quelle`);
    }
    return kbs;
  }

  private canConfigure(p: Principal, type: string, workspaceIds: string[]) {
    if (isExperimentalSourceType(type)) superadmin(p);
    else if (type === 'folder') tenantAdmin(p);
    else this.canManage(p, workspaceIds);
  }

  /**
   * SharePoint push: cancels the Graph subscriptions of a source before it goes, while its credentials still exist;
   * otherwise Microsoft keeps notifying until they expire. Best effort: a failure is logged, the delete goes on.
   */
  /** How long deleting a source waits for Graph to cancel its subscriptions. */
  static pushRemoveTimeoutMs = 10_000;

  private async removePushSubscriptions(c: StoredConnector) {
    const subs = (await this.rt.state.pushState(c.id))?.subscriptions ?? [];
    if (c.type !== 'sharepoint' || !subs.length) return;
    try {
      const conn = buildConnector(c, this.secretsOf(c), {
        storage: this.rt.storage,
        workDir: '/tmp/kb-delete',
        publicUrl: this.rt.c.PUBLIC_URL,
        factories: this.rt.ext.connectors,
        platformS3: platformS3(this.rt.c),
        domains: () => this.domainRules(),
        saveSecrets: async () => undefined,
      });
      if (!isPushCapable(conn)) return;
      // Graph calls retry for minutes when Microsoft is down; the delete does not wait that long.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Zeitlimit beim Kündigen der Graph-Abos')),
          AdminService.pushRemoveTimeoutMs,
        );
      });
      const work = (async () => {
        for (const sub of subs) await conn.unsubscribe(sub.id);
      })();
      work.catch(() => undefined); // still running after the deadline: its failure is no longer of interest
      await Promise.race([work, deadline]).finally(() => clearTimeout(timer));
      log('info', 'push.removed', { connectorId: c.id, subscriptions: subs.length });
    } catch (e) {
      log('warn', 'push.remove_failed', { connectorId: c.id, error: e as Error });
    }
    await this.rt.state.setPushState(c.id, null);
  }

  /** Refuses a source type this build does not have or the super admin switched off (Einstellungen → Quelltypen). */
  async assertTypeEnabled(type: string) {
    if (missingSourceTypes(this.rt.ext).includes(type))
      throw new ServiceError(422, 'ee_required', `Der Quelltyp „${type}“ ist in diesem Build nicht enthalten`);
    if ((await this.settings()).sourceTypesDisabled.includes(type))
      throw new ServiceError(
        409,
        'source_type_disabled',
        `Der Quelltyp „${type}“ ist abgeschaltet (Einstellungen, Super-Admin)`,
      );
  }

  /** Domain lists of the super admin for sources of workspace admins. */
  async domainRules(): Promise<DomainRules> {
    const s = await this.settings();
    return { allow: s.sourceDomainAllow, deny: s.sourceDomainDeny };
  }

  /** Early, readable refusal of internal addresses and listed domains for sources of workspace admins (the worker checks again). */
  private async checkPublic(type: string, config: Record<string, unknown>) {
    const str = (k: string) => (typeof config[k] === 'string' ? (config[k] as string) : '');
    const rules = await this.domainRules();
    try {
      if (type === 'web') await assertPublicUrl(str('startUrl'), undefined, rules);
      else if (type === 'bookstack' || type === 'moodle') await assertPublicUrl(str('baseUrl'), undefined, rules);
      else if (type === 'webdav') await assertPublicUrl(str('baseUrl'), ['https:'], rules);
      else if (type === 'git') await assertPublicUrl(str('url'), ['https:'], rules);
      else if (type === 's3') {
        if (config.platformCredentials) throw new Error('Plattform-Zugangsdaten können nur Mandanten-Admins verwenden');
        if (str('endpoint')) await assertPublicUrl(str('endpoint'), undefined, rules);
      }
    } catch (e) {
      throw badRequest((e as Error).message);
    }
  }

  private validConfig(type: string, config: unknown) {
    const r = parseConnectorConfig(type, config);
    if (!r.ok) throw badRequest(`Ungültige Konfiguration: ${r.error}`);
    if (type === 's3') {
      try {
        resolveS3Source(r.config as unknown as S3SourceConfig, {}, platformS3(this.rt.c));
      } catch (e) {
        throw badRequest((e as Error).message);
      }
    }
    return r.config;
  }

  private encrypt(secrets: Record<string, string> | undefined) {
    return secrets && Object.keys(secrets).length
      ? encryptSecret(JSON.stringify(secrets), this.rt.c.SECRETS_KEY)
      : null;
  }

  secretsOf(c: { secretsEnc: string | null }): Record<string, string> {
    return c.secretsEnc
      ? (JSON.parse(decryptSecret(c.secretsEnc, this.rt.c.SECRETS_KEY)) as Record<string, string>)
      : {};
  }

  async connectors(p: Principal) {
    human(p);
    const all = await this.rt.app.connectors.list();
    const mine = isTenantAdmin(p) ? all : all.filter((c) => c.workspaceIds.some((w) => isWorkspaceAdmin(p, w)));
    const overview = await this.rt.state.overview(mine.map((c) => c.id));
    return mine.map((c, i) => ({ ...publicConnector(c), sync: overview[i]! }));
  }

  async connector(p: Principal, id: string) {
    const c = await this.rt.app.connectors.get(id);
    if (!c) throw notFound();
    this.canManage(p, c.workspaceIds);
    return c;
  }

  /** One sync run with its documents and log entries (`latest` = the newest run). */
  async syncRun(p: Principal, id: string, runId: string) {
    await this.connector(p, id);
    if (runId !== 'latest' && !/^\d+$/.test(runId)) throw notFound();
    const r = await this.rt.state.run(id, runId);
    if (!r) throw notFound();
    return r;
  }

  async connectorDetail(p: Principal, id: string) {
    const c = await this.connector(p, id);
    const [sync] = await this.rt.state.overview([id]);
    const push = await this.rt.state.pushState(id);
    return {
      ...publicConnector(c),
      sync: sync!,
      runs: await this.rt.state.runs(id),
      log: await this.rt.state.log(id),
      webhookUrl: c.webhookHash ? sourceHookUrl(this.rt.c.PUBLIC_URL, id) : null,
      // Change notifications: active subscriptions, the earliest expiry and the last error (secrets left out).
      push: push && {
        subscriptions: push.subscriptions.length,
        expiresAt: push.subscriptions.map((s) => s.expiresAt).sort()[0] ?? null,
        checkedAt: push.checkedAt,
        error: push.error,
      },
    };
  }

  /**
   * Creates or rotates the source's webhook token (shown once; the old token stops working at once). Starting a
   * sync is all a webhook can do, so whoever may start syncs of the source may create it.
   */
  async createWebhook(p: Principal, id: string): Promise<{ url: string; token: string }> {
    const c = await this.connector(p, id);
    if (isBuiltin(c.type)) throw badRequest('Eingebaute Quellen werden beim Speichern indexiert');
    const { token, hash } = newWebhookToken();
    await this.rt.app.connectors.setWebhookHash(id, hash);
    await this.audit(p, 'connector.webhook', id, { action: c.webhookHash ? 'rotate' : 'create' });
    return { url: sourceHookUrl(this.rt.c.PUBLIC_URL, id), token };
  }

  async deleteWebhook(p: Principal, id: string) {
    const c = await this.connector(p, id);
    if (!c.webhookHash) return;
    await this.rt.app.connectors.setWebhookHash(id, null);
    await this.audit(p, 'connector.webhook', id, { action: 'delete' });
  }

  async createConnector(
    p: Principal,
    { kbIds = [], ...create }: ConnectorInput & Partial<Pick<ConnectorCreate, 'kbIds'>>,
  ) {
    let input: ConnectorInput = create;
    this.canConfigure(p, input.type, input.workspaceIds);
    await this.assertTypeEnabled(input.type);
    input = { ...input, config: this.validConfig(input.type, input.config) };
    if (input.type === 'web') {
      input = { ...input, config: webLimits(p, input.config) };
      webSchedule(input.scheduleMinutes, input.scheduleCron);
    }
    if (input.keepCopy) keepCopyAllowed(input.type);
    await this.checkWorkspaces(input.workspaceIds);
    const publicOnly = !isTenantAdmin(p);
    if (publicOnly) await this.checkPublic(input.type, input.config);
    const kbs = await this.kbsForNewSource(p, kbIds, input.workspaceIds);
    const c = await this.rt.app.connectors.create({ ...input, publicOnly }, this.encrypt(input.secrets));
    await this.audit(p, 'connector.create', c.id, { type: c.type, name: c.name, workspaceIds: c.workspaceIds });
    // Into the chosen knowledge bases before the first sync, so they show every page as soon as it is indexed.
    for (const kb of kbs) {
      await this.rt.app.kbs.update(kb.id, { ...kb, sourceIds: [...kb.sourceIds, c.id] });
      await this.audit(p, 'kb.update', kb.id, { name: kb.name, addedSource: c.id });
    }
    if (!c.paused) await this.sync(p, c.id, false);
    if (wantsPush(c)) await queuePush(this.rt, c.id);
    return publicConnector(c);
  }

  /** Changing the workspaces re-labels every document of the source (FR-ADM-04) through the `cleanup` job. */
  async updateConnector(p: Principal, id: string, patch: Partial<ConnectorInput>) {
    const cur = await this.connector(p, id);
    // Built-in sources (wiki, push API) follow their workspace; only their colour can be changed.
    if (isBuiltin(cur.type) && Object.keys(patch).some((k) => k !== 'color'))
      throw badRequest('Eingebaute Quellen sind nicht änderbar (nur die Farbe)');
    if (patch.workspaceIds) {
      if (!patch.confirmReadableByAll) throw badRequest('Bestätigung confirmReadableByAll fehlt');
      this.canManage(p, patch.workspaceIds);
      await this.checkWorkspaces(patch.workspaceIds);
    }
    if (patch.keepCopy) keepCopyAllowed(cur.type);
    // A schedule set before the limit (e.g. every 15 minutes) may stay; a change has to keep to it.
    if (cur.type === 'web') {
      const minutes = patch.scheduleMinutes ?? cur.scheduleMinutes;
      const cron = patch.scheduleCron !== undefined ? patch.scheduleCron : cur.scheduleCron;
      if (minutes !== cur.scheduleMinutes || (cron ?? null) !== (cur.scheduleCron ?? null)) webSchedule(minutes, cron);
    }
    const { secrets, confirmReadableByAll: _c, type: _t, ...rest } = patch;
    // An unchanged config (the form always sends it) needs no extra right.
    if (rest.config !== undefined) {
      rest.config = this.validConfig(cur.type, rest.config);
      if (cur.type === 'web') rest.config = webLimits(p, rest.config, cur.config);
      if (stable(rest.config) === stable(cur.config)) delete rest.config;
    }
    const reconfigured = rest.config !== undefined || Boolean(secrets && Object.keys(secrets).length);
    let publicOnly: boolean | undefined;
    if (reconfigured) {
      this.canConfigure(p, cur.type, cur.workspaceIds);
      await this.assertTypeEnabled(cur.type);
      // Whoever sets up the connection decides the network rule: a workspace admin's change makes it public only.
      publicOnly = !isTenantAdmin(p);
      if (publicOnly) await this.checkPublic(cur.type, rest.config ?? cur.config);
    }
    // Credentials stay with the target they were entered for: when someone other than a tenant admin points the
    // source elsewhere, the stored ones are not carried over (else a workspace admin could send a tenant admin's
    // token to a host of their choice, or read other repositories, buckets or sites with it).
    const newTarget = !isTenantAdmin(p) && rest.config !== undefined && targetChanged(cur.config, rest.config);
    const hasNew = Boolean(secrets && Object.keys(secrets).length);
    if (newTarget && cur.hasSecrets && !hasNew)
      throw new ServiceError(
        400,
        'secrets_required',
        'Neues Ziel: Zugangsdaten bitte neu eingeben, die gespeicherten gelten nur für das bisherige Ziel',
      );
    let secretsEnc: string | null | undefined;
    if (newTarget && hasNew) secretsEnc = this.encrypt(secrets);
    else if (secrets) secretsEnc = this.encrypt({ ...this.secretsOf(cur), ...secrets });
    await this.rt.app.connectors.update(id, publicOnly === undefined ? rest : { ...rest, publicOnly }, secretsEnc);
    if (patch.workspaceIds && patch.workspaceIds.join() !== cur.workspaceIds.join()) {
      await this.rt.jobs.send(QUEUES.cleanup, {
        kind: 'connector-workspaces',
        connectorId: id,
        workspaceIds: patch.workspaceIds,
      } satisfies CleanupJob);
    }
    await this.audit(p, 'connector.update', id, { fields: Object.keys(patch).filter((k) => k !== 'secrets') });
    const next = (await this.rt.app.connectors.get(id))!;
    // keepCopy off: the copies go. On: the next run copies every original that has none yet.
    if (cur.keepCopy && !next.keepCopy)
      await this.rt.jobs.send(QUEUES.cleanup, { kind: 'connector-copies', connectorId: id } satisfies CleanupJob);
    if (!cur.keepCopy && next.keepCopy && !next.paused) await this.sync(p, id, false);
    // Push switched on or off, paused, or new credentials: the worker sets up or removes the subscriptions.
    if (wantsPush(cur) || wantsPush(next)) await queuePush(this.rt, id);
    return publicConnector(next);
  }

  /** `keepDocuments`: only the source goes; its documents (and stored originals) stay searchable in their
   * workspaces but are no longer updated. They go with the workspace. Default: everything is removed. */
  async deleteConnector(p: Principal, id: string, opts: { keepDocuments?: boolean } = {}) {
    const c = await this.connector(p, id);
    // The old Push-API source (`api-<workspace>`) only holds items pushed before targets existed; it may go on its own.
    if (isBuiltin(c.type) && c.type !== 'api') throw badRequest('Eingebaute Quellen werden mit dem Workspace gelöscht');
    this.canConfigure(p, c.type, c.workspaceIds);
    await this.removePushSubscriptions(c);
    await this.rt.app.connectors.delete(id);
    if (!opts.keepDocuments)
      await this.rt.jobs.send(QUEUES.cleanup, { kind: 'connector-deleted', connectorId: id } satisfies CleanupJob);
    await this.audit(p, 'connector.delete', id, { name: c.name, keepDocuments: !!opts.keepDocuments });
  }

  /** `reindex`: also re-process unchanged documents, e.g. after a chunking change; implies a full run. */
  async sync(p: Principal, id: string, full: boolean, reindex = false) {
    const c = await this.connector(p, id);
    if (isBuiltin(c.type) && !full && !reindex) throw badRequest('Eingebaute Quellen werden beim Speichern indexiert');
    await this.assertTypeEnabled(c.type);
    const job: SyncJob = {
      connectorId: id,
      trigger: 'manual',
      full: full || reindex,
      ...(reindex ? { reindex: true } : {}),
    };
    const jobId = await this.rt.jobs.send(QUEUES.sync, job, { singletonKey: id });
    await this.audit(p, 'connector.sync', id, { full: full || reindex, reindex });
    return { jobId };
  }

  /** Stops the running sync after the current document; nothing is deleted, the cursor stays. */
  async cancelSync(p: Principal, id: string) {
    await this.connector(p, id);
    if (!(await this.rt.state.requestCancel(id))) throw badRequest('Kein Lauf aktiv');
    await this.audit(p, 'connector.sync_cancel', id, {});
  }

  /** Connection test without indexing anything (FR-ADM-02). */
  async testConnector(p: Principal, input: { id?: string; def?: ConnectorInput }) {
    let def: Connector;
    let secrets: Record<string, string>;
    if (input.id) {
      const c = await this.connector(p, input.id);
      await this.assertTypeEnabled(c.type);
      def = c;
      secrets = this.secretsOf(c);
    } else if (input.def) {
      this.canConfigure(p, input.def.type, input.def.workspaceIds);
      await this.assertTypeEnabled(input.def.type);
      const publicOnly = !isTenantAdmin(p);
      const config = this.validConfig(input.def.type, input.def.config);
      if (publicOnly) {
        const refused = await this.checkPublic(input.def.type, config).then(
          () => null,
          (e: Error) => e.message,
        );
        if (refused) return { ok: false, message: refused };
      }
      def = {
        ...input.def,
        config,
        id: 'test',
        hasSecrets: false,
        webhook: false,
        publicOnly,
        chunking: null,
        chunkingRules: [],
        color: input.def.color ?? null,
        createdAt: new Date().toISOString(),
      };
      secrets = input.def.secrets ?? {};
    } else throw badRequest('id oder def fehlt');
    try {
      const conn = buildConnector(def, secrets, {
        storage: this.rt.storage,
        workDir: '/tmp/kb-test',
        publicUrl: this.rt.c.PUBLIC_URL,
        factories: this.rt.ext.connectors,
        platformS3: platformS3(this.rt.c),
        domains: () => this.domainRules(),
        saveSecrets: async () => undefined,
      });
      if (conn.test) return await conn.test();
      let n = 0;
      for await (const ev of conn.listChanges(null, { full: true, signal: AbortSignal.timeout(30_000) })) {
        if (ev.op === 'upsert' && ++n >= 5) break;
      }
      return { ok: true, message: `Verbindung ok, ${n}${n >= 5 ? '+' : ''} Dokumente gefunden` };
    } catch (e) {
      log('info', 'connector.test_failed', { error: e as Error });
      return { ok: false, message: (e as Error).message.slice(0, 500) };
    }
  }

  private async checkWorkspaces(ids: string[]) {
    const known = new Set(await this.rt.app.workspaces.allIds());
    const unknown = ids.filter((w) => !known.has(w));
    if (unknown.length) throw badRequest(`Unbekannte Workspaces: ${unknown.join(', ')}`);
  }

  /* ---------------------------------------------------------- Service keys ---- */

  async keys(p: Principal): Promise<ServiceKey[]> {
    tenantAdmin(p);
    return (await this.rt.app.keys.list()).map(keyView);
  }

  async createKey(p: Principal, input: ServiceKeyInput): Promise<ServiceKeyCreated> {
    tenantAdmin(p);
    const res = await createServiceKey(this.rt.app, input, p.id);
    if ('error' in res) throw badRequest(res.error);
    await this.audit(p, 'key.create', res.row.id, {
      name: input.name,
      scopes: input.scopes,
      allWorkspaces: input.allWorkspaces,
      workspaceIds: input.workspaceIds,
    });
    const row = (await this.rt.app.keys.get(res.row.id))!;
    return { ...keyView(row), key: res.plain };
  }

  async revokeKey(p: Principal, id: string) {
    tenantAdmin(p);
    if (!(await this.rt.app.keys.revoke(id))) throw notFound();
    await this.audit(p, 'key.revoke', id);
  }

  /* ------------------------------------------------- Settings, re-tagging ---- */

  async settings(): Promise<Settings> {
    const stored = await this.rt.app.settings.get<Partial<Settings>>('instance', {});
    // Values added to the hybrid search later fall back to their default.
    return {
      ...SETTINGS_DEFAULTS,
      ...stored,
      hybridSearch: { ...HYBRID_DEFAULTS, ...stored.hybridSearch },
      prompts: promptsWithDefaults(stored.prompts),
    };
  }

  /** Name the instance shows: the one the super admin set, else `INSTANCE_NAME`. */
  async instanceName(): Promise<string> {
    return (await this.settings()).instanceName || this.rt.c.INSTANCE_NAME;
  }

  async updateSettings(p: Principal, patch: Partial<Omit<Settings, 'prompts'>> & { prompts?: Partial<Prompts> }) {
    tenantAdmin(p);
    if (SUPERADMIN_SETTINGS.some((k) => k in patch) && !isSuperAdmin(p)) throw forbidden();
    if (patch.hybridSearch && patch.hybridSearch.vectorWeight <= 0 && patch.hybridSearch.keywordWeight <= 0)
      throw badRequest('Mindestens eine Gewichtung (Vektor oder BM25) muss größer als 0 sein');
    if (patch.sourceDomainAllow) patch = { ...patch, sourceDomainAllow: domainList(patch.sourceDomainAllow) };
    if (patch.sourceDomainDeny) patch = { ...patch, sourceDomainDeny: domainList(patch.sourceDomainDeny) };
    const current = await this.settings();
    const next = { ...current, ...patch, prompts: promptsWithDefaults({ ...current.prompts, ...patch.prompts }) };
    // Only prompts that differ from the default are stored, so improved defaults reach every unchanged prompt.
    const prompts = Object.fromEntries(
      Object.entries(next.prompts).filter(([k, v]) => v !== PROMPT_DEFAULTS[k as keyof Prompts]),
    );
    await this.rt.app.settings.set('instance', { ...next, prompts });
    await this.audit(p, 'settings.update', null, { fields: Object.keys(patch) });
    return next;
  }

  /** Every model the LLM provider offers, to choose the chat models from (Einstellungen). */
  async llmModels(p: Principal) {
    tenantAdmin(p);
    return { provider: this.rt.c.LLM_PROVIDER, envModel: this.rt.c.LLM_MODEL, models: await listLlmModels(this.rt.c) };
  }

  /** Assigns the keywords and document types of every document anew, as a background task (FR-TAX-05). */
  async retag(p: Principal) {
    human(p);
    if (!isTenantAdmin(p)) throw forbidden();
    const id = randomUUID();
    await this.rt.tasks.create({ id, owner: p.id, kind: 'retag', input: {}, ttlMs: 7 * 86400_000 });
    const jobId = await this.rt.jobs.send(QUEUES.task, { taskId: id, kind: 'retag', input: {} });
    if (jobId) await this.rt.tasks.update(id, { jobId });
    return { taskId: id };
  }

  async auditLog(p: Principal, opts: { limit?: number; actor?: string; action?: string }) {
    tenantAdmin(p);
    return this.rt.app.audit.list(opts);
  }

  async users(p: Principal) {
    tenantAdmin(p);
    return this.rt.app.users.list();
  }

  /** The account a tenant admin may act on; super admins are left to super admins. */
  private async userFor(p: Principal, id: string) {
    tenantAdmin(p);
    const user = await this.rt.app.users.get(id);
    if (!user) throw notFound('Konto nicht gefunden');
    const { tenantRoles } = await this.rt.app.memberships.accessOf(id);
    const isSuper = tenantRoles.includes('superadmin');
    if (isSuper && !isSuperAdmin(p)) throw forbidden();
    return { user, isSuper };
  }

  /**
   * Locks an account (any kind) or unlocks it. A lock works at once: sessions, access tokens and personal MCP keys
   * of the person stop, open tasks are cancelled. It covers every account with the same verified address, since the
   * rights belong to the address. Nobody locks themselves, and one super admin always stays.
   */
  async setLocked(p: Principal, id: string, locked: boolean) {
    const { user: target } = await this.userFor(p, id);
    const { users, localAccounts } = this.rt.app;
    const sameAddress = target.email && target.emailVerified ? await users.idsByVerifiedEmail(target.email) : [];
    const ids = [...new Set([target.id, ...sameAddress])];
    const accounts = await Promise.all(ids.map((x) => this.userFor(p, x)));
    if (locked) {
      if (ids.includes(p.id)) throw badRequest('Das eigene Konto lässt sich nicht sperren');
      if (accounts.some((a) => a.isSuper) && !this.rt.c.admin)
        if (!(await users.activeSuperadmins()).some((x) => !ids.includes(x)))
          throw badRequest('Der letzte aktive Super-Admin lässt sich nicht sperren');
      if (target.email) await localAccounts.dropInviteLinks(target.email);
    }
    for (const { user } of accounts) {
      if (user.disabled === locked) continue;
      await users.setDisabled(user.id, locked);
      if (locked) {
        await localAccounts.endSessions(user.id);
        await localAccounts.dropResetLinks(user.id);
        await this.rt.tasks.cancelAllOf(user.id);
      }
      await this.audit(p, locked ? 'account.lock' : 'account.unlock', user.id, { name: user.name });
    }
    return (await users.get(target.id))!;
  }

  /** Starts a password reset for a local account: by mail, or as a link for the super admin without a mail server. */
  async resetPassword(p: Principal, id: string, locale: ApiLocale): Promise<ResetLinkResult> {
    superadmin(p);
    const out = await this.local.resetFor(id, locale);
    await this.audit(p, 'account.reset_requested', id, { mailSent: out.mailSent, message: out.message });
    return out;
  }

  /* --------------------------------------------------------- Outgoing mail ---- */

  mailState(p: Principal): MailState {
    superadmin(p);
    const { c } = this.rt;
    return {
      available: this.rt.mailer.available,
      host: c.SMTP_HOST ?? null,
      port: c.SMTP_PORT,
      security: c.SMTP_SECURITY,
      user: c.SMTP_USER ?? null,
      from: c.MAIL_FROM ?? null,
      localAccounts: c.LOCAL_ACCOUNTS,
      signupDomains: c.SIGNUP_EMAIL_DOMAINS,
    };
  }

  /** Sends a test mail and reports what the mail server said. */
  async sendTestMail(p: Principal, to: string, locale: ApiLocale): Promise<{ ok: boolean; message: string | null }> {
    superadmin(p);
    if (!this.rt.mailer.available) throw badRequest('Es ist kein Mailserver eingerichtet');
    const instance = await this.instanceName();
    let message: string | null = null;
    try {
      await this.rt.mailer.send(testMail({ to, locale, instance, link: this.rt.c.PUBLIC_URL }));
    } catch (e) {
      message = (e as Error).message.slice(0, 300);
    }
    await this.audit(p, 'mail.test', null, { ok: !message });
    return { ok: !message, message };
  }
}

export { ServiceError };
