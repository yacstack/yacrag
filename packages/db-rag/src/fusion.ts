/**
 * Reciprocal Rank Fusion of the ranked candidate lists (D1, FR-SEA-01/02). Pure TypeScript, so every RAG backend
 * only has to deliver its candidate lists and ranks the same way.
 */

/** Kind of the vector list; every other kind is the text search configuration of a BM25 list. */
export const VECTOR_LIST = 'vector';

/** One entry of a ranked candidate list. */
export interface RankedHit {
  id: string;
  /** `vector` or the text search configuration of the BM25 list (`german`, `english`, `simple` …). */
  kind: string;
  /** 1-based rank within its list. */
  rank: number;
  /** Raw value: cosine distance for the vector list, BM25 score as the backend returns it for BM25 lists. */
  raw: number;
}

export interface FuseOptions {
  rrfK: number;
  vectorWeight: number;
  keywordWeight: number;
  /** First ranks of every list that always make the result, whatever their fused score. */
  guaranteedTop: number;
  limit: number;
}

export interface FusedHit {
  id: string;
  /** Sum of weight / (k + rank) over the lists the chunk appears in. */
  score: number;
  /** Best rank and smallest distance in the vector list; null if not among the vector candidates. */
  vector: { rank: number; raw: number } | null;
  /** Best rank, smallest raw value and first configuration (by name) over the BM25 lists; null if no keyword hit. */
  bm25: { rank: number; raw: number; config: string } | null;
}

/**
 * Fuses the lists: groups the hits by chunk, sums the weighted reciprocal ranks, keeps the top `guaranteedTop` of
 * every list (RRF only counts ranks, so a clear first place in one list, e.g. BM25 for a rare word, would otherwise
 * lose to chunks that are mediocre in both lists), cuts at `limit` and returns the result by score, best first.
 */
export function fuseRrf(hits: RankedHit[], o: FuseOptions): FusedHit[] {
  const byId = new Map<string, FusedHit & { bestRank: number; order: number }>();
  for (const h of hits) {
    let f = byId.get(h.id);
    if (!f) {
      f = { id: h.id, score: 0, vector: null, bm25: null, bestRank: Infinity, order: byId.size };
      byId.set(h.id, f);
    }
    const isVector = h.kind === VECTOR_LIST;
    f.score += (isVector ? o.vectorWeight : o.keywordWeight) / (o.rrfK + h.rank);
    f.bestRank = Math.min(f.bestRank, h.rank);
    if (isVector) {
      f.vector = f.vector
        ? { rank: Math.min(f.vector.rank, h.rank), raw: Math.min(f.vector.raw, h.raw) }
        : { rank: h.rank, raw: h.raw };
    } else {
      f.bm25 = f.bm25
        ? {
            rank: Math.min(f.bm25.rank, h.rank),
            raw: Math.min(f.bm25.raw, h.raw),
            config: h.kind < f.bm25.config ? h.kind : f.bm25.config,
          }
        : { rank: h.rank, raw: h.raw, config: h.kind };
    }
  }
  const byScore = (a: { score: number; order: number }, b: { score: number; order: number }) =>
    b.score - a.score || a.order - b.order;
  const all = [...byId.values()];
  const cut = all
    .sort((a, b) => Number(b.bestRank <= o.guaranteedTop) - Number(a.bestRank <= o.guaranteedTop) || byScore(a, b))
    .slice(0, Math.max(0, o.limit))
    .sort(byScore);
  return cut.map(({ id, score, vector, bm25 }) => ({ id, score, vector, bm25 }));
}
