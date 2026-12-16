import { describe, expect, it } from 'vitest';
import { fuseRrf, type RankedHit } from '../src/fusion.ts';

const opts = { rrfK: 60, vectorWeight: 1, keywordWeight: 1, guaranteedTop: 2, limit: 10 };
const v = (id: string, rank: number, raw = rank / 10): RankedHit => ({ id, kind: 'vector', rank, raw });
const b = (id: string, rank: number, kind = 'german', raw = -10 + rank): RankedHit => ({ id, kind, rank, raw });

describe('fuseRrf', () => {
  it('sums weighted reciprocal ranks over the lists', () => {
    const [top, second] = fuseRrf([v('a', 1), v('b', 2), b('b', 1), b('a', 2)], {
      ...opts,
      vectorWeight: 2,
      keywordWeight: 0.5,
    });
    expect(top!.id).toBe('a');
    expect(top!.score).toBeCloseTo(2 / 61 + 0.5 / 62, 10);
    expect(second!.score).toBeCloseTo(2 / 62 + 0.5 / 61, 10);
  });

  it('reports rank and raw value per list, null where the chunk is missing', () => {
    const [a, c] = fuseRrf([v('a', 1, 0.2), b('a', 3, 'german', -4), b('c', 1, 'english', -9)], opts);
    expect(a).toMatchObject({ id: 'a', vector: { rank: 1, raw: 0.2 }, bm25: { rank: 3, raw: -4, config: 'german' } });
    expect(c).toMatchObject({ id: 'c', vector: null, bm25: { rank: 1, raw: -9, config: 'english' } });
  });

  it('takes the best rank, the smallest raw value and the first configuration over several BM25 lists', () => {
    const [a] = fuseRrf([b('a', 4, 'simple', -2), b('a', 2, 'german', -5)], opts);
    expect(a!.bm25).toEqual({ rank: 2, raw: -5, config: 'german' });
  });

  it('keeps the guaranteed top ranks of every list even when their fused score is lower', () => {
    // y is good in both lists, r is first in BM25 only: by score y wins, but r is a guaranteed first place.
    const hits = [v('x', 1), v('y', 2), v('z', 3), b('x', 2), b('y', 3), b('z', 4), b('r', 1)];
    expect(fuseRrf(hits, { ...opts, guaranteedTop: 0, limit: 2 }).map((h) => h.id)).toEqual(['x', 'y']);
    expect(fuseRrf(hits, { ...opts, guaranteedTop: 1, limit: 2 }).map((h) => h.id)).toEqual(['x', 'r']);
  });

  it('returns the cut by score, best first, and honours the limit', () => {
    const hits = [v('a', 1), v('b', 2), v('c', 3), b('c', 1), b('d', 2)];
    const out = fuseRrf(hits, { ...opts, guaranteedTop: 0, limit: 3 });
    expect(out).toHaveLength(3);
    expect(out.map((h) => h.score)).toEqual([...out.map((h) => h.score)].sort((p, q) => q - p));
    expect(out[0]!.id).toBe('c');
  });

  it('returns nothing for no hits or limit 0', () => {
    expect(fuseRrf([], opts)).toEqual([]);
    expect(fuseRrf([v('a', 1)], { ...opts, limit: 0 })).toEqual([]);
  });
});
