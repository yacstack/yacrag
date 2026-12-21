import { describe, expect, it } from 'vitest';
import { buildFilter, type RetrieveOptions } from '../src/retriever.ts';

const base: RetrieveOptions = { allowedWorkspaceIds: ['w1'], query: 'q', embedding: null, limit: 5 };

describe('knowledge base scope in the search filter', () => {
  it('ORs the sources and the documents of the knowledge bases', () => {
    const params: unknown[] = [];
    const sql = buildFilter(
      { ...base, scope: { sourceIds: ['s1'], documents: [{ sourceId: 'wiki-w1', externalIds: ['p1', 'p2'] }] } },
      params,
    );
    expect(sql).toContain('(c.connector_id = ANY($3::text[]) OR c.document_id IN (');
    expect(params.slice(2)).toEqual([['s1'], 'wiki-w1', ['p1', 'p2']]);
  });

  it('finds nothing when the knowledge bases hold nothing', () => {
    const params: unknown[] = [];
    expect(
      buildFilter({ ...base, scope: { sourceIds: [], documents: [{ sourceId: 'wiki-w1', externalIds: [] }] } }, params),
    ).toMatch(/ AND false$/);
  });

  it('limits folders to their subtree and escapes LIKE wildcards in the folder name', () => {
    const params: unknown[] = [];
    const sql = buildFilter(
      { ...base, scope: { sourceIds: [], documents: [], folders: [{ sourceId: 's3-1', path: 'Verträge/100%_neu' }] } },
      params,
    );
    expect(sql).toContain('(c.connector_id = $3 AND c.path LIKE $4)');
    expect(params.slice(2)).toEqual(['s3-1', 'Verträge/100\\%\\_neu/%']);
  });

  it('ORs whole sources, wiki pages and folders', () => {
    const params: unknown[] = [];
    const sql = buildFilter(
      {
        ...base,
        scope: {
          sourceIds: ['s1'],
          documents: [{ sourceId: 'wiki-w1', externalIds: ['p1'] }],
          folders: [{ sourceId: 'sp', path: 'HR' }],
        },
      },
      params,
    );
    expect(sql).toContain('(c.connector_id = ANY($3::text[]) OR c.document_id IN (');
    expect(sql).toMatch(/\)\) OR \(c\.connector_id = \$6 AND c\.path LIKE \$7\)\)$/);
    expect(params.slice(2)).toEqual([['s1'], 'wiki-w1', ['p1'], 'sp', 'HR/%']);
  });

  it('leaves the filter alone without knowledge bases', () => {
    expect(buildFilter(base, [])).not.toContain('document_id');
  });
});
