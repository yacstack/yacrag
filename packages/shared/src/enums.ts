import { z } from 'zod';

/** Where a document comes from (A08 `source.type`). */
export const SOURCE_TYPES = [
  'sharepoint',
  'bookstack',
  'web',
  's3',
  'wiki',
  'folder',
  'git',
  'agent',
  'api',
  'upload',
  'moodle',
  'webdav',
] as const;
/** Built-in sources of every workspace (wiki, push API, uploads from the UI); they follow their workspace. */
export const BUILTIN_SOURCE_TYPES = ['wiki', 'api', 'upload'] as const;
export const SourceType = z.enum(SOURCE_TYPES);
/**
 * Sources whose originals are local files (uploads, push API, agent, S3, folders, Git). Their address (`s3://…`, a
 * bucket URL, a path) is never shown as a link; the original opens only through `/api/documents/:id/file`, which
 * checks the person's rights, or through the document page.
 */
export const LOCAL_SOURCE_TYPES: readonly string[] = ['upload', 'api', 'agent', 's3', 'folder', 'git'];
/** The source address if it may be linked as the original (an external system that checks access itself), else ''. */
export const linkableSourceUri = (type: string, uri: string) =>
  LOCAL_SOURCE_TYPES.includes(type) || !/^https?:\/\//i.test(uri) ? '' : uri;
/**
 * Experimental source types: they work but are not proven in production yet. Only super admins see, create and
 * configure them.
 */
/** Source types an admin sets up; the super admin can switch each of them off for the whole instance. */
export const SWITCHABLE_SOURCE_TYPES = [
  'sharepoint',
  's3',
  'bookstack',
  'web',
  'folder',
  'git',
  'agent',
  'moodle',
  'webdav',
] as const;
/** Source types whose connector lives in the `ee/` folder; a build without it cannot create or sync them. */
export const EE_SOURCE_TYPES: readonly string[] = ['sharepoint'];
export const EXPERIMENTAL_SOURCE_TYPES: readonly string[] = ['moodle', 'webdav'];
export const isExperimentalSourceType = (type: string) => EXPERIMENTAL_SOURCE_TYPES.includes(type);
export type SourceType = z.infer<typeof SourceType>;

/** Normalised file types (A05). Recognised from content, not only from the extension. */
export const FILETYPES = [
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'md',
  'html',
  'txt',
  'csv',
  'png',
  'jpg',
  'gif',
  'webp',
  'mp3',
  'mp4',
  'other',
] as const;
export const Filetype = z.enum(FILETYPES);
export type Filetype = z.infer<typeof Filetype>;

/** Document status (A23). Archived documents are not searched by default. */
export const DocumentStatus = z.enum(['active', 'draft', 'archived']);
export type DocumentStatus = z.infer<typeof DocumentStatus>;

/** Start list of document types (A22, Q19). Extensible per tenant (FR-ATT-05). */
export const DEFAULT_DOCUMENT_TYPES = [
  'Richtlinie',
  'Anleitung',
  'Protokoll',
  'Vertrag',
  'Angebot',
  'Rechnung',
  'Präsentation',
  'Notiz',
  'Sonstiges',
] as const;

/** Chunking strategies (FR-ING-02). */
export const CHUNK_STRATEGIES = [
  'auto',
  'structure',
  'fixed',
  'sentence',
  'semantic',
  'page',
  'table',
  'time',
  'whole',
  'hierarchical',
] as const;
export const ChunkStrategy = z.enum(CHUNK_STRATEGIES);
export type ChunkStrategy = z.infer<typeof ChunkStrategy>;

/** Level at which a chunking strategy was chosen (A25 `chosenBy`, FR-ING-02b). */
export const ChunkChosenBy = z.enum(['auto', 'instance', 'source', 'rule', 'document']);
export type ChunkChosenBy = z.infer<typeof ChunkChosenBy>;

/** Workspace roles (FR-IAM-05). */
export const WorkspaceRole = z.enum(['member', 'admin']);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

/** Instance-wide roles (FR-IAM-05). `superadmin` is only the local admin (FR-IAM-13). */
/**
 * Instance roles. `workspace_creator` may create workspaces and becomes their admin. `superadmin` is the local
 * admin and the people in `SUPERADMIN_EMAILS`; no group mapping or invitation grants it.
 */
export const TenantRole = z.enum(['tenant_admin', 'workspace_creator', 'superadmin']);
export type TenantRole = z.infer<typeof TenantRole>;

/** Scopes of a service key (FR-IAM-14). */
export const SERVICE_KEY_SCOPES = ['search:read', 'wiki:read', 'wiki:write', 'ingest:write', 'mcp'] as const;
export const ServiceKeyScope = z.enum(SERVICE_KEY_SCOPES);
export type ServiceKeyScope = z.infer<typeof ServiceKeyScope>;

/** Connector sync status, kept apart from errors (FR-ADM-02). */
export const SyncStatus = z.enum([
  'idle',
  'running',
  'ok',
  'unreachable',
  'reauth_required',
  'error',
  'paused',
  'cancelled',
]);
export type SyncStatus = z.infer<typeof SyncStatus>;

/** Processing status of a document (FR-ATT-01a). Internal, never in REST/MCP document payloads. */
export const ProcessingStatus = z.enum(['indexed', 'skipped', 'blocked', 'failed', 'unreachable', 'pending']);
export type ProcessingStatus = z.infer<typeof ProcessingStatus>;

/** Status of an MCP task (FR-MCP-08). */
export const TaskStatus = z.enum(['working', 'input_required', 'completed', 'failed', 'cancelled']);
export type TaskStatus = z.infer<typeof TaskStatus>;
