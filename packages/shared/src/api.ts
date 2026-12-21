import { z } from 'zod';
import { DocumentAttributes } from './document.ts';
import { cronProblem } from './schedule.ts';
import { trimChars } from './text.ts';
import {
  ChunkStrategy,
  DocumentStatus,
  Filetype,
  ServiceKeyScope,
  SourceType,
  SyncStatus,
  TenantRole,
  WorkspaceRole,
} from './enums.ts';

/* ---------- Errors ---------- */

/** Every error answer of the API: a stable code and a readable message. */
export const ApiError = z.object({ error: z.string(), message: z.string() });
export type ApiError = z.infer<typeof ApiError>;

/* ---------- Identity ---------- */

export const Me = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  method: z.enum(['oidc', 'password']),
  tenantRoles: z.array(TenantRole),
  workspaces: z.array(z.object({ id: z.uuid(), name: z.string(), role: WorkspaceRole })),
});
export type Me = z.infer<typeof Me>;

/* ---------- Search (FR-SEA) ---------- */

export const SearchFilters = z.object({
  workspaceIds: z.array(z.uuid()).optional(),
  sourceTypes: z.array(SourceType).optional(),
  sourceIds: z.array(z.string()).optional(),
  /** Knowledge bases of a workspace (`GET /api/kbs`); several act as OR. */
  kbIds: z.array(z.uuid()).optional(),
  pathPrefix: z.string().max(2000).optional(),
  tags: z.array(z.string()).optional(),
  filetypes: z.array(Filetype).optional(),
  documentTypes: z.array(z.string()).optional(),
  languages: z.array(z.string().min(2).max(3)).optional(),
  status: z.array(DocumentStatus).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
export type SearchFilters = z.infer<typeof SearchFilters>;

/**
 * Tuning of the hybrid search: Reciprocal Rank Fusion over the vector list (meaning) and the BM25 lists (wording).
 * Instance setting (Einstellungen → Hybride Suche), applies to search, chat, research and MCP; a search request may
 * override single values to try them out.
 */
export const HybridSearch = z.object({
  /** Weight of the vector list; 0 leaves it out. */
  vectorWeight: z.number().min(0).max(5),
  /** Weight of the BM25 lists; 0 leaves them out. */
  keywordWeight: z.number().min(0).max(5),
  /** RRF constant k: small values make the first ranks count much more than later ones. */
  rrfK: z.number().int().min(1).max(500),
  /** Candidates per list before fusion (at least the number of results). */
  candidates: z.number().int().min(10).max(200),
  /** First ranks of every list that always make the result, whatever their fused score. */
  guaranteedTop: z.number().int().min(0).max(10),
  /** Cosine similarity a vector hit needs in the search (0 = every candidate). The chat keeps its own minimum. */
  minSimilarity: z.number().min(0).max(1),
});
export type HybridSearch = z.infer<typeof HybridSearch>;

export const HYBRID_DEFAULTS: HybridSearch = {
  vectorWeight: 1,
  keywordWeight: 1,
  rrfK: 60,
  candidates: 40,
  guaranteedTop: 2,
  minSimilarity: 0,
};

export const SearchRequest = z.object({
  query: z.string().min(1).max(2000),
  filters: SearchFilters.optional(),
  limit: z.number().int().min(1).max(50).default(10),
  /** Values of the hybrid search for this request only; missing ones come from the instance setting. */
  hybrid: HybridSearch.partial().optional(),
  /** `false` skips the reranker for this request (to compare); without one configured it has no effect. */
  rerank: z.boolean().optional(),
});
export type SearchRequest = z.infer<typeof SearchRequest>;

/** Where in the document a chunk sits, for citations (FR-ING-02e). */
export const ChunkPosition = z.object({
  headingPath: z.array(z.string()).optional(),
  page: z.number().int().optional(),
  slide: z.number().int().optional(),
  rows: z.tuple([z.number().int(), z.number().int()]).optional(),
  timeStart: z.number().optional(),
  timeEnd: z.number().optional(),
});
export type ChunkPosition = z.infer<typeof ChunkPosition>;

export const SearchHit = z.object({
  chunkId: z.uuid(),
  documentId: z.uuid(),
  title: z.string(),
  snippet: z.string(),
  /** The whole chunk text. */
  content: z.string(),
  score: z.number(),
  position: ChunkPosition,
  source: DocumentAttributes.shape.source,
  workspaceIds: z.array(z.uuid()),
  filetype: Filetype,
  documentType: z.string(),
  language: z.string(),
  timestamp: z.string(),
  tags: z.array(z.string()),
  /** How the score came about: Reciprocal Rank Fusion over the vector list and the BM25 list. */
  scoring: z.object({
    rrf: z.number(),
    rrfK: z.number().int(),
    /** Weights the lists were fused with; contribution of a list = weight / (k + rank). */
    vectorWeight: z.number(),
    keywordWeight: z.number(),
    vector: z.object({ rank: z.number().int(), similarity: z.number() }).nullable(),
    bm25: z.object({ rank: z.number().int(), score: z.number(), config: z.string() }).nullable(),
    /** Relevance from the reranker (0–1), when one is configured; the order then follows it. */
    rerank: z.number().optional(),
  }),
});
export type SearchHit = z.infer<typeof SearchHit>;

export const SearchResponse = z.object({
  hits: z.array(SearchHit),
  /** Whether a reranker is configured (`RERANK_*`); `rerank: false` in the request then skips it. */
  reranker: z.boolean(),
});
export type SearchResponse = z.infer<typeof SearchResponse>;

/* ---------- Workspaces and group mapping (FR-IAM-03) ---------- */

export const Workspace = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullable(),
  /** Added to the system prompt of every chat in the workspace (tone, language, form of the answers). */
  instructions: z.string().max(10000).nullable(),
  /** Questions in this workspace count for the analytics (only while analytics is on for the instance). */
  analytics: z.boolean().default(false),
  createdAt: z.string(),
});
export type Workspace = z.infer<typeof Workspace>;

export const WorkspaceInput = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  /** Omitted = unchanged. */
  instructions: z.string().max(10000).nullable().optional(),
  /** Omitted = unchanged. */
  analytics: z.boolean().optional(),
});
export type WorkspaceInput = z.infer<typeof WorkspaceInput>;

/** An IdP group grants a workspace role or an instance role. */
export const GroupMapping = z.object({
  id: z.uuid(),
  idpGroup: z.string().min(1).max(500),
  workspaceId: z.uuid().nullable(),
  workspaceRole: WorkspaceRole.nullable(),
  tenantRole: TenantRole.exclude(['superadmin']).nullable(),
});
export type GroupMapping = z.infer<typeof GroupMapping>;

export const GroupMappingInput = GroupMapping.omit({ id: true }).refine(
  (m) => (m.workspaceId && m.workspaceRole && !m.tenantRole) || (!m.workspaceId && !m.workspaceRole && m.tenantRole),
  { message: 'Either workspaceId + workspaceRole or tenantRole' },
);
export type GroupMappingInput = z.infer<typeof GroupMappingInput>;

/** E-mail address of an invitation; compared in lower case. */
const InviteEmail = z
  .email()
  .max(320)
  .transform((e) => e.trim().toLowerCase());

/** Kind of account: `local` = e-mail address and password in yacRag, `idp` = Keycloak or Entra ID. */
export const AccountKind = z.enum(['local', 'idp']);
export type AccountKind = z.infer<typeof AccountKind>;

/** A workspace with an optional first admin, invited by e-mail. */
export const WorkspaceCreateInput = WorkspaceInput.extend({
  adminEmail: InviteEmail.optional(),
  adminAccount: AccountKind.optional(),
});
export type WorkspaceCreateInput = z.infer<typeof WorkspaceCreateInput>;

/**
 * Invitation into a workspace by e-mail (workspace admins: members and admins). `account` only matters on instances
 * with an identity provider and local accounts; default there: `idp`.
 */
export const InviteInput = z.object({ email: InviteEmail, role: WorkspaceRole, account: AccountKind.optional() });
export type InviteInput = z.infer<typeof InviteInput>;

/** Instance roles a superadmin may grant by e-mail. */
export const GrantableTenantRole = TenantRole.exclude(['superadmin']);
export type GrantableTenantRole = z.infer<typeof GrantableTenantRole>;
export const RoleGrantInput = z.object({
  email: InviteEmail,
  role: GrantableTenantRole,
  account: AccountKind.optional(),
});
export type RoleGrantInput = z.infer<typeof RoleGrantInput>;

/**
 * A grant by e-mail: a workspace role (invitation) or an instance role. It applies to every account whose
 * verified e-mail matches, at login and group sync, next to the group mappings. `config` grants come from
 * `SUPERADMIN_EMAILS` and cannot be revoked in the app.
 */
export interface Invite {
  id: string;
  email: string;
  workspaceId: string | null;
  role: WorkspaceRole | null;
  tenantRole: TenantRole | null;
  invitedBy: string;
  createdAt: string;
  /** Account that logged in with this verified e-mail; null = not yet. */
  userName: string | null;
  source: 'invite' | 'config';
  /** Kind of account the invitation is for; null = from before local accounts. */
  account: AccountKind | null;
}

/** New password of a local account; the rules beyond the length are checked by the API. */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

/** Outcome of an invitation: the stored grant and what happened to the IdP account. */
export interface InviteResult {
  invite: Invite;
  /** existing: account exists; created: account created now; unmanaged: platform cannot create accounts; failed: see message. */
  account: 'existing' | 'created' | 'unmanaged' | 'failed';
  mailSent: boolean;
  message: string | null;
  /** Invitation link of a local account when no mail went out; only super admins get it. */
  link?: string | null;
}

/** A password reset started by a super admin; `link` only when no mail went out. */
export interface ResetLinkResult {
  mailSent: boolean;
  message: string | null;
  link: string | null;
}

/** Outgoing mail as the settings page shows it; never the password. */
export interface MailState {
  available: boolean;
  host: string | null;
  port: number;
  security: 'starttls' | 'tls' | 'none';
  user: string | null;
  from: string | null;
  localAccounts: boolean;
  signupDomains: string[];
}

export const MembershipRow = z.object({
  userId: z.string(),
  userName: z.string(),
  workspaceId: z.uuid(),
  role: WorkspaceRole,
  syncedAt: z.string(),
});
export type MembershipRow = z.infer<typeof MembershipRow>;

/* ---------- Connectors (FR-CON, FR-ADM) ---------- */

export const ChunkingConfig = z.object({
  strategy: ChunkStrategy.default('auto'),
  size: z.number().int().min(100).max(20000).optional(),
  overlap: z.number().int().min(0).max(5000).optional(),
  unit: z.enum(['chars', 'tokens']).optional(),
  threshold: z.number().min(0).max(1).optional(),
  seconds: z.number().int().min(5).max(3600).optional(),
});
export type ChunkingConfig = z.infer<typeof ChunkingConfig>;

/** A rule inside a source: path pattern or file type → chunking (FR-ING-02b). */
export const ChunkingRule = z.object({
  match: z.object({ pathGlob: z.string().optional(), filetype: Filetype.optional() }),
  chunking: ChunkingConfig,
});
export type ChunkingRule = z.infer<typeof ChunkingRule>;

export const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Farbe als #rrggbb');

/** Fonts of the interface; only locally installed fonts are used, nothing is loaded from outside. */
export const APPEARANCE_FONTS = ['standard', 'open-sans', 'arial'] as const;

/**
 * Look of the whole instance (setting `appearance`): primary and link colour per theme, font and corners. null =
 * the built-in value. The primary colours of a knowledge base go over these while it is active.
 */
export const Appearance = z.object({
  accentLight: HexColor.nullable().default(null),
  accentDark: HexColor.nullable().default(null),
  linkLight: HexColor.nullable().default(null),
  linkDark: HexColor.nullable().default(null),
  font: z.enum(APPEARANCE_FONTS).default('standard'),
  corners: z.enum(['rounded', 'square']).default('rounded'),
});
export type Appearance = z.infer<typeof Appearance>;

/** Source types whose originals can be kept in the platform's S3 (`keepCopy`); wiki, push API and agent already are. */
export const KEEP_COPY_TYPES = [
  'sharepoint',
  'bookstack',
  'web',
  's3',
  'folder',
  'git',
  'moodle',
  'webdav',
] as const satisfies readonly SourceType[];

export const ConnectorInput = z.object({
  name: z.string().min(1).max(200),
  type: SourceType.exclude(['wiki', 'api', 'upload']),
  /** Type-specific settings (path, bucket, URL …). Secrets go into `secrets`, never back out. */
  config: z.record(z.string(), z.unknown()),
  secrets: z.record(z.string(), z.string()).optional(),
  workspaceIds: z.array(z.uuid()).min(1),
  /** FR-ADM-03: the admin confirms that every member of these workspaces may read the content. */
  confirmReadableByAll: z.literal(true),
  /** Minutes between runs; 0 = once (only when created and by hand), else 5 to 10080. */
  scheduleMinutes: z
    .number()
    .int()
    .min(0)
    .max(10080)
    .refine((m) => m === 0 || m >= 5, 'Intervall 0 (einmalig) oder mindestens 5 Minuten')
    .default(15),
  /**
   * Cron expression (5 fields, instance time zone `scheduleTimezone`); when set it replaces `scheduleMinutes`.
   * null = the interval applies.
   */
  scheduleCron: z
    .string()
    .trim()
    .max(100)
    .nullable()
    .default(null)
    .superRefine((v, ctx) => {
      const problem = v ? cronProblem(v) : null;
      if (problem) ctx.addIssue({ code: 'custom', message: problem });
    })
    .transform((v) => v || null),
  /** null = back to the instance default. */
  chunking: ChunkingConfig.nullable().optional(),
  chunkingRules: z.array(ChunkingRule).optional(),
  paused: z.boolean().default(false),
  /** Colour of the source in lists and citations (`#rrggbb`); null = default colour. */
  color: HexColor.nullable().optional(),
  /**
   * Keep a copy of every original in the platform's S3 (`copies/<id>/`), mirrored: it follows changes and goes when
   * the document goes. Switching it off deletes the copies. Only for KEEP_COPY_TYPES.
   */
  keepCopy: z.boolean().default(false),
});
export type ConnectorInput = z.infer<typeof ConnectorInput>;

/**
 * Creating a source: `ConnectorInput` plus the knowledge bases (not the standard one, which holds every source) it
 * goes into before its first sync. They must belong to one of `workspaceIds`.
 */
export const ConnectorCreate = ConnectorInput.extend({
  kbIds: z.array(z.uuid()).max(50).default([]),
});
export type ConnectorCreate = z.infer<typeof ConnectorCreate>;

export const Connector = z.object({
  id: z.uuid(),
  name: z.string(),
  type: SourceType,
  config: z.record(z.string(), z.unknown()),
  hasSecrets: z.boolean(),
  workspaceIds: z.array(z.uuid()),
  scheduleMinutes: z.number().int(),
  scheduleCron: z.string().nullable().default(null),
  chunking: ChunkingConfig.nullable(),
  chunkingRules: z.array(ChunkingRule),
  paused: z.boolean(),
  color: HexColor.nullable(),
  keepCopy: z.boolean().default(false),
  /** A webhook token is set: `POST /api/hooks/sources/<id>` with it starts a sync. */
  webhook: z.boolean().default(false),
  /**
   * A workspace admin set up the connection: the server reaches only public addresses for it (no internal network,
   * no server folders, no platform S3 keys). A tenant admin saving the connection clears it.
   */
  publicOnly: z.boolean().default(false),
  createdAt: z.string(),
});
export type Connector = z.infer<typeof Connector>;

/** Answer to creating or rotating a source's webhook; the token is shown once and stored only as a hash. */
export const SourceWebhook = z.object({ url: z.string(), token: z.string() });
export type SourceWebhook = z.infer<typeof SourceWebhook>;

export const SyncRun = z.object({
  connectorId: z.string(),
  status: SyncStatus,
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  added: z.number().int(),
  updated: z.number().int(),
  deleted: z.number().int(),
  failed: z.number().int(),
  skippedRuns: z.number().int(),
  /** Items listed by the running (or last) sync so far. */
  checked: z.number().int(),
  /** Documents of the source when the run started; an estimate of its size, null before the first run. */
  expected: z.number().int().nullable(),
  message: z.string().nullable(),
  documents: z.number().int(),
});
export type SyncRun = z.infer<typeof SyncRun>;

/* ---------- Service keys (FR-IAM-14, FR-IAM-15) ---------- */

export const ServiceKeyInput = z
  .object({
    name: z.string().min(1).max(200),
    /** Bound workspaces, or `allWorkspaces` (also future ones). */
    workspaceIds: z.array(z.uuid()).default([]),
    allWorkspaces: z.boolean().default(false),
    scopes: z.array(ServiceKeyScope).min(1),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .refine((k) => k.allWorkspaces || k.workspaceIds.length > 0, { message: 'workspaceIds or allWorkspaces' })
  .refine((k) => !(k.allWorkspaces && k.workspaceIds.length > 0), { message: 'Not both' });
export type ServiceKeyInput = z.infer<typeof ServiceKeyInput>;

export const ServiceKey = z.object({
  id: z.uuid(),
  name: z.string(),
  prefix: z.string(),
  workspaceIds: z.array(z.uuid()),
  allWorkspaces: z.boolean(),
  scopes: z.array(ServiceKeyScope),
  expiresAt: z.string(),
  createdAt: z.string(),
  createdBy: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});
export type ServiceKey = z.infer<typeof ServiceKey>;

/** Answer on creation: the only time the plain key is shown. */
export const ServiceKeyCreated = ServiceKey.extend({ key: z.string() });
export type ServiceKeyCreated = z.infer<typeof ServiceKeyCreated>;

/**
 * Personal MCP key: a person creates it for their own AI clients. It acts with that person's current rights and
 * only at the MCP server, never at REST.
 */
export const PersonalKeyInput = z.object({
  name: z.string().trim().min(1).max(100),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type PersonalKeyInput = z.infer<typeof PersonalKeyInput>;

export const PersonalKey = z.object({
  id: z.uuid(),
  name: z.string(),
  prefix: z.string(),
  expiresAt: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});
export type PersonalKey = z.infer<typeof PersonalKey>;

/** Answer on creation: the only time the plain key is shown. */
export const PersonalKeyCreated = PersonalKey.extend({ key: z.string() });
export type PersonalKeyCreated = z.infer<typeof PersonalKeyCreated>;

/* ---------- Push API (FR-CON-16) ---------- */

/** Maximum size of one pushed file. */
export const PUSH_MAX_BYTES = 25 * 1024 * 1024;

export const PushMetadata = z.object({
  title: z.string().min(1).max(500).optional(),
  uri: z.string().max(2000).optional(),
  path: z.string().max(2000).optional(),
  author: z.array(z.object({ name: z.string() })).optional(),
  owner: z.string().max(200).optional(),
  documentType: z.string().max(100).optional(),
  keywords: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  validUntil: z.iso.date().optional(),
  timestamp: z.iso.datetime({ offset: true }).optional(),
  version: z.string().max(200).optional(),
  metatags: z.record(z.string(), z.string()).optional(),
});
export type PushMetadata = z.infer<typeof PushMetadata>;

/** Where the push API puts a document: „Uploads“ (Dokumente; media also under Medien), media only, or the wiki. */
export const PushTarget = z.enum(['dokumente', 'medien', 'wiki']);
export type PushTarget = z.infer<typeof PushTarget>;

/** Query of `PUT /api/push/{ws}/items/{externalId}`: target and, for `wiki`, the space (ID or slug). */
export const PushQuery = z.object({
  target: PushTarget.default('dokumente'),
  space: z.string().min(1).max(200).optional(),
});
export type PushQuery = z.infer<typeof PushQuery>;

export const PushAccepted = z.object({ documentKey: z.string(), jobId: z.string().nullable(), unchanged: z.boolean() });
export type PushAccepted = z.infer<typeof PushAccepted>;

export const PushStatus = z.object({
  externalId: z.string(),
  status: z.enum(['pending', 'indexed', 'skipped', 'blocked', 'failed', 'unknown']),
  documentId: z.uuid().nullable(),
  message: z.string().nullable(),
  indexedAt: z.string().nullable(),
  /** Where the item lies; `api` for items pushed before targets existed (source „Push-API“). */
  target: z.enum(['dokumente', 'medien', 'wiki', 'api']).optional(),
});
export type PushStatus = z.infer<typeof PushStatus>;

/** Ingest jobs of uploads (`jobId` of the upload answer) whose indexing the upload bar follows. */
export const UploadStatusInput = z.object({ jobIds: z.array(z.uuid()).min(1).max(100) });
export type UploadStatusInput = z.infer<typeof UploadStatusInput>;

/** Upload from a URL (media page): http(s) only; the server checks that the address is public. */
export const UploadUrlInput = z.object({
  url: z
    .url()
    .max(2000)
    .refine((u) => /^https?:\/\//i.test(u), 'Nur http- und https-Adressen'),
  /** File name in „Uploads“; default: from the download. */
  name: z.string().trim().min(1).max(200).optional(),
  /** Folder in „Uploads“ (`folder/name`); none = top level. */
  folder: z.string().trim().min(1).max(500).optional(),
});
export type UploadUrlInput = z.infer<typeof UploadUrlInput>;

/** How far the indexing of one upload got; `unknown` for jobs of other workspaces or long gone. */
export const UploadJobState = z.object({
  jobId: z.string(),
  state: z.enum(['waiting', 'running', 'done', 'failed', 'unknown']),
  message: z.string().nullable(),
});
export type UploadJobState = z.infer<typeof UploadJobState>;

/* ---------- Knowledge bases ---------- */

/** A named part of a workspace: some of its sources and wiki spaces. The chat can switch each one on and off. */
export const KnowledgeBase = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  name: z.string(),
  /** Connector IDs (`list_sources`), without the built-in wiki: wiki content comes in through `wikiSpaceIds`. */
  sourceIds: z.array(z.string()),
  wikiSpaceIds: z.array(z.uuid()),
  /** Folders of sources (path prefix, `/`-separated, without leading or trailing slash); the whole subtree counts. */
  folders: z.array(z.object({ sourceId: z.string(), path: z.string() })),
  /** Background colour of its chip (`#rrggbb`); the text colour follows automatically. null = the theme's default. */
  color: HexColor.nullable().default(null),
  /**
   * The workspace's standard knowledge base (its ID is the workspace ID). It holds no lists: it always contains
   * everything in the workspace, also sources added later. It can be renamed, not deleted.
   */
  isDefault: z.boolean().default(false),
  /**
   * Questions asked with this knowledge base chosen count for the analytics (only while analytics is on for the
   * instance). The standard knowledge base follows the workspace's switch instead.
   */
  analytics: z.boolean().default(false),
  /** Shown top left while this knowledge base is the active one; null = the product name. */
  title: z.string().nullable().default(null),
  /** Primary colour of the interface while it is active, for the light and the dark theme; null = the theme's own. */
  accentLight: HexColor.nullable().default(null),
  accentDark: HexColor.nullable().default(null),
  createdAt: z.string(),
});
export type KnowledgeBase = z.infer<typeof KnowledgeBase>;

/** Name of a new workspace's standard knowledge base. */
export const DEFAULT_KB_NAME = 'Alle Inhalte';

export const KbFolder = z.object({
  sourceId: z.string().min(1).max(100),
  path: z
    .string()
    .trim()
    .transform((p) => p.replace(/^\/+|\/+$/g, ''))
    .pipe(z.string().min(1).max(1000)),
});
export type KbFolder = z.infer<typeof KbFolder>;

/**
 * A knowledge base without sources, folders and wiki spaces (never the standard one): it may be set up first and
 * filled later, but the chat and the MCP list do not offer it, since it would find nothing.
 */
export const isEmptyKb = (k: {
  isDefault: boolean;
  sourceIds: unknown[];
  wikiSpaceIds: unknown[];
  folders: unknown[];
}) => !k.isDefault && !k.sourceIds.length && !k.wikiSpaceIds.length && !k.folders.length;

/** Sources, folders and wiki spaces count only for knowledge bases other than the standard one (checked there). */
export const KnowledgeBaseInput = z.object({
  workspaceId: z.uuid(),
  name: z.string().trim().min(1).max(100),
  sourceIds: z.array(z.string().min(1).max(100)).max(200).default([]),
  wikiSpaceIds: z.array(z.uuid()).max(200).default([]),
  folders: z.array(KbFolder).max(500).default([]),
  color: HexColor.nullable().default(null),
  analytics: z.boolean().default(false),
  title: z
    .string()
    .trim()
    .max(100)
    .nullable()
    .default(null)
    .transform((v) => v || null),
  accentLight: HexColor.nullable().default(null),
  accentDark: HexColor.nullable().default(null),
});
export type KnowledgeBaseInput = z.infer<typeof KnowledgeBaseInput>;

/* ---------- Wiki (FR-WIK) ---------- */

export const WikiSpace = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  name: z.string(),
  slug: z.string(),
  createdAt: z.string(),
});
export type WikiSpace = z.infer<typeof WikiSpace>;

export const WikiSpaceInput = z.object({
  workspaceId: z.uuid(),
  name: z.string().min(1).max(200),
  slug: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9][a-z0-9-]*$/),
});
export type WikiSpaceInput = z.infer<typeof WikiSpaceInput>;

export const WikiPageSummary = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  path: z.string(),
  title: z.string(),
  version: z.number().int(),
  updatedAt: z.string(),
  updatedBy: z.string(),
});
export type WikiPageSummary = z.infer<typeof WikiPageSummary>;

export const WikiPage = WikiPageSummary.extend({
  /** Markdown body without frontmatter. */
  content: z.string(),
  /** Standard attributes from the frontmatter (FR-WIK-01). */
  attributes: z.record(z.string(), z.unknown()),
  etag: z.string(),
  backlinks: z.array(z.object({ id: z.uuid(), path: z.string(), title: z.string() })),
  /** The stored Markdown of the current version is missing in S3 (storage moved or emptied); `content` is empty then. */
  fileMissing: z.boolean().default(false),
});
export type WikiPage = z.infer<typeof WikiPage>;

/** Path of the start page every wiki space has; it is created with the space and cannot be deleted or moved. */
export const WIKI_HOME_PATH = 'index';

export const WikiPageInput = z.object({
  /** Folder path and page name, e.g. `prozesse/urlaub`. */
  path: z
    .string()
    .min(1)
    .max(500)
    .regex(/^[^/][^\0]*[^/]$|^[^/]$/),
  title: z.string().min(1).max(500),
  content: z.string().max(2_000_000),
  attributes: z.record(z.string(), z.unknown()).optional(),
});
export type WikiPageInput = z.infer<typeof WikiPageInput>;

/** One segment of a wiki path (folder or page name): no slash, not empty, no leading dot. */
const WikiName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^/.\0][^/\0]*$/, 'Name ohne „/“ und nicht mit „.“ am Anfang');
const WikiPath = z
  .string()
  .min(1)
  .max(500)
  .refine((p) => p.split('/').every((x) => WikiName.safeParse(x).success), 'Ungültiger Pfad');

export const WikiFolderInput = z.object({ path: WikiPath });
export type WikiFolderInput = z.infer<typeof WikiFolderInput>;

/** Moves or renames a page or folder with everything below it; `title` renames the page at `from`. */
export const WikiMoveInput = z.object({ from: WikiPath, to: WikiPath, title: z.string().min(1).max(500).optional() });
export type WikiMoveInput = z.infer<typeof WikiMoveInput>;

/** `Urlaub & Reisen` → `urlaub-reisen`: the name a page gets in its path from its title. */
export function wikiSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-');
  return trimChars(slug, '-').slice(0, 120) || 'seite';
}

export const WikiVersion = z.object({
  version: z.number().int(),
  author: z.string(),
  createdAt: z.string(),
  title: z.string(),
  deleted: z.boolean(),
});
export type WikiVersion = z.infer<typeof WikiVersion>;

/* ---------- Chat (FR-CHT) ---------- */

export const ChatRequest = z.object({
  chatId: z.uuid().optional(),
  message: z.string().min(1).max(20000),
  filters: SearchFilters.optional(),
  /** Workspace chosen in the top bar; a new chat belongs to it (null = all workspaces). */
  workspaceId: z.uuid().nullable().optional(),
  /** Language model for this answer, one of `GET /api/chat/models`; missing = the chat's model, else the default. */
  model: z.string().min(1).max(200).optional(),
});
export type ChatRequest = z.infer<typeof ChatRequest>;

/**
 * Whether a model of the provider's list can answer in the chat: embedding, rerank, speech, image and moderation
 * models (which `GET /models` of LiteLLM, OpenAI or Ollama lists too) are left out when every model is offered.
 */
export function isChatModel(id: string): boolean {
  return !/embed|rerank|whisper|transcri|tts|speech|audio|dall-e|image|moderation|bge-|e5-/i.test(id);
}

/** `GET /api/chat/models`: the models the chat offers and the one a new chat starts with. */
export const ChatModels = z.object({
  /** False without a language model (answers are then passages from the sources). */
  available: z.boolean(),
  default: z.string().nullable(),
  models: z.array(z.string()),
});
export type ChatModels = z.infer<typeof ChatModels>;

export const Citation = z.object({
  n: z.number().int(),
  documentId: z.uuid(),
  /** The chunk the hit came from; lets a later question of the chat read the same passage again. */
  chunkId: z.string().optional(),
  title: z.string(),
  uri: z.string(),
  snippet: z.string(),
  position: ChunkPosition,
  /** The source (connector) the document comes from; missing on answers stored before sources had colours. */
  source: z
    .object({ id: z.string(), type: z.string(), name: z.string().nullable(), color: HexColor.nullable() })
    .optional(),
});
export type Citation = z.infer<typeof Citation>;

export const ChatSummary = z.object({
  id: z.uuid(),
  title: z.string(),
  pinned: z.boolean(),
  updatedAt: z.string(),
  /** Workspace the chat was started in; null = all workspaces. */
  workspaceId: z.string().nullable(),
  /** Knowledge bases chosen in any of its questions (empty = asked across everything); groups the chat in the sidebar. */
  kbIds: z.array(z.string()).default([]),
});
export type ChatSummary = z.infer<typeof ChatSummary>;

/** Rating of one answer by the person who asked: thumbs up or down, optionally with a comment. */
export const ChatFeedback = z.object({
  rating: z.enum(['up', 'down']),
  comment: z.string().nullable(),
});
export type ChatFeedback = z.infer<typeof ChatFeedback>;

/** `PUT /api/chats/:id/messages/:messageId/feedback`; `rating: null` takes the rating back. */
export const ChatFeedbackInput = z.object({
  rating: z.enum(['up', 'down']).nullable(),
  comment: z.string().trim().max(1000).nullable().optional(),
});
export type ChatFeedbackInput = z.infer<typeof ChatFeedbackInput>;

export const ChatMessage = z.object({
  id: z.uuid(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  citations: z.array(Citation),
  createdAt: z.string(),
  /** Answers only: the asker's rating; null = not rated. */
  feedback: ChatFeedback.nullable().default(null),
  /** Answers only: the language model that wrote it; null on answers stored before models could be chosen. */
  model: z.string().nullable().default(null),
  /** Answers only: the searches the model ran, each with the numbers of its hits. */
  searches: z.array(z.object({ query: z.string(), hits: z.array(z.number().int()) })).default([]),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

/** One answer in the analytics: question and answer without the person who asked (anonymous by design). */
export const AnalyticsAnswer = z.object({
  id: z.uuid(),
  workspaceId: z.string().nullable(),
  askedAt: z.string(),
  question: z.string(),
  answer: z.string(),
  /** Titles of the cited documents, in citation order. */
  sources: z.array(z.object({ n: z.number().int(), documentId: z.uuid(), title: z.string() })),
  notFound: z.boolean(),
  /** Category the language model chose from the instance's analytics categories; null = not categorized yet. */
  category: z.string().nullable(),
  feedback: ChatFeedback.nullable(),
});
export type AnalyticsAnswer = z.infer<typeof AnalyticsAnswer>;

export const AnalyticsResult = z.object({
  items: z.array(AnalyticsAnswer),
  total: z.number().int(),
  /** Counts over the whole filtered period, not only the page. */
  summary: z.object({
    answers: z.number().int(),
    up: z.number().int(),
    down: z.number().int(),
    notFound: z.number().int(),
    uncategorized: z.number().int(),
    /** Answers per category in the filtered period (without the category filter). */
    categories: z.array(z.object({ name: z.string(), count: z.number().int() })),
  }),
});
export type AnalyticsResult = z.infer<typeof AnalyticsResult>;

/* ---------- Drafts (FR-DOC) ---------- */

export const Draft = z.object({
  id: z.uuid(),
  title: z.string(),
  version: z.number().int(),
  content: z.string(),
  chatId: z.uuid().nullable(),
  wikiPageId: z.uuid().nullable(),
  changedSinceAdoption: z.boolean(),
  updatedAt: z.string(),
  expiresAt: z.string(),
  /** Workspace the draft was made in; it can only go into a wiki of that workspace. Null = any of the person's. */
  workspaceId: z.string().nullable(),
});
export type Draft = z.infer<typeof Draft>;

/* ---------- Audit ---------- */

export const AuditEntry = z.object({
  id: z.string(),
  at: z.string(),
  actor: z.string(),
  actorType: z.enum(['user', 'local_admin', 'service_key', 'mcp_client', 'system']),
  action: z.string(),
  target: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
});
export type AuditEntry = z.infer<typeof AuditEntry>;
