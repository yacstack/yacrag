import type { ChunkPosition, SearchFilters } from '@yacrag/shared';
import { TS_CONFIGS } from '@yacrag/shared';
import type { RagDb } from './client.ts';
import { fuseRrf, VECTOR_LIST } from './fusion.ts';

/** One ranked chunk before fusion. */
export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  content: string;
  context: string | null;
  position: ChunkPosition;
  score: number;
  title: string;
  source: { type: string; id: string; externalId: string; uri: string; path?: string };
  workspaceIds: string[];
  filetype: string;
  documentType: string;
  language: string;
  timestamp: string;
  tags: string[];
  /** How the fused score came about: rank and raw value in each list the chunk appeared in. */
  scoring: ChunkScoring;
}

export interface ChunkScoring {
  /** Reciprocal Rank Fusion: sum of 1 / (k + rank) over the lists. */
  rrf: number;
  rrfK: number;
  /** Weights the lists were fused with; contribution of a list = weight / (k + rank). */
  vectorWeight: number;
  keywordWeight: number;
  /** Rank in the vector list and cosine similarity (1 − distance); null if not among the vector candidates. */
  vector: { rank: number; similarity: number } | null;
  /** Rank in the BM25 list and BM25 score (higher = better); null if no keyword hit. */
  bm25: { rank: number; score: number; config: string } | null;
  /** Relevance from the reranker (0–1), when one is configured; the order then follows it. */
  rerank?: number;
}

export interface RetrieveOptions {
  /** Workspaces the caller may read: from memberships or the service key, never from the request alone. */
  allowedWorkspaceIds: string[];
  query: string;
  embedding: number[] | null;
  filters?: SearchFilters;
  limit: number;
  /** Candidates per list before fusion (at least `limit`). */
  candidates?: number;
  /** RRF constant (default 60). */
  rrfK?: number;
  /** Weight of the vector list and of the BM25 lists (default 1 each); 0 leaves the list out. */
  vectorWeight?: number;
  keywordWeight?: number;
  /** First ranks of every list that always make the result (default 2). */
  guaranteedTop?: number;
  /** Cosine similarity a vector hit needs (0…1); keeps far neighbours out of chat answers (FR-CHT-04). */
  minSimilarity?: number;
  /**
   * Knowledge bases resolved by the caller (`filters.kbIds`): a chunk must lie in one of these sources or be part
   * of one of these documents of a source (by external ID; attachments follow their parent). Empty = nothing.
   */
  scope?: RetrieveScope;
}

export interface RetrieveScope {
  sourceIds: string[];
  documents: { sourceId: string; externalIds: string[] }[];
  /** Folders of sources: the chunk's path starts with `<path>/`. */
  folders?: { sourceId: string; path: string }[];
}

/** LIKE pattern for everything below a folder, with the LIKE wildcards of the folder name escaped. */
export const folderPattern = (path: string) => `${path.replace(/[%_\\]/g, (m) => `\\${m}`)}/%`;

/** Reciprocal Rank Fusion constant (k = 60 as in the literature). */
const RRF_K = 60;

/** Ranks per list that are always part of the result, whatever their fused score. */
const GUARANTEED_TOP = 2;

const clamp = (v: number | undefined, min: number, max: number, fallback: number) =>
  v === undefined || !Number.isFinite(v) ? fallback : Math.min(max, Math.max(min, v));

/**
 * Builds the WHERE clause shared by every ranked list. The workspace filter is part of it, so it applies before
 * ranking (FR-SEA-04). Archived documents are left out unless the filter asks for them (A23).
 */
export function buildFilter(opts: RetrieveOptions, params: unknown[]): string {
  const f = opts.filters ?? {};
  const allowed = f.workspaceIds?.length
    ? f.workspaceIds.filter((w) => opts.allowedWorkspaceIds.includes(w))
    : opts.allowedWorkspaceIds;
  params.push(allowed);
  const parts = [`c.workspace_ids && $${params.length}::uuid[]`];
  const add = (cond: (i: number) => string, value: unknown) => {
    params.push(value);
    parts.push(cond(params.length));
  };
  if (f.sourceTypes?.length) add((i) => `c.source_type = ANY($${i}::text[])`, f.sourceTypes);
  if (f.sourceIds?.length) add((i) => `c.connector_id = ANY($${i}::text[])`, f.sourceIds);
  if (f.pathPrefix) add((i) => `c.path LIKE $${i}`, `${f.pathPrefix.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
  if (f.tags?.length) add((i) => `c.tags && $${i}::text[]`, f.tags);
  if (f.filetypes?.length) add((i) => `c.filetype = ANY($${i}::text[])`, f.filetypes);
  if (f.documentTypes?.length) add((i) => `c.document_type = ANY($${i}::text[])`, f.documentTypes);
  if (f.languages?.length) add((i) => `c.language = ANY($${i}::text[])`, f.languages);
  add((i) => `c.status = ANY($${i}::text[])`, f.status?.length ? f.status : ['active']);
  if (f.from) add((i) => `c.ts >= $${i}::timestamptz`, f.from);
  if (f.to) add((i) => `c.ts <= $${i}::timestamptz`, f.to);
  if (opts.scope) parts.push(scopeFilter(opts.scope, params));
  return parts.join(' AND ');
}

/** Sources OR documents of the knowledge bases; `false` when they hold nothing. */
function scopeFilter(scope: RetrieveScope, params: unknown[]): string {
  const any: string[] = [];
  if (scope.sourceIds.length) {
    params.push(scope.sourceIds);
    any.push(`c.connector_id = ANY($${params.length}::text[])`);
  }
  for (const d of scope.documents) {
    if (!d.externalIds.length) continue;
    params.push(d.sourceId);
    const src = params.length;
    params.push(d.externalIds);
    const ids = params.length;
    any.push(
      `c.document_id IN (SELECT d.id FROM documents d LEFT JOIN documents pd ON pd.id = d.parent_id
        WHERE d.connector_id = $${src} AND (d.external_id = ANY($${ids}::text[]) OR pd.external_id = ANY($${ids}::text[])))`,
    );
  }
  for (const f of scope.folders ?? []) {
    params.push(f.sourceId);
    const src = params.length;
    params.push(folderPattern(f.path));
    any.push(`(c.connector_id = $${src} AND c.path LIKE $${params.length})`);
  }
  return any.length ? `(${any.join(' OR ')})` : 'false';
}

/**
 * Hybrid search on Postgres: one vector list (HNSW, iterative scan so filters keep enough rows) and one BM25 list
 * per text search configuration in use (pg_textsearch, partial index per language). The lists are fused by RRF in
 * TypeScript (fusion.ts), so another backend ranks the same way. Contract: `Retriever` in backend.ts.
 */
export class PgRetriever {
  private configsCache: { at: number; configs: string[] } | null = null;

  constructor(private readonly db: RagDb) {}

  /** Text search configurations that have chunks; cached for a minute. */
  private async configsInUse(): Promise<string[]> {
    if (this.configsCache && Date.now() - this.configsCache.at < 60_000) return this.configsCache.configs;
    const res = await this.db.pool.query<{ ts_config: string }>('SELECT DISTINCT ts_config FROM chunks');
    const known = new Set([...Object.values(TS_CONFIGS), 'simple']);
    const configs = res.rows.map((r) => r.ts_config).filter((c) => known.has(c));
    this.configsCache = { at: Date.now(), configs };
    return configs;
  }

  async retrieve(opts: RetrieveOptions): Promise<RetrievedChunk[]> {
    if (!opts.allowedWorkspaceIds.length) return [];
    // Interpolated below (LIMIT, SET LOCAL): integers in a fixed range, whatever the caller passes.
    const k = Math.floor(Math.max(opts.limit, clamp(opts.candidates, 10, 500, 40)));
    const rrfK = Math.floor(clamp(opts.rrfK, 1, 500, RRF_K));
    const vectorWeight = clamp(opts.vectorWeight, 0, 5, 1);
    const keywordWeight = clamp(opts.keywordWeight, 0, 5, 1);
    const top = Math.floor(clamp(opts.guaranteedTop, 0, 10, GUARANTEED_TOP));
    const params: unknown[] = [];
    // The workspace filter is part of every list's SQL, before ranking (rule 5).
    const where = buildFilter(opts, params);
    const lists: string[] = [];

    if (opts.embedding && vectorWeight > 0) {
      params.push(`[${opts.embedding.join(',')}]`);
      const q = params.length;
      const minSim = Math.min(1, Math.max(0, opts.minSimilarity ?? 0));
      const maxDistance = minSim > 0 ? `AND (c.embedding <=> $${q}::halfvec) <= ${1 - minSim}` : '';
      lists.push(`(SELECT c.id, '${VECTOR_LIST}'::text AS kind, row_number() OVER (ORDER BY c.d) AS r, c.d AS raw
         FROM (SELECT c.id, c.embedding <=> $${q}::halfvec AS d FROM chunks c WHERE ${where} AND c.embedding IS NOT NULL ${maxDistance}
               ORDER BY c.embedding <=> $${q}::halfvec LIMIT ${k}) c)`);
    }

    const configs = keywordWeight > 0 ? await this.configsInUse() : [];
    // Only bind the query text if a BM25 list uses it; an unused parameter has no type and fails.
    if (configs.length) params.push(opts.query);
    const qt = params.length;
    for (const cfg of configs) {
      // Index names are fixed identifiers from the migration (chunks_bm25_<cfg>), never user input.
      lists.push(`(SELECT c.id, '${cfg}'::text AS kind, row_number() OVER (ORDER BY c.s) AS r, c.s AS raw FROM (
         SELECT c.id, c.content <@> to_bm25query($${qt}, 'chunks_bm25_${cfg}') AS s FROM chunks c
         WHERE c.ts_config = '${cfg}' AND ${where}
         ORDER BY s LIMIT ${k}) c WHERE c.s < 0)`);
    }
    if (!lists.length) return [];

    const client = await this.db.pool.connect();
    try {
      await client.query('BEGIN');
      // pgvector ≥ 0.8: keep scanning the HNSW index until enough rows pass the filter.
      await client.query(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
      await client.query(`SET LOCAL hnsw.ef_search = ${Math.max(100, k)}`);
      const ranked = await client.query<{ id: string; kind: string; r: string; raw: number }>(
        lists.join(' UNION ALL '),
        params,
      );
      const fused = fuseRrf(
        ranked.rows.map((h) => ({ id: h.id, kind: h.kind, rank: Number(h.r), raw: Number(h.raw) })),
        { rrfK, vectorWeight, keywordWeight, guaranteedTop: top, limit: opts.limit },
      );
      const rows = fused.length
        ? (
            await client.query(
              `SELECT c.id, c.document_id, c.content, c.context, c.position, c.language, c.workspace_ids, c.filetype,
                      c.document_type, c.ts, c.tags, d.title, d.source
               FROM chunks c JOIN documents d ON d.id = c.document_id WHERE c.id = ANY($1::uuid[])`,
              [fused.map((f) => f.id)],
            )
          ).rows
        : [];
      await client.query('COMMIT');
      const byId = new Map(rows.map((r) => [r.id as string, r]));
      return fused.flatMap((f): RetrievedChunk[] => {
        const r = byId.get(f.id);
        if (!r) return [];
        return [
          {
            chunkId: r.id,
            documentId: r.document_id,
            content: r.content,
            context: r.context,
            position: r.position,
            score: f.score,
            title: r.title,
            source: r.source,
            workspaceIds: r.workspace_ids,
            filetype: r.filetype,
            documentType: r.document_type,
            language: r.language,
            timestamp: new Date(r.ts).toISOString(),
            tags: r.tags,
            scoring: {
              rrf: f.score,
              rrfK,
              vectorWeight,
              keywordWeight,
              vector: f.vector ? { rank: f.vector.rank, similarity: 1 - f.vector.raw } : null,
              // pg_textsearch returns the BM25 score negated (smaller = better) for ascending ORDER BY.
              bm25: f.bm25 ? { rank: f.bm25.rank, score: -f.bm25.raw, config: f.bm25.config } : null,
            },
          },
        ];
      });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
}
