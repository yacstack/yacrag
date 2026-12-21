import { hasScope, isWorkspaceAdmin, workspaceIds, type Principal } from '@yacrag/auth';
import type { DocumentRow, RetrievedChunk } from '@yacrag/db-rag';
import { log } from '@yacrag/core';
import {
  HYBRID_DEFAULTS,
  type DocumentPatch,
  type HybridSearch,
  type SearchHit,
  type SearchRequest,
} from '@yacrag/shared';
import { badRequest, forbidden, notFound } from './errors.ts';
import { kbScope } from './knowledge-bases.ts';
import type { Runtime } from './runtime.ts';
import { enforceRateLimit } from './rate-limit.ts';

const snippet = (s: string, n = 400) => (s.length > n ? `${s.slice(0, n).trimEnd()} …` : s);

export function toHit(c: RetrievedChunk): SearchHit {
  return {
    chunkId: c.chunkId,
    documentId: c.documentId,
    title: c.title,
    snippet: snippet(c.content),
    content: c.content,
    score: c.score,
    position: c.position,
    source: c.source as SearchHit['source'],
    workspaceIds: c.workspaceIds,
    filetype: c.filetype as SearchHit['filetype'],
    documentType: c.documentType,
    language: c.language,
    timestamp: c.timestamp,
    tags: c.tags,
    scoring: c.scoring,
  };
}

/** Embeds the query; without an embedding the search falls back to BM25 alone (FR-SEA-01). */
async function embedQuery(rt: Runtime, query: string): Promise<number[] | null> {
  try {
    return (await rt.embedder.embed([query]))[0] ?? null;
  } catch (e) {
    log('warn', 'search.embed_failed', { error: e as Error });
    return null;
  }
}

/**
 * Workspaces whose documents the caller may read. Service keys need `search:read` for search, documents, tags and
 * sources (FR-IAM-14); `mcp` alone is not enough, it only opens the MCP server within the other scopes.
 */
export function searchableWorkspaces(p: Principal): string[] {
  if (!hasScope(p, 'search:read')) throw forbidden('scope_required', 'Scope search:read fehlt');
  return workspaceIds(p);
}

/**
 * Values of the hybrid search: built-in defaults, then the instance setting (Einstellungen → Hybride Suche), then
 * what the request overrides to try values out. At least one list must count.
 */
export async function hybridOf(rt: Runtime, override?: Partial<HybridSearch>): Promise<HybridSearch> {
  const stored = await rt.app.settings.get<{ hybridSearch?: Partial<HybridSearch> }>('instance', {});
  const h = { ...HYBRID_DEFAULTS, ...stored.hybridSearch, ...override };
  if (h.vectorWeight <= 0 && h.keywordWeight <= 0)
    throw badRequest('Mindestens eine Gewichtung (Vektor oder BM25) muss größer als 0 sein');
  return h;
}

/** Hybrid search restricted to what the caller may read (FR-SEA-04). */
export async function retrieve(
  rt: Runtime,
  p: Principal,
  req: SearchRequest,
  opts: { minSimilarity?: number } = {},
): Promise<RetrievedChunk[]> {
  const allowed = searchableWorkspaces(p);
  if (!allowed.length) return [];
  const kbIds = req.filters?.kbIds ?? [];
  const h = await hybridOf(rt, req.hybrid);
  const limit = req.limit ?? 10;
  const rerank = rt.reranker.available && req.rerank !== false;
  // With a reranker the hybrid search delivers more candidates; the cross-encoder picks and orders the best.
  const fused = await rt.retriever.retrieve({
    allowedWorkspaceIds: allowed,
    query: req.query,
    // Without the vector list the query needs no embedding (saves the call).
    embedding: h.vectorWeight > 0 ? await embedQuery(rt, req.query) : null,
    filters: req.filters,
    limit: rerank ? Math.min(100, Math.max(limit * 3, 30)) : limit,
    candidates: h.candidates,
    rrfK: h.rrfK,
    vectorWeight: h.vectorWeight,
    keywordWeight: h.keywordWeight,
    guaranteedTop: h.guaranteedTop,
    // The chat passes its own minimum; search, research and MCP use the setting.
    minSimilarity: opts.minSimilarity ?? h.minSimilarity,
    scope: kbIds.length ? await kbScope(rt, allowed, kbIds) : undefined,
  });
  return rerank ? rerankHits(rt, req.query, fused, limit) : fused;
}

/** Cross-encoder order and minimum (`RERANK_MIN_SCORE`); if the reranker fails, the fused order stays. */
async function rerankHits(
  rt: Runtime,
  query: string,
  hits: RetrievedChunk[],
  limit: number,
): Promise<RetrievedChunk[]> {
  try {
    const ranked = await rt.reranker.rerank(
      query,
      hits.map((c) => ({ ...c, content: c.context?.trim() || c.content })),
      limit,
    );
    return ranked
      .filter((r) => r.score >= rt.c.RERANK_MIN_SCORE)
      .map(({ item, score }) => ({
        ...hits.find((c) => c.chunkId === item.chunkId)!,
        scoring: { ...item.scoring, rerank: score },
      }));
  } catch (e) {
    log('warn', 'search.rerank_failed', { error: (e as Error).message });
    return hits.slice(0, limit);
  }
}

/** A search of a person or key (web search, MCP `search`), counted against `RATE_LIMIT_SEARCH_PER_MINUTE`. */
export async function search(rt: Runtime, p: Principal, req: SearchRequest): Promise<SearchHit[]> {
  enforceRateLimit(rt, p, 'search');
  return (await retrieve(rt, p, req)).map(toHit);
}

const readable = (p: Principal, d: DocumentRow) => {
  const allowed = new Set(searchableWorkspaces(p));
  return d.workspaceIds.some((w) => allowed.has(w));
};

/** A document the caller may read; otherwise 404, so existence does not leak. */
export async function getDocument(rt: Runtime, p: Principal, id: string): Promise<DocumentRow> {
  const d = /^[0-9a-f-]{36}$/i.test(id) ? await rt.docs.getById(id) : null;
  if (!d || !readable(p, d)) throw notFound('Dokument nicht gefunden');
  return d;
}

/** Full text of a document, reassembled from its chunks in order. */
export async function documentText(rt: Runtime, p: Principal, id: string, maxChars = 200_000) {
  const d = await getDocument(rt, p, id);
  const chunks = await rt.docs.chunksOf(d.id);
  let text = '';
  for (const c of chunks) {
    if (text.length + c.content.length > maxChars) break;
    text += (text ? '\n\n' : '') + c.content;
  }
  return { document: d, text, chunks: chunks.length };
}

/** Manual attribute changes (FR-ATT-05): stored in `manual`, survive re-import. Workspace admins only. */
export async function patchDocument(rt: Runtime, p: Principal, id: string, patch: DocumentPatch): Promise<DocumentRow> {
  const d = await getDocument(rt, p, id);
  const isAdmin = p.kind !== 'service_key' && d.workspaceIds.some((w) => isWorkspaceAdmin(p, w));
  if (!isAdmin) throw forbidden();
  await rt.docs.patch(id, patch as Record<string, unknown>);
  await rt.app.audit.add({
    actor: p.id,
    actorType: p.actorType,
    action: 'document.patch',
    target: id,
    details: { fields: Object.keys(patch) },
  });
  return (await rt.docs.getById(id))!;
}
