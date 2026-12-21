import { describe, expect, it } from 'vitest';
import type { SearchHit } from '@yacrag/shared';
import { hitsData, hitsMarkdown } from '../src/format.ts';

const DOC = '0b7e3c2a-1f4d-4c5e-9a6b-7c8d9e0f1a2b';

const hit = (over: Partial<SearchHit> = {}): SearchHit =>
  ({
    chunkId: 'c0a1b2c3-d4e5-4f60-8a1b-2c3d4e5f6a7b',
    documentId: DOC,
    title: 'Produktübersicht',
    snippet: 'kurz',
    content: '  Die Plattform bündelt Wissen aus allen Quellen.  ',
    score: 0.42,
    position: { headingPath: ['Produkt', 'Überblick'], page: 3 },
    source: { type: 'web', id: 's1', externalId: 'x', uri: 'https://intranet.example/doc.pdf', path: 'docs/a.pdf' },
    workspaceIds: ['w1'],
    filetype: 'pdf',
    documentType: 'document',
    language: 'de',
    timestamp: '2026-11-02T10:00:00.000Z',
    tags: ['Produkt', 'Überblick'],
    scoring: {
      rrf: 0.03,
      rrfK: 60,
      vectorWeight: 1,
      keywordWeight: 1,
      vector: { rank: 1, similarity: 0.8 },
      bm25: null,
    },
    ...over,
  }) as SearchHit;

describe('hitsMarkdown', () => {
  it('numbers hits with a link to the document, place, date, tags and text', () => {
    const md = hitsMarkdown('was macht die plattform', [hit(), hit({ title: '' })], 'https://kb.example/');
    expect(md).toMatch(/^2 Treffer für „was macht die plattform“\./);
    expect(md).toContain(`## [1] [Produktübersicht](https://kb.example/document/${DOC})`);
    expect(md).toContain(`## [2] [Ohne Titel](https://kb.example/document/${DOC})`);
    expect(md).toContain(
      'docs/a.pdf · Produkt › Überblick · Seite 3 · Stand 2026-11-02 · Schlagworte: Produkt, Überblick',
    );
    expect(md).toContain('Original: https://intranet.example/doc.pdf');
    expect(md).toContain(`Dokument-ID: ${DOC}\n\nDie Plattform bündelt Wissen aus allen Quellen.`);
    // Scores are for ranking, not for the model.
    expect(md).not.toContain('rrf');
    expect(md).not.toContain('0.42');
  });

  it('leaves out source URIs that are no web links and shows media time as hh:mm:ss', () => {
    const md = hitsMarkdown(
      'q',
      [
        hit({
          source: { type: 's3', id: 's', externalId: 'x', uri: 's3://bucket/a.mp4' },
          position: { timeStart: 3725.4 },
          tags: [],
        }),
      ],
      'https://kb.example',
    );
    expect(md).not.toContain('Original:');
    expect(md).toContain('ab 01:02:05 · Stand 2026-11-02');
    expect(md).not.toContain('Schlagworte');
  });

  it('never links the storage address of a local original (upload, S3, folder …), only the document page', () => {
    for (const type of ['upload', 'api', 'agent', 's3', 'folder', 'git'] as const) {
      const local = hit({
        source: { type, id: 's', externalId: 'x', uri: 'https://bucket.example/private/a.pdf', path: 'a.pdf' },
      });
      const md = hitsMarkdown('q', [local], 'https://kb.example');
      expect(md).not.toContain('bucket.example');
      expect(md).toContain(`https://kb.example/document/${DOC}`);
      expect(hitsData('q', [local], 'https://kb.example').hits[0]!.uri).toBe('');
    }
  });

  it('says so when nothing was found', () => {
    expect(hitsMarkdown('nichts', [], 'https://kb.example')).toBe(
      'Keine Treffer für „nichts“. Mit anderen Begriffen oder Synonymen erneut suchen.',
    );
  });
});
