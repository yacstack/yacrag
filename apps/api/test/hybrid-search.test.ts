import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HYBRID_DEFAULTS } from '@yacrag/shared';
import { form, startHarness, type Harness } from './harness.ts';

/** Values of the hybrid search: an instance setting of tenant admins, overridable per search request. */
let h: Harness;
let ws: string;
let member: string;

beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Hybrid' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'hybrid-members', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
  member = await h.person('Ida', ['hybrid-members']);
  const res = await h.call('PUT', `/api/uploads/${ws}/reise.txt`, {
    raw: { data: form('reise.txt', Buffer.from('Reisekosten abrechnen mit dem Formular'), 'text/plain') },
  });
  expect(res.status).toBe(202);
  await h.jobs.ingest({ connectorId: `upload-${ws}`, externalId: 'reise.txt', op: 'upsert' });
}, 120_000);
afterAll(() => h?.close(), 60_000);

const search = (body: Record<string, unknown>, as?: string) =>
  h.json('POST', '/api/search', { as, body: { query: 'Reisekosten', filters: { workspaceIds: [ws] }, ...body } });

describe('hybrid search values', () => {
  it('uses the built-in defaults until a tenant admin changes them', async () => {
    expect((await h.json('GET', '/api/admin/settings', { as: member })).hybridSearch).toEqual(HYBRID_DEFAULTS);
    const { hits } = await search({});
    expect(hits[0].scoring).toMatchObject({ rrfK: 60, vectorWeight: 1, keywordWeight: 1 });
  });

  it('applies the stored setting to every search', async () => {
    const next = await h.json('PUT', '/api/admin/settings', {
      body: { hybridSearch: { ...HYBRID_DEFAULTS, rrfK: 20, keywordWeight: 2 } },
    });
    expect(next.hybridSearch).toMatchObject({ rrfK: 20, keywordWeight: 2, vectorWeight: 1 });
    const { hits } = await search({}, member);
    expect(hits[0].scoring).toMatchObject({ rrfK: 20, keywordWeight: 2 });
  });

  it('a search may try other values for itself only', async () => {
    const { hits } = await search({ hybrid: { rrfK: 5, vectorWeight: 0 } }, member);
    expect(hits[0].scoring).toMatchObject({ rrfK: 5, vectorWeight: 0, keywordWeight: 2, vector: null });
    expect((await search({})).hits[0].scoring.rrfK).toBe(20);
  });

  it('reports the reranker and lets a search skip it with rerank: false', async () => {
    expect((await search({})).reranker).toBe(false);
    const calls: string[] = [];
    const before = h.rt.reranker;
    // A reranker that reverses the order, so its effect shows in the scoring.
    h.rt.reranker = {
      available: true,
      async rerank(query, items, topN) {
        calls.push(query);
        return [...items]
          .reverse()
          .slice(0, topN ?? items.length)
          .map((item, i) => ({ item, score: 0.9 - i * 0.1 }));
      },
    };
    try {
      const on = await search({});
      expect(on.reranker).toBe(true);
      expect(on.hits[0].scoring.rerank).toBe(0.9);
      const off = await search({ rerank: false });
      expect(off.hits[0].scoring.rerank).toBeUndefined();
      expect(calls).toEqual(['Reisekosten']);
    } finally {
      h.rt.reranker = before;
    }
  });

  it('refuses values outside the limits, both weights 0, and members saving them', async () => {
    expect((await h.call('POST', '/api/search', { body: { query: 'x', hybrid: { rrfK: 0 } } })).status).toBe(422);
    expect((await h.call('POST', '/api/search', { body: { query: 'x', hybrid: { candidates: 1000 } } })).status).toBe(
      422,
    );
    expect(
      (await h.call('POST', '/api/search', { body: { query: 'x', hybrid: { vectorWeight: 0, keywordWeight: 0 } } }))
        .status,
    ).toBe(400);
    expect(
      (
        await h.call('PUT', '/api/admin/settings', {
          body: { hybridSearch: { ...HYBRID_DEFAULTS, vectorWeight: 0, keywordWeight: 0 } },
        })
      ).status,
    ).toBe(400);
    expect((await h.call('PUT', '/api/admin/settings', { body: { hybridSearch: { rrfK: 10 } } })).status).toBe(422);
    expect(
      (await h.call('PUT', '/api/admin/settings', { as: member, body: { hybridSearch: HYBRID_DEFAULTS } })).status,
    ).toBe(403);
  });
});
