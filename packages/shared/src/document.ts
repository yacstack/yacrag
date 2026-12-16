import { z } from 'zod';
import { ChunkChosenBy, ChunkStrategy, DocumentStatus, Filetype, SourceType } from './enums.ts';

/** A person as author (A01): name and, where known, the IdP ID. */
export const Person = z.object({ name: z.string().min(1).max(200), idpId: z.string().max(200).optional() });
export type Person = z.infer<typeof Person>;

/** A reference to another document (A04). */
export const Reference = z.object({
  target: z.string().min(1).max(2000),
  kind: z.enum(['wikilink', 'link', 'attachment', 'citation']),
  documentId: z.uuid().nullable().optional(),
  dead: z.boolean().optional(),
});
export type Reference = z.infer<typeof Reference>;

/** A keyword (A06) with its origin: from the source, by the AI (`auto`) or set by hand. */
export const Tag = z.object({
  concept: z.string().min(1).max(200),
  origin: z.enum(['auto', 'source', 'manual']),
});
export type Tag = z.infer<typeof Tag>;

/** Origin of a document (A08). `uri` must open the original: a citation without one is none. */
export const Source = z.object({
  type: SourceType,
  id: z.string().min(1),
  externalId: z.string().min(1).max(1000),
  uri: z.string().max(2000),
  path: z.string().max(2000).optional(),
});
export type Source = z.infer<typeof Source>;

/** Chunking used for a document (A25). */
export const Chunking = z.object({
  strategy: ChunkStrategy,
  params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).default({}),
  chosenBy: ChunkChosenBy,
});
export type Chunking = z.infer<typeof Chunking>;

/**
 * The standard attributes of every document (5.11, A01–A25). Same names in the database, frontmatter,
 * REST and MCP (FR-ATT). Processing data (status, extractor, chunk count) is not part of it (FR-ATT-01a).
 */
export const DocumentAttributes = z.object({
  id: z.uuid(),
  parentId: z.uuid().nullable(),
  title: z.string().min(1).max(500),
  summary: z.string().max(2000).nullable(),
  language: z.string().min(2).max(3),
  mimeType: z.string().max(200),
  filetype: Filetype,
  author: z.array(Person),
  modifiedBy: z.string().max(200).nullable(),
  owner: z.string().max(200).nullable(),
  version: z.string().min(1).max(200),
  timestamp: z.iso.datetime({ offset: true }),
  createdAt: z.iso.datetime({ offset: true }).nullable(),
  indexedAt: z.iso.datetime({ offset: true }),
  validUntil: z.iso.date().nullable(),
  references: z.array(Reference),
  tags: z.array(Tag),
  keywords: z.array(z.string().max(200)),
  source: Source,
  metatags: z.record(z.string(), z.string()),
  workspaceIds: z.array(z.uuid()).min(1),
  documentType: z.string().min(1).max(100),
  status: DocumentStatus,
  contentHash: z.string().length(64),
  chunking: Chunking,
});
export type DocumentAttributes = z.infer<typeof DocumentAttributes>;

/** Attributes a member may change by hand (FR-ATT-10). Admins may also change `status` and `chunking`. */
export const DocumentPatch = z.object({
  tags: z.array(z.string().min(1).max(200)).optional(),
  keywords: z.array(z.string().min(1).max(200)).optional(),
  documentType: z.string().min(1).max(100).optional(),
  summary: z.string().max(2000).optional(),
  validUntil: z.iso.date().nullable().optional(),
  owner: z.string().max(200).nullable().optional(),
  status: DocumentStatus.optional(),
  chunking: Chunking.omit({ chosenBy: true }).optional(),
});
export type DocumentPatch = z.infer<typeof DocumentPatch>;
