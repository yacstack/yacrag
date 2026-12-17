import type { PoolClient } from 'pg';
import {
  tsConfigFor,
  type ChunkPosition,
  type DocumentAttributes,
  type Reference,
  type Tag,
} from '@yacrag/shared';
import type { RagDb } from './client.ts';
import type { RagTx } from './types.ts';
import { folderPattern, type RetrieveScope } from './retriever.ts';

/** A chunk ready to store: text, position and its embedding. */
export interface StoredChunk {
  id: string;
  ord: number;
  content: string;
  context: string | null;
  position: ChunkPosition;
  language: string;
  embedding: number[] | null;
}

/** Processing data kept next to a document, never shown in REST/MCP payloads (FR-ATT-01a). */
export interface ProcessingInfo {
  status: 'indexed' | 'skipped' | 'blocked' | 'failed' | 'pending';
  message?: string | null;
  extractor?: string | null;
  embeddingModel?: string | null;
}

/** A document row as the pipeline and the API read it. */
export interface DocumentRow extends DocumentAttributes {
  connectorId: string;
  manual: Record<string, unknown>;
  processingStatus: string;
  processingMessage: string | null;
  chunkCount: number;
  extractor: string | null;
  embeddingModel: string | null;
}

const vec = (v: number[] | null) => (v ? `[${v.join(',')}]` : null);

const iso = (d: Date | string | null) => (d == null ? null : new Date(d).toISOString());

/** Maps a `documents` row (+ tags) to the standard attributes. */
function toDocument(r: Record<string, unknown>, tags: Tag[]): DocumentRow {
  return {
    id: r.id as string,
    parentId: (r.parent_id as string) ?? null,
    title: r.title as string,
    summary: (r.summary as string) ?? null,
    language: r.language as string,
    mimeType: r.mime_type as string,
    filetype: r.filetype as DocumentAttributes['filetype'],
    author: r.author as DocumentAttributes['author'],
    modifiedBy: (r.modified_by as string) ?? null,
    owner: (r.owner as string) ?? null,
    version: r.version as string,
    timestamp: iso(r.ts as Date)!,
    createdAt: iso(r.created_at_source as Date),
    indexedAt: iso(r.indexed_at as Date)!,
    validUntil: r.valid_until ? String(r.valid_until).slice(0, 10) : null,
    references: r.refs as Reference[],
    tags,
    keywords: r.keywords as string[],
    source: r.source as DocumentAttributes['source'],
    metatags: r.metatags as Record<string, string>,
    workspaceIds: r.workspace_ids as string[],
    documentType: r.document_type as string,
    status: r.status as DocumentAttributes['status'],
    contentHash: r.content_hash as string,
    chunking: r.chunking as DocumentAttributes['chunking'],
    connectorId: r.connector_id as string,
    manual: (r.manual as Record<string, unknown>) ?? {},
    processingStatus: r.processing_status as string,
    processingMessage: (r.processing_message as string) ?? null,
    chunkCount: r.chunk_count as number,
    extractor: (r.extractor as string) ?? null,
    embeddingModel: (r.embedding_model as string) ?? null,
  };
}

async function tagsOf(client: { query: PoolClient['query'] }, ids: string[]): Promise<Map<string, Tag[]>> {
  const map = new Map<string, Tag[]>();
  if (!ids.length) return map;
  const res = await client.query<{ document_id: string; concept: string; origin: Tag['origin'] }>(
    'SELECT document_id, concept, origin FROM document_tags WHERE document_id = ANY($1::uuid[]) ORDER BY concept',
    [ids],
  );
  for (const t of res.rows) {
    const list = map.get(t.document_id) ?? [];
    list.push({ concept: t.concept, origin: t.origin });
    map.set(t.document_id, list);
  }
  return map;
}

/**
 * WHERE part for documents in a scope: whole sources, single documents (wiki pages, with their attachments) and
 * folders of sources. Mirrors the chunk filter of the retriever. An empty scope matches nothing.
 */
function documentScope(scope: RetrieveScope, params: unknown[]): string {
  const any: string[] = [];
  if (scope.sourceIds.length) {
    params.push(scope.sourceIds);
    any.push(`connector_id = ANY($${params.length}::text[])`);
  }
  for (const d of scope.documents) {
    if (!d.externalIds.length) continue;
    params.push(d.sourceId);
    const src = params.length;
    params.push(d.externalIds);
    const ids = params.length;
    any.push(
      `(connector_id = $${src} AND (external_id = ANY($${ids}::text[])
        OR parent_id IN (SELECT id FROM documents WHERE connector_id = $${src} AND external_id = ANY($${ids}::text[]))))`,
    );
  }
  for (const f of scope.folders ?? []) {
    params.push(f.sourceId);
    const src = params.length;
    params.push(folderPattern(f.path));
    any.push(`(connector_id = $${src} AND path LIKE $${params.length})`);
  }
  return any.length ? `(${any.join(' OR ')})` : 'false';
}

/** The connection behind a transaction handle of this backend. */
const pgTx = (tx: RagTx) => tx as unknown as PoolClient;

/** Document store of the RAG database on Postgres. Contract: `DocumentStore` in backend.ts. */
export class PgDocumentStore {
  constructor(private readonly db: RagDb) {}

  /** Runs `fn` in one transaction; the pipeline writes document, chunks and cursor together. */
  async tx<T>(fn: (tx: RagTx) => Promise<T>): Promise<T> {
    return this.transaction((client) => fn(client as unknown as RagTx));
  }

  private async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.db.pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async getById(id: string): Promise<DocumentRow | null> {
    const res = await this.db.pool.query('SELECT * FROM documents WHERE id = $1', [id]);
    const row = res.rows[0];
    if (!row) return null;
    const tags = await tagsOf(this.db.pool, [id]);
    return toDocument(row, tags.get(id) ?? []);
  }

  async getByExternal(connectorId: string, externalId: string): Promise<DocumentRow | null> {
    const res = await this.db.pool.query('SELECT * FROM documents WHERE connector_id = $1 AND external_id = $2', [
      connectorId,
      externalId,
    ]);
    const row = res.rows[0];
    if (!row) return null;
    const tags = await tagsOf(this.db.pool, [row.id]);
    return toDocument(row, tags.get(row.id) ?? []);
  }

  /** Lists documents visible in the given workspaces (admin lists, MCP `list_sources`, inspector). */
  async list(opts: {
    workspaceIds: string[];
    connectorId?: string;
    /** Only these file types (e.g. the media page). */
    filetypes?: string[];
    /** Only documents of sources of these types (e.g. `web` for the website pages on the documents page). */
    sourceTypes?: string[];
    limit?: number;
    offset?: number;
    query?: string;
    /** Only documents in this scope (a knowledge base, `kbScope`); the same rule as the search. */
    scope?: RetrieveScope;
  }): Promise<{ items: DocumentRow[]; total: number }> {
    const params: unknown[] = [opts.workspaceIds];
    let where = 'workspace_ids && $1::uuid[]';
    if (opts.scope) where += ` AND ${documentScope(opts.scope, params)}`;
    if (opts.connectorId) {
      params.push(opts.connectorId);
      where += ` AND connector_id = $${params.length}`;
    }
    if (opts.query) {
      params.push(`%${opts.query}%`);
      where += ` AND (title ILIKE $${params.length} OR source->>'uri' ILIKE $${params.length} OR source->>'externalId' ILIKE $${params.length})`;
    }
    if (opts.filetypes?.length) {
      params.push(opts.filetypes);
      where += ` AND filetype = ANY($${params.length}::text[])`;
    }
    if (opts.sourceTypes?.length) {
      params.push(opts.sourceTypes);
      where += ` AND source_type = ANY($${params.length}::text[])`;
    }
    const total = Number(
      (await this.db.pool.query<{ n: string }>(`SELECT count(*) AS n FROM documents WHERE ${where}`, params)).rows[0]
        ?.n ?? 0,
    );
    params.push(opts.limit ?? 50, opts.offset ?? 0);
    const res = await this.db.pool.query(
      `SELECT * FROM documents WHERE ${where} ORDER BY ts DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    const tags = await tagsOf(
      this.db.pool,
      res.rows.map((r) => r.id),
    );
    return { items: res.rows.map((r) => toDocument(r, tags.get(r.id) ?? [])), total };
  }

  /** The content hash stored for a source document, for the "unchanged" check (FR-ING-05). */
  async hashOf(connectorId: string, externalId: string): Promise<{ id: string; hash: string } | null> {
    const res = await this.db.pool.query<{ id: string; content_hash: string }>(
      'SELECT id, content_hash FROM documents WHERE connector_id = $1 AND external_id = $2',
      [connectorId, externalId],
    );
    const row = res.rows[0];
    return row ? { id: row.id, hash: row.content_hash } : null;
  }

  /**
   * Stored embeddings of a document's chunks made with `model`, keyed by chunk text. The pipeline reuses them for
   * unchanged chunks; vectors of another model are never returned, so a model change still re-embeds everything.
   */
  async embeddingsOf(connectorId: string, externalId: string, model: string): Promise<Map<string, number[]>> {
    const res = await this.db.pool.query<{ content: string; embedding: string }>(
      `SELECT c.content, c.embedding::text AS embedding FROM chunks c JOIN documents d ON d.id = c.document_id
       WHERE d.connector_id = $1 AND d.external_id = $2 AND c.embedding_model = $3 AND c.embedding IS NOT NULL`,
      [connectorId, externalId, model],
    );
    return new Map(res.rows.map((r) => [r.content, JSON.parse(r.embedding) as number[]]));
  }

  /**
   * Inserts or replaces a document with its chunks, inside the caller's transaction. Manually changed attributes
   * (column `manual`) win over the new values (FR-ATT-03, FR-TAX-04).
   */
  async upsert(
    tx: RagTx,
    doc: DocumentAttributes,
    connectorId: string,
    chunks: StoredChunk[],
    info: ProcessingInfo,
  ): Promise<string> {
    const client = pgTx(tx);
    const existing = await client.query<{ id: string; manual: Record<string, unknown> }>(
      'SELECT id, manual FROM documents WHERE connector_id = $1 AND external_id = $2 FOR UPDATE',
      [connectorId, doc.source.externalId],
    );
    const prev = existing.rows[0];
    let id = prev?.id ?? doc.id;
    const manual = prev?.manual ?? {};
    const pick = <K extends keyof DocumentAttributes>(k: K): DocumentAttributes[K] =>
      (k in manual ? (manual[k] as DocumentAttributes[K]) : doc[k]) as DocumentAttributes[K];

    const tags: Tag[] = 'tags' in manual ? (manual.tags as Tag[]) : doc.tags;
    const status = pick('status');
    const documentType = pick('documentType');

    const ins = await client.query(
      `INSERT INTO documents (id, parent_id, connector_id, external_id, source, source_type, path, title, summary, language,
         mime_type, filetype, author, modified_by, owner, version, ts, created_at_source, indexed_at, valid_until, refs,
         keywords, metatags, workspace_ids, document_type, status, content_hash, chunking, manual,
         processing_status, processing_message, extractor, embedding_model, chunk_count)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,now(),$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,
         $29,$30,$31,$32,$33)
       ON CONFLICT (connector_id, external_id) DO UPDATE SET
         parent_id = EXCLUDED.parent_id, source = EXCLUDED.source, source_type = EXCLUDED.source_type, path = EXCLUDED.path,
         title = EXCLUDED.title, summary = EXCLUDED.summary, language = EXCLUDED.language, mime_type = EXCLUDED.mime_type,
         filetype = EXCLUDED.filetype, author = EXCLUDED.author, modified_by = EXCLUDED.modified_by, owner = EXCLUDED.owner,
         version = EXCLUDED.version, ts = EXCLUDED.ts, created_at_source = EXCLUDED.created_at_source, indexed_at = now(),
         valid_until = EXCLUDED.valid_until, refs = EXCLUDED.refs, keywords = EXCLUDED.keywords, metatags = EXCLUDED.metatags,
         workspace_ids = EXCLUDED.workspace_ids, document_type = EXCLUDED.document_type, status = EXCLUDED.status,
         content_hash = EXCLUDED.content_hash, chunking = EXCLUDED.chunking,
         processing_status = EXCLUDED.processing_status, processing_message = EXCLUDED.processing_message,
         extractor = EXCLUDED.extractor, embedding_model = EXCLUDED.embedding_model, chunk_count = EXCLUDED.chunk_count
       RETURNING id`,
      [
        id,
        doc.parentId,
        connectorId,
        doc.source.externalId,
        JSON.stringify(doc.source),
        doc.source.type,
        doc.source.path ?? null,
        pick('title'),
        pick('summary'),
        pick('language'),
        doc.mimeType,
        doc.filetype,
        JSON.stringify(doc.author),
        doc.modifiedBy,
        pick('owner'),
        doc.version,
        doc.timestamp,
        doc.createdAt,
        pick('validUntil'),
        JSON.stringify(doc.references),
        pick('keywords'),
        JSON.stringify(doc.metatags),
        doc.workspaceIds,
        documentType,
        status,
        doc.contentHash,
        JSON.stringify('chunking' in manual ? manual.chunking : doc.chunking),
        JSON.stringify(manual),
        info.status,
        info.message ?? null,
        info.extractor ?? null,
        info.embeddingModel ?? null,
        chunks.length,
      ],
    );
    // A parallel run may have inserted the row first; the conflict update keeps its ID.
    id = (ins.rows[0] as { id: string }).id;

    await client.query('DELETE FROM document_tags WHERE document_id = $1', [id]);
    for (const t of tags) {
      await client.query(
        'INSERT INTO document_tags (document_id, concept, origin) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [id, t.concept, t.origin],
      );
    }

    await client.query('DELETE FROM chunks WHERE document_id = $1', [id]);
    const tagNames = tags.map((t) => t.concept);
    for (const c of chunks) {
      await client.query(
        `INSERT INTO chunks (id, document_id, ord, content, context, position, language, ts_config, workspace_ids,
           connector_id, source_type, path, filetype, document_type, status, ts, tags, embedding, embedding_model)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::halfvec,$19)`,
        [
          c.id,
          id,
          c.ord,
          c.content,
          c.context,
          JSON.stringify(c.position),
          c.language,
          tsConfigFor(c.language),
          doc.workspaceIds,
          connectorId,
          doc.source.type,
          doc.source.path ?? null,
          doc.filetype,
          documentType,
          status,
          doc.timestamp,
          tagNames,
          vec(c.embedding),
          info.embeddingModel ?? null,
        ],
      );
    }
    return id;
  }

  /** Deletes a source document with chunks, embeddings and children (sidecars, FR-MED-04). */
  async deleteByExternal(tx: RagTx, connectorId: string, externalId: string): Promise<boolean> {
    const res = await pgTx(tx).query('DELETE FROM documents WHERE connector_id = $1 AND external_id = $2', [
      connectorId,
      externalId,
    ]);
    return (res.rowCount ?? 0) > 0;
  }

  /** External ID → version of every document of a connector: what a sync run already knows. */
  async versionsByConnector(connectorId: string): Promise<Map<string, string>> {
    const res = await this.db.pool.query<{ external_id: string; version: string }>(
      'SELECT external_id, version FROM documents WHERE connector_id = $1',
      [connectorId],
    );
    return new Map(res.rows.map((r) => [r.external_id, r.version]));
  }

  /** All external IDs of a connector, for a full resync that removes what vanished. */
  async externalIds(connectorId: string): Promise<string[]> {
    const res = await this.db.pool.query<{ external_id: string }>(
      'SELECT external_id FROM documents WHERE connector_id = $1',
      [connectorId],
    );
    return res.rows.map((r) => r.external_id);
  }

  /**
   * Folders of a source as the index knows them, with the number of documents in each subtree. Read from the
   * stored paths, so picking a folder for a knowledge base never lists the external source.
   */
  async folders(connectorId: string): Promise<{ path: string; documents: number }[]> {
    const res = await this.db.pool.query<{ dir: string; n: string }>(
      `SELECT regexp_replace(path, '/[^/]*$', '') AS dir, count(*) AS n FROM documents
       WHERE connector_id = $1 AND parent_id IS NULL AND path LIKE '%/%' GROUP BY 1`,
      [connectorId],
    );
    const counts = new Map<string, number>();
    for (const r of res.rows) {
      const parts = r.dir.replace(/^\/+/, '').split('/').filter(Boolean);
      for (let i = 1; i <= parts.length; i++) {
        const p = parts.slice(0, i).join('/');
        counts.set(p, (counts.get(p) ?? 0) + Number(r.n));
      }
    }
    return [...counts].map(([path, documents]) => ({ path, documents })).sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Changes manual attributes (FR-ATT-10) and keeps them in `manual`, so they survive the next import. */
  async patch(id: string, patch: Record<string, unknown>): Promise<void> {
    await this.transaction(async (client) => {
      const row = (
        await client.query<{ manual: Record<string, unknown> }>('SELECT manual FROM documents WHERE id = $1 FOR UPDATE', [
          id,
        ])
      ).rows[0];
      if (!row) return;
      const manual = { ...row.manual, ...patch };
      const sets: string[] = ['manual = $2'];
      const params: unknown[] = [id, JSON.stringify(manual)];
      const col: Record<string, string> = {
        keywords: 'keywords',
        documentType: 'document_type',
        summary: 'summary',
        validUntil: 'valid_until',
        owner: 'owner',
        status: 'status',
      };
      for (const [k, c] of Object.entries(col)) {
        if (k in patch) {
          params.push(patch[k]);
          sets.push(`${c} = $${params.length}`);
        }
      }
      await client.query(`UPDATE documents SET ${sets.join(', ')} WHERE id = $1`, params);
      if ('tags' in patch) {
        const tags = (patch.tags as string[]).map((concept) => ({ concept, origin: 'manual' as const }));
        manual.tags = tags;
        await client.query('UPDATE documents SET manual = $2 WHERE id = $1', [id, JSON.stringify(manual)]);
        await client.query('DELETE FROM document_tags WHERE document_id = $1', [id]);
        for (const t of tags) {
          await client.query('INSERT INTO document_tags (document_id, concept, origin) VALUES ($1,$2,$3)', [
            id,
            t.concept,
            t.origin,
          ]);
        }
        await client.query('UPDATE chunks SET tags = $2 WHERE document_id = $1', [id, tags.map((t) => t.concept)]);
      }
      const chunkCols: Record<string, string> = { documentType: 'document_type', status: 'status' };
      for (const [k, c] of Object.entries(chunkCols)) {
        if (k in patch) await client.query(`UPDATE chunks SET ${c} = $2 WHERE document_id = $1`, [id, patch[k]]);
      }
    });
  }

  /** Re-assigns the workspaces of every document of a connector, after the mapping source → workspace changed. */
  async setWorkspaces(connectorId: string, workspaceIds: string[]): Promise<number> {
    return this.transaction(async (client) => {
      const res = await client.query('UPDATE documents SET workspace_ids = $2 WHERE connector_id = $1', [
        connectorId,
        workspaceIds,
      ]);
      await client.query('UPDATE chunks SET workspace_ids = $2 WHERE connector_id = $1', [connectorId, workspaceIds]);
      return res.rowCount ?? 0;
    });
  }

  /** Removes a workspace from every document; documents left without workspace are deleted. */
  async removeWorkspace(workspaceId: string): Promise<number> {
    return this.transaction(async (client) => {
      await client.query(
        'UPDATE documents SET workspace_ids = array_remove(workspace_ids, $1::uuid) WHERE $1::uuid = ANY(workspace_ids)',
        [workspaceId],
      );
      await client.query(
        'UPDATE chunks SET workspace_ids = array_remove(workspace_ids, $1::uuid) WHERE $1::uuid = ANY(workspace_ids)',
        [workspaceId],
      );
      const res = await client.query(`DELETE FROM documents WHERE cardinality(workspace_ids) = 0`);
      return res.rowCount ?? 0;
    });
  }

  /** Deletes every document of a connector (connector removed in the app database). */
  async deleteConnector(connectorId: string): Promise<number> {
    const res = await this.db.pool.query('DELETE FROM documents WHERE connector_id = $1', [connectorId]);
    await this.db.pool.query('DELETE FROM sync_state WHERE connector_id = $1', [connectorId]);
    return res.rowCount ?? 0;
  }

  /** Chunks of a document, for the inspector (FR-ADM-05) and `get_document`. */
  async chunksOf(documentId: string) {
    const res = await this.db.pool.query<{
      id: string;
      ord: number;
      content: string;
      position: ChunkPosition;
      language: string;
    }>('SELECT id, ord, content, position, language FROM chunks WHERE document_id = $1 ORDER BY ord', [documentId]);
    return res.rows;
  }

  /**
   * Chunks by ID with their document title, only in documents of `workspaceIds` (the caller's rights now, not when
   * the chunk was found). Missing or no longer readable chunks are left out.
   */
  async chunksByIds(ids: string[], workspaceIds: string[]) {
    if (!ids.length || !workspaceIds.length) return [];
    const res = await this.db.pool.query<{
      id: string;
      content: string;
      context: string | null;
      position: ChunkPosition;
      title: string;
    }>(
      `SELECT c.id, c.content, c.context, c.position, d.title FROM chunks c JOIN documents d ON d.id = c.document_id
       WHERE c.id = ANY($1::uuid[]) AND d.workspace_ids && $2::uuid[]`,
      [ids, workspaceIds],
    );
    return res.rows;
  }

  async log(connectorId: string, level: 'info' | 'warn' | 'error', message: string, externalId?: string) {
    await this.db.pool.query(
      'INSERT INTO processing_log (connector_id, external_id, level, message) VALUES ($1,$2,$3,$4)',
      [connectorId, externalId ?? null, level, message.slice(0, 2000)],
    );
  }

  /** Tags in use within the given workspaces, with counts (MCP `list_tags`); `connectorId` narrows to one source. */
  async tagCounts(workspaceIds: string[], connectorId?: string): Promise<{ concept: string; count: number }[]> {
    const res = await this.db.pool.query<{ concept: string; n: string }>(
      `SELECT t.concept, count(*) AS n FROM document_tags t JOIN documents d ON d.id = t.document_id
       WHERE d.workspace_ids && $1::uuid[] AND ($2::text IS NULL OR d.connector_id = $2)
       GROUP BY t.concept ORDER BY n DESC, t.concept`,
      [workspaceIds, connectorId ?? null],
    );
    return res.rows.map((r) => ({ concept: r.concept, count: Number(r.n) }));
  }

  /** Sources (connectors) with document counts within the given workspaces (MCP `list_sources`). */
  async sourceCounts(workspaceIds: string[]): Promise<{ connectorId: string; sourceType: string; count: number }[]> {
    const res = await this.db.pool.query<{ connector_id: string; source_type: string; n: string }>(
      `SELECT connector_id, source_type, count(*) AS n FROM documents WHERE workspace_ids && $1::uuid[]
       GROUP BY connector_id, source_type ORDER BY connector_id`,
      [workspaceIds],
    );
    return res.rows.map((r) => ({ connectorId: r.connector_id, sourceType: r.source_type, count: Number(r.n) }));
  }
}
