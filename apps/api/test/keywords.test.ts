import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { form, startHarness, type Harness } from './harness.ts';

/** Keywords instead of a taxonomy: source tags per source, re-tagging by tenant admins, no concept list or taxonomist role. */
let h: Harness;
let ws: string;
let member: string;

beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Schlagworte' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'kw-members', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
  member = await h.person('Kai', ['kw-members']);
  const name = 'reise.md';
  const md = '---\ntags: [Reisekosten, "#Spesen"]\n---\n# Reise\n\nDie Reisekosten rechnest du im Portal ab.';
  await h.call('PUT', `/api/uploads/${ws}/${name}`, { raw: { data: form(name, Buffer.from(md), 'text/markdown') } });
  await h.jobs.ingest({ connectorId: `upload-${ws}`, externalId: name, op: 'upsert' });
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('keywords', () => {
  it('keeps the tags of the source and counts them per source', async () => {
    const tags = await h.json('GET', `/api/tags?connectorId=upload-${ws}`, { as: member });
    expect(tags).toEqual([
      { concept: 'Reisekosten', count: 1 },
      { concept: 'Spesen', count: 1 },
    ]);
    expect(await h.json('GET', '/api/tags?connectorId=upload-elsewhere', { as: member })).toEqual([]);
  });

  it('tenant admins start re-tagging, members cannot', async () => {
    expect((await h.call('POST', '/api/admin/retag')).status).toBe(202);
    expect((await h.call('POST', '/api/admin/retag', { as: member })).status).toBe(403);
  });

  it('the concept list and the taxonomist role are gone', async () => {
    expect((await h.call('GET', '/api/taxonomy/concepts')).status).toBe(404);
    const res = await h.call('POST', '/api/admin/mappings', {
      body: { idpGroup: 'tax', workspaceId: null, workspaceRole: null, tenantRole: 'taxonomist' },
    });
    expect(res.status).toBe(422);
  });
});
