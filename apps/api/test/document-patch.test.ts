import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { form, pdf, startHarness, type Harness } from './harness.ts';

/** Manual document attributes (PATCH /api/documents/:id) are for admins of the document's workspace only. */
let h: Harness;
let ws: string;
let member: string;
let creator: string;
let wsAdmin: string;
let docId: string;

beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Handbuch' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'hb', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'hb-admins', workspaceId: ws, workspaceRole: 'admin', tenantRole: null },
  });
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'creators', workspaceId: null, workspaceRole: null, tenantRole: 'workspace_creator' },
  });
  member = await h.person('Mia', ['hb']);
  creator = await h.person('Carl', ['hb', 'creators']);
  wsAdmin = await h.person('Wanda', ['hb-admins']);
  const res = await h.call('PUT', `/api/uploads/${ws}/handbuch.pdf`, {
    as: member,
    raw: { data: form('handbuch.pdf', pdf(['Seite eins']), 'application/pdf') },
  });
  expect(res.status).toBe(202);
  await h.jobs.ingest({ connectorId: `upload-${ws}`, externalId: 'handbuch.pdf', op: 'upsert' });
  docId = (await h.json('GET', `/api/documents?workspaceId=${ws}&connectorId=upload-${ws}`)).items[0].id;
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('PATCH /api/documents/:id', () => {
  it('is refused to members, also when they may create workspaces', async () => {
    expect(
      (await h.call('PATCH', `/api/documents/${docId}`, { as: member, body: { status: 'archived' } })).status,
    ).toBe(403);
    expect(
      (await h.call('PATCH', `/api/documents/${docId}`, { as: creator, body: { status: 'archived' } })).status,
    ).toBe(403);
    expect(await h.json('GET', `/api/documents/${docId}`)).toMatchObject({ status: 'active' });
  });

  it('is allowed to workspace admins', async () => {
    expect(
      (await h.call('PATCH', `/api/documents/${docId}`, { as: wsAdmin, body: { tags: ['geprueft'] } })).status,
    ).toBe(200);
  });
});
