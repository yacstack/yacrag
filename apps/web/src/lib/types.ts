/** Response shapes of the API that are not (fully) described in `@yacrag/shared`. */
import type {
  Connector,
  SyncRun,
  TenantRole,
  WorkspaceRole,
  ServiceKeyScope,
  ChatMessage,
  DocumentAttributes,
  Prompts,
} from '@yacrag/shared';

export type {
  AccountKind,
  GrantableTenantRole,
  Invite,
  InviteResult,
  MailState,
  ResetLinkResult,
  TenantRole,
} from '@yacrag/shared';

/** `GET /api/build`: the deployed version. */
export interface BuildInfo {
  version: string;
  commit: string | null;
  builtAt: string | null;
  startedAt: string;
}

export interface AuthConfig {
  instanceName: string;
  /** `server` today; `local` for yacRag Local (one person, no login). */
  edition: 'server';
  /** Source code of the running version, linked for everyone (AGPL section 13). */
  sourceCodeUrl: string;
  oidc: { provider: string } | null;
  /** Sign-in with a password: the local admin, and local accounts with their address. */
  password: boolean;
  /** Accounts with e-mail address and password (`LOCAL_ACCOUNTS`). */
  accounts: boolean;
  /** People may register themselves. */
  signup: boolean;
  /** "Forgot password" can send a mail. */
  resetByMail: boolean;
}

export interface MeResponse {
  id: string;
  name: string;
  email: string | null;
  method: 'oidc' | 'password';
  kind: 'user' | 'local_admin' | 'service_key';
  tenantRoles: TenantRole[];
  workspaces: { id: string; name: string; role: WorkspaceRole }[];
  scopes: ServiceKeyScope[] | null;
}

export interface AdminWorkspace {
  id: string;
  name: string;
  description: string | null;
  /** Added to the system prompt of every chat in the workspace. */
  instructions: string | null;
  /** Questions in this workspace count for the analytics (while analytics is on for the instance). */
  analytics?: boolean;
  createdAt: string;
  members: number;
}

export interface WorkspaceMember {
  userId: string;
  userName: string;
  workspaceId: string;
  role: WorkspaceRole;
}

export interface AdminUser {
  id: string;
  name: string;
  email: string | null;
  method: 'oidc' | 'password';
  disabled: boolean;
  lastLoginAt: string | null;
}

export type ConnectorWithSync = Connector & { sync: SyncRun };

/** One sync run with what happened in it (`GET /api/admin/connectors/:id/runs/:runId`). */
export interface SyncRunDetail {
  run: SyncRunRow;
  documents: { id: string; title: string; uri: string; external_id: string; indexed_at: string }[];
  log: { at: string; external_id: string | null; level: 'info' | 'warn' | 'error'; message: string }[];
}

export interface SyncRunRow {
  id: string | number;
  connector_id: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  added: number;
  updated: number;
  deleted: number;
  failed: number;
  message: string | null;
}

export interface ProcessingLogRow {
  at: string;
  external_id: string | null;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface PushStatus {
  subscriptions: number;
  expiresAt: string | null;
  checkedAt: string;
  error: string | null;
}

export type ConnectorDetail = ConnectorWithSync & {
  runs: SyncRunRow[];
  log: ProcessingLogRow[];
  /** Set when the source has a webhook token. */
  webhookUrl: string | null;
  /** Graph subscriptions of a SharePoint source with push; null if it never had any. */
  push: PushStatus | null;
};

export interface ConnectorTestResult {
  ok: boolean;
  message: string;
}

export interface InstanceSettings {
  documentTypes: string[];
  /** Labels of the document types per UI language, display only; missing = the stored name. */
  documentTypeLabels?: import('@yacrag/shared').DocumentTypeLabels;
  chunking: Record<string, unknown> | null;
  metatagBlocklist: string[];
  chatRetentionDays: number;
  /** Analytics of chat questions for the instance; off by default. */
  analyticsEnabled?: boolean;
  /** Categories the AI sorts chat questions into (analytics). */
  analyticsCategories?: string[];
  /** Display name of the instance; null = `INSTANCE_NAME` (super admin). */
  instanceName?: string | null;
  /** Domains sources of workspace admins may use; empty = every public domain (super admin). */
  sourceDomainAllow?: string[];
  /** Domains sources of workspace admins may never use (super admin). */
  sourceDomainDeny?: string[];
  /** Source types switched off for the whole instance (super admin). */
  sourceTypesDisabled?: string[];
  /** Source types this build has no connector for (read only). */
  sourceTypesMissing?: string[];
  /** Time zone of the cron schedules of sources (IANA name). */
  scheduleTimezone?: string;
  /** Look of the interface (tenant admin). */
  appearance?: import('@yacrag/shared').Appearance;
  /** Weights and limits of the hybrid search (tenant admin). */
  hybridSearch?: import('@yacrag/shared').HybridSearch;
  /** Models offered in the chat besides the default; null = every chat model of the provider (tenant admin). */
  chatModels?: string[] | null;
  /** Model a new chat starts with; null = the model of the environment (`LLM_MODEL`). */
  defaultChatModel?: string | null;
  /** System prompt of every chat; empty = none (tenant admin). */
  chatSystemPrompt?: string;
  /** Instructions to the language model (keywords, summary, …); empty = default (tenant admin). */
  prompts?: Partial<Prompts>;
}

export interface TaskRow {
  id: string;
  owner: string;
  kind: string;
  status: 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';
  statusMessage: string | null;
  input: Record<string, unknown>;
  result: unknown;
  error: string | null;
  cancelRequested: boolean;
  ttlMs: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatDetail {
  id: string;
  title: string;
  pinned: boolean;
  /** Workspace the chat was started in; null = all workspaces. */
  workspaceId: string | null;
  /** Language model last used in the chat; null = the default. */
  model: string | null;
  messages: ChatMessage[];
}

export interface DraftSummary {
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

export interface SourceCount {
  connectorId: string;
  sourceType: string;
  count: number;
  name: string;
}

export interface TagCount {
  concept: string;
  count: number;
}

/** A document as `GET /api/documents/:id` returns it (attributes plus processing data). */
export type DocumentDetail = DocumentAttributes & {
  connectorId: string;
  manual: Record<string, unknown>;
  processingStatus: string;
  processingMessage: string | null;
  chunkCount: number;
  extractor: string | null;
  embeddingModel: string | null;
  /** The original lies in the platform's S3 (push, uploads, agent, keepCopy): download and preview work. */
  hasFile?: boolean;
};

export interface DocumentChunk {
  id: string;
  ord: number;
  content: string;
  position: import('@yacrag/shared').ChunkPosition;
  language: string;
}

export interface WikiVersionText {
  version: number;
  path: string;
  title: string;
  content: string;
  attributes: Record<string, unknown>;
}
