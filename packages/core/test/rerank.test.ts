import { describe, expect, it } from 'vitest';
import { HttpReranker, NoReranker } from '../src/ai.ts';

describe('HttpReranker', () => {
  it('posts the Cohere-format request and returns the items by relevance', async () => {
    let body: Record<string, unknown> = {};
    let url = '';
    const fetcher = (async (u: string, init: RequestInit) => {
      url = u;
      body = JSON.parse(String(init.body));
      return new Response(
        JSON.stringify({
          results: [
            { index: 1, relevance_score: 0.9 },
            { index: 0, relevance_score: 0.2 },
          ],
        }),
      );
    }) as unknown as typeof fetch;
    const r = new HttpReranker('https://llm.example/v1/', 'rerank-m', 'k', fetcher);
    const out = await r.rerank('urlaub', [{ content: 'a' }, { content: 'b' }], 2);
    expect(url).toBe('https://llm.example/v1/rerank');
    expect(body).toEqual({ model: 'rerank-m', query: 'urlaub', documents: ['a', 'b'], top_n: 2 });
    expect(out).toEqual([
      { item: { content: 'b' }, score: 0.9 },
      { item: { content: 'a' }, score: 0.2 },
    ]);
  });

  it('fails on an HTTP error, so the search can keep its own order', async () => {
    const r = new HttpReranker(
      'https://llm.example/v1',
      'm',
      undefined,
      (async () => new Response('', { status: 500 })) as unknown as typeof fetch,
    );
    await expect(r.rerank('q', [{ content: 'a' }])).rejects.toThrow('HTTP 500');
  });

  it('without a reranker keeps the order', async () => {
    expect(await new NoReranker().rerank('q', [{ content: 'a' }, { content: 'b' }], 1)).toEqual([
      { item: { content: 'a' }, score: 1 },
    ]);
  });
});
