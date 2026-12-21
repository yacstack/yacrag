import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentAttributes } from '@yacrag/shared';
import {
  createRagDb,
  migrateRag,
  PgDocumentStore,
  PgRetriever,
  PgSyncStateStore,
  PgTaskStore,
  type RagDb,
} from '../src/index.ts';

const URL = process.env.TEST_RAG_DATABASE_URL ?? 'postgres://kb:kb@127.0.0.1:5433/kb';
const schema = `test_rag_${Date.now()}`;
const DIMS = 4;
let db: RagDb;
const wsA = randomUUID();
const wsB = randomUUID();

function doc(externalId: string, title: string, ws: string[], language = 'de'): DocumentAttributes {
  return {
    id: randomUUID(),
    parentId: null,
    title,
    summary: null,
    language,
    mimeType: 'text/markdown',
    filetype: 'md',
    author: [],
    modifiedBy: null,
    owner: null,
    version: '1',
    timestamp: new Date().toISOString(),
    createdAt: null,
    indexedAt: new Date().toISOString(),
    validUntil: null,
    references: [],
    tags: [{ concept: 'HR', origin: 'auto' }],
    keywords: [],
    source: { type: 'folder', id: 'c1', externalId, uri: `file:///${externalId}` },
    metatags: {},
    workspaceIds: ws,
    documentType: 'Anleitung',
    status: 'active',
    contentHash: 'a'.repeat(64),
    chunking: { strategy: 'whole', params: {}, chosenBy: 'auto' },
  };
}

beforeAll(async () => {
  db = createRagDb(`${URL}?schema=${schema}`);
  await migrateRag(db, DIMS);
});
afterAll(async () => {
  await db.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await db.close();
});

describe('RAG store and hybrid retrieval', () => {
  it('filters by workspace before ranking and fuses vector + BM25', async () => {
    const store = new PgDocumentStore(db);
    const chunk = (content: string, embedding: number[], language = 'de') => ({
      id: randomUUID(),
      ord: 0,
      content,
      context: null,
      position: {},
      language,
      embedding,
    });
    await store.tx((c) =>
      store.upsert(
        c,
        doc('a.md', 'Urlaub', [wsA]),
        'c1',
        [chunk('Urlaub beantragen im Personalportal', [1, 0, 0, 0])],
        { status: 'indexed' },
      ),
    );
    await store.tx((c) =>
      store.upsert(c, doc('b.md', 'Reisekosten', [wsA]), 'c1', [chunk('Reisekosten abrechnen', [0, 1, 0, 0])], {
        status: 'indexed',
      }),
    );
    await store.tx((c) =>
      store.upsert(c, doc('c.md', 'Geheim', [wsB]), 'c1', [chunk('Urlaub der Geschäftsführung', [1, 0, 0, 0])], {
        status: 'indexed',
      }),
    );
    await store.tx((c) =>
      store.upsert(
        c,
        doc('d.md', 'Vacation', [wsA], 'en'),
        'c1',
        [chunk('How to request vacation', [0.9, 0.1, 0, 0], 'en')],
        { status: 'indexed' },
      ),
    );

    const r = new PgRetriever(db);
    const hits = await r.retrieve({
      allowedWorkspaceIds: [wsA],
      query: 'Urlaub beantragen',
      embedding: [1, 0, 0, 0],
      limit: 5,
    });
    expect(hits[0]?.title).toBe('Urlaub');
    expect(hits.every((h) => h.workspaceIds.includes(wsA))).toBe(true);
    expect(hits.find((h) => h.title === 'Geheim')).toBeUndefined();

    const none = await r.retrieve({ allowedWorkspaceIds: [], query: 'Urlaub', embedding: [1, 0, 0, 0], limit: 5 });
    expect(none).toEqual([]);

    // A filter for a workspace the caller may not read yields nothing (never widens access).
    const forged = await r.retrieve({
      allowedWorkspaceIds: [wsA],
      query: 'Urlaub',
      embedding: [1, 0, 0, 0],
      limit: 5,
      filters: { workspaceIds: [wsB] },
    });
    expect(forged).toEqual([]);

    // Hybrid search values: weights, k and the lists that take part.
    const tuned = await r.retrieve({
      allowedWorkspaceIds: [wsA],
      query: 'Urlaub beantragen',
      embedding: [1, 0, 0, 0],
      limit: 5,
      rrfK: 10,
      vectorWeight: 2,
      keywordWeight: 0.5,
    });
    const top = tuned[0]!.scoring;
    expect(top).toMatchObject({ rrfK: 10, vectorWeight: 2, keywordWeight: 0.5 });
    expect(top.rrf).toBeCloseTo(2 / (10 + top.vector!.rank) + 0.5 / (10 + top.bm25!.rank), 6);

    // Weight 0 leaves the list out: only wording, or only meaning.
    const wordsOnly = await r.retrieve({
      allowedWorkspaceIds: [wsA],
      query: 'Urlaub beantragen',
      embedding: [1, 0, 0, 0],
      limit: 5,
      vectorWeight: 0,
    });
    expect(wordsOnly.length).toBeGreaterThan(0);
    expect(wordsOnly.every((h) => h.scoring.vector === null && h.scoring.bm25 !== null)).toBe(true);
    const meaningOnly = await r.retrieve({
      allowedWorkspaceIds: [wsA],
      query: 'Urlaub beantragen',
      embedding: [1, 0, 0, 0],
      limit: 5,
      keywordWeight: 0,
    });
    expect(meaningOnly.every((h) => h.scoring.bm25 === null && h.scoring.vector !== null)).toBe(true);
    expect(meaningOnly.map((h) => h.title)).toContain('Reisekosten');

    // Minimum similarity drops vector hits below it (Reisekosten: similarity 0); BM25 hits stay, without a vector rank.
    const close = await r.retrieve({
      allowedWorkspaceIds: [wsA],
      query: 'Urlaub',
      embedding: [1, 0, 0, 0],
      limit: 5,
      keywordWeight: 0,
      minSimilarity: 0.5,
    });
    expect(close.map((h) => h.title).sort()).toEqual(['Urlaub', 'Vacation']);
    expect(close.every((h) => h.scoring.vector!.similarity >= 0.5)).toBe(true);
    const byWord = await r.retrieve({
      allowedWorkspaceIds: [wsA],
      query: 'Reisekosten',
      embedding: [1, 0, 0, 0],
      limit: 5,
      minSimilarity: 0.5,
    });
    expect(byWord.find((h) => h.title === 'Reisekosten')?.scoring.vector).toBeNull();

    // Out-of-range values are clamped, never passed into the SQL as they are.
    const wild = await r.retrieve({
      allowedWorkspaceIds: [wsA],
      query: 'Urlaub',
      embedding: [1, 0, 0, 0],
      limit: 5,
      rrfK: 1e9,
      candidates: -5,
      guaranteedTop: 99,
    });
    expect(wild[0]!.scoring.rrfK).toBe(500);
  });

  it('lists the known versions of a connector', async () => {
    const versions = await new PgDocumentStore(db).versionsByConnector('c1');
    expect(versions.get('a.md')).toBe('1');
    expect((await new PgDocumentStore(db).versionsByConnector('nope')).size).toBe(0);
  });

  it('keeps manual attributes across re-import', async () => {
    const store = new PgDocumentStore(db);
    const d = await store.getByExternal('c1', 'a.md');
    await store.patch(d!.id, { documentType: 'Richtlinie', tags: ['Personal'] });
    await store.tx((c) => store.upsert(c, doc('a.md', 'Urlaub v2', [wsA]), 'c1', [], { status: 'indexed' }));
    const again = await store.getByExternal('c1', 'a.md');
    expect(again?.title).toBe('Urlaub v2');
    expect(again?.documentType).toBe('Richtlinie');
    expect(again?.tags.map((t) => t.concept)).toEqual(['Personal']);
  });

  it('allows one sync run per connector', async () => {
    const s = new PgSyncStateStore(db);
    const first = await s.tryLock('c1');
    expect(first).not.toBeNull();
    expect(await s.tryLock('c1')).toBeNull();
    await first!.release();
    const again = await s.tryLock('c1');
    expect(again).not.toBeNull();
    await again!.release();
  });

  it('cancels only own open tasks; a finished task stays finished', async () => {
    const t = new PgTaskStore(db);
    const id = randomUUID();
    await t.create({ id, owner: 'u1', kind: 'research', input: {}, ttlMs: 60_000 });
    expect(await t.cancel(id, 'u2')).toBe(false);
    expect(await t.cancel(id, 'u1')).toBe(true);
    expect(await t.cancel(id, 'u1')).toBe(false);
    // The worker finishing after the cancel does not revive the task.
    await t.update(id, { status: 'completed', result: { answer: 'A' } });
    expect(await t.get(id, 'u1')).toMatchObject({ status: 'cancelled', cancelRequested: true, result: null });
    expect(await t.get(id, 'u2')).toBeNull();
  });

  it('starts a task waiting for input; only one answer resumes it, a cancelled one never', async () => {
    const t = new PgTaskStore(db);
    const id = randomUUID();
    await t.create({
      id,
      owner: 'u1',
      kind: 'retag',
      input: {},
      ttlMs: 60_000,
      status: 'input_required',
      statusMessage: 'Bestätigen?',
    });
    expect(await t.get(id, 'u1')).toMatchObject({ status: 'input_required', statusMessage: 'Bestätigen?' });
    expect(await t.resume(id, 'u2')).toBe(false);
    const both = await Promise.all([t.resume(id, 'u1'), t.resume(id, 'u1')]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await t.get(id, 'u1')).toMatchObject({ status: 'working', statusMessage: null });

    const other = randomUUID();
    await t.create({ id: other, owner: 'u1', kind: 'retag', input: {}, ttlMs: 60_000, status: 'input_required' });
    expect(await t.cancel(other, 'u1')).toBe(true);
    expect(await t.resume(other, 'u1')).toBe(false);
  });
});
