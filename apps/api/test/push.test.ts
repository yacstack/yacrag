import { pushKeys, pushPrefix, uploadPrefix } from '@yacrag/connectors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { form, pdf, png, startHarness, type Harness } from './harness.ts';

let h: Harness;
let ws: string;
let member: string;
let ingestKey: string;
let wikiKey: string;
let spaceId: string;
beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Push' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'push', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
  member = await h.person('Mia', ['push']);
  const key = async (scopes: string[]) =>
    `Bearer ${(await h.json('POST', '/api/admin/keys', { body: { name: scopes.join('+'), workspaceIds: [ws], scopes, expiresAt: new Date(Date.now() + 86400_000).toISOString() } })).key}`;
  ingestKey = await key(['ingest:write']);
  wikiKey = await key(['ingest:write', 'wiki:write']);
  spaceId = (await h.json('POST', '/api/wiki/spaces', { body: { workspaceId: ws, name: 'Rezepte', slug: 'rezepte' } }))
    .id;
}, 120_000);
afterAll(() => h?.close(), 60_000);

const push = (id: string, data: Buffer, type: string, query = '', as = ingestKey) =>
  h.call('PUT', `/api/push/${ws}/items/${encodeURIComponent(id)}${query}`, {
    as,
    raw: { data: form(id.split('/').pop()!, data, type) },
  });
const status = async (id: string) =>
  (await h.call('GET', `/api/push/${ws}/status/${encodeURIComponent(id)}`, { as: ingestKey })).json();
const docs = async (connectorId: string) =>
  (await h.json('GET', `/api/documents?workspaceId=${ws}&connectorId=${connectorId}`)).items as {
    title: string;
    source: { externalId: string };
  }[];
const md = (text: string) => Buffer.from(text, 'utf8');

describe('push API targets', () => {
  it('puts documents into „Uploads“ by default, never into a source of its own', async () => {
    const res = await push('crm/handbuch.pdf', pdf(['Angebot Zitronenfalter']), 'application/pdf');
    expect(res.status).toBe(202);
    expect(await h.rt.storage.head(pushKeys(uploadPrefix(ws), 'crm/handbuch.pdf').file)).not.toBeNull();
    expect(await h.rt.storage.head(pushKeys(pushPrefix(ws), 'crm/handbuch.pdf').file)).toBeNull();
    await h.jobs.ingest({
      connectorId: `upload-${ws}`,
      externalId: 'crm/handbuch.pdf',
      op: 'upsert',
      pushId: 'crm/handbuch.pdf',
    });
    expect((await docs(`upload-${ws}`)).map((d) => d.source.externalId)).toContain('crm/handbuch.pdf');
    expect(await status('crm/handbuch.pdf')).toMatchObject({ status: 'indexed', target: 'dokumente' });
    const sources = (await h.json('GET', '/api/admin/connectors')) as { id: string }[];
    expect(sources.some((c) => c.id === `api-${ws}`)).toBe(false);
  });

  it('answers 200 unchanged for the same file again', async () => {
    const res = await push('crm/handbuch.pdf', pdf(['Angebot Zitronenfalter']), 'application/pdf');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ unchanged: true });
  });

  it('takes only images, audio and video under „medien“', async () => {
    expect((await push('fotos/x.pdf', pdf(['x']), 'application/pdf', '?target=medien')).status).toBe(422);
    expect((await push('fotos/logo.png', png(), 'image/png', '?target=medien')).status).toBe(202);
    expect(await status('fotos/logo.png')).toMatchObject({ target: 'medien' });
  });

  it('does not replace a file a person uploaded', async () => {
    const up = await h.call('PUT', `/api/uploads/${ws}/mias.png`, {
      as: member,
      raw: { data: form('mias.png', png(), 'image/png') },
    });
    expect(up.status).toBe(202);
    expect((await push('mias.png', png(), 'image/png')).status).toBe(403);
  });

  it('refuses to move an item to another target without deleting it first', async () => {
    expect(
      (await push('crm/handbuch.pdf', md('# Handbuch'), 'text/markdown', `?target=wiki&space=rezepte`, wikiKey)).status,
    ).toBe(409);
  });

  it('writes Markdown as a wiki page: path from the ID, frontmatter and metadata as attributes', async () => {
    const text =
      '---\ntitle: "Klassisches Tiramisu"\ntags: ["Dessert"]\nservings: 6\n---\n\n# Klassisches Tiramisu\n\nMascarpone und Espresso.\n';
    const meta = Buffer.from(JSON.stringify({ uri: 'https://www.kochwiki.org/wiki/Klassisches_Tiramisu' })).toString(
      'base64',
    );
    const res = await h.call(
      'PUT',
      `/api/push/${ws}/items/${encodeURIComponent('Desserts/tiramisu.md')}?target=wiki&space=rezepte`,
      {
        as: wikiKey,
        raw: { data: md(text), type: 'text/markdown; charset=utf-8' },
        headers: { 'x-kb-metadata': meta },
      },
    );
    expect(res.status).toBe(202);
    const page = await h.json(
      'GET',
      `/api/wiki/spaces/${spaceId}/page?path=${encodeURIComponent('Desserts/tiramisu')}`,
    );
    expect(page).toMatchObject({
      path: 'Desserts/tiramisu',
      title: 'Klassisches Tiramisu',
      attributes: { tags: ['Dessert'], servings: 6, source: 'https://www.kochwiki.org/wiki/Klassisches_Tiramisu' },
    });
    expect(page.content).toContain('Mascarpone');
    await h.jobs.ingest({
      connectorId: `wiki-${ws}`,
      externalId: page.id,
      op: 'upsert',
      pushId: 'Desserts/tiramisu.md',
    });
    expect(await status('Desserts/tiramisu.md')).toMatchObject({
      status: 'indexed',
      target: 'wiki',
      documentId: expect.any(String),
    });

    const again = await h.call(
      'PUT',
      `/api/push/${ws}/items/${encodeURIComponent('Desserts/tiramisu.md')}?target=wiki&space=rezepte`,
      {
        as: wikiKey,
        raw: { data: md(text), type: 'text/markdown' },
        headers: { 'x-kb-metadata': meta },
      },
    );
    expect(await again.json()).toMatchObject({ unchanged: true });

    expect(
      (
        await push(
          'Desserts/tiramisu.md',
          md(`${text}\nMehr Kakao.\n`),
          'text/markdown',
          '?target=wiki&space=rezepte',
          wikiKey,
        )
      ).status,
    ).toBe(202);
    expect((await h.json('GET', `/api/wiki/pages/${page.id}`)).version).toBe(2);
  });

  it('needs a space, Markdown or text, and the scope wiki:write for the wiki', async () => {
    expect((await push('a.md', md('x'), 'text/markdown', '?target=wiki', wikiKey)).status).toBe(400);
    expect((await push('a.md', md('x'), 'text/markdown', '?target=wiki&space=gibtsnicht', wikiKey)).status).toBe(404);
    expect((await push('a.png', png(), 'image/png', '?target=wiki&space=rezepte', wikiKey)).status).toBe(422);
    expect((await push('b.md', md('x'), 'text/markdown', '?target=wiki&space=rezepte', ingestKey)).status).toBe(403);
  });

  it('deletes where the item lies', async () => {
    const page = await h.json(
      'GET',
      `/api/wiki/spaces/${spaceId}/page?path=${encodeURIComponent('Desserts/tiramisu')}`,
    );
    expect(
      (await h.call('DELETE', `/api/push/${ws}/items/${encodeURIComponent('Desserts/tiramisu.md')}`, { as: wikiKey }))
        .status,
    ).toBe(202);
    expect((await h.call('GET', `/api/wiki/pages/${page.id}`)).status).toBe(404);

    expect(
      (await h.call('DELETE', `/api/push/${ws}/items/${encodeURIComponent('crm/handbuch.pdf')}`, { as: ingestKey }))
        .status,
    ).toBe(202);
    expect(await h.rt.storage.head(pushKeys(uploadPrefix(ws), 'crm/handbuch.pdf').file)).toBeNull();
    await h.jobs.ingest({
      connectorId: `upload-${ws}`,
      externalId: 'crm/handbuch.pdf',
      op: 'delete',
      pushId: 'crm/handbuch.pdf',
    });
    expect((await docs(`upload-${ws}`)).some((d) => d.source.externalId === 'crm/handbuch.pdf')).toBe(false);
    expect(await status('crm/handbuch.pdf')).toMatchObject({ status: 'unknown' });
  });
});
