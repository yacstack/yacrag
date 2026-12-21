import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { form, startHarness, type Harness } from './harness.ts';

let h: Harness;
let ws: string;
beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Wissen' } })).id;
}, 120_000);
afterAll(() => h?.close(), 60_000);

const kbsOf = async (workspaceId: string) =>
  h.json<{ id: string; name: string; isDefault: boolean; color: string | null }[]>(
    'GET',
    `/api/kbs?workspaceId=${workspaceId}`,
  );

describe('standard knowledge base', () => {
  it('every new workspace gets „Alle Inhalte“ with the workspace ID, listed first', async () => {
    const [first] = await kbsOf(ws);
    expect(first).toMatchObject({ id: ws, name: 'Alle Inhalte', isDefault: true, color: null });
  });

  it('can be renamed and coloured, never filled with lists or deleted', async () => {
    const kb = await h.json('PUT', `/api/admin/kbs/${ws}`, {
      body: { workspaceId: ws, name: 'Alles', sourceIds: ['egal'], color: '#1f6feb' },
    });
    expect(kb).toMatchObject({ name: 'Alles', color: '#1f6feb', sourceIds: [], isDefault: true });
    expect((await h.call('DELETE', `/api/admin/kbs/${ws}`)).status).toBe(400);
    expect((await kbsOf(ws))[0]).toMatchObject({ name: 'Alles', color: '#1f6feb' });
  });

  it('carries a title and primary colours for light and dark, also for the standard one', async () => {
    const body = {
      workspaceId: ws,
      name: 'Alles',
      title: '  Hochschul-Wissen ',
      accentLight: '#4a5c66',
      accentDark: '#80ba24',
    };
    expect(await h.json('PUT', `/api/admin/kbs/${ws}`, { body })).toMatchObject({
      title: 'Hochschul-Wissen',
      accentLight: '#4a5c66',
      accentDark: '#80ba24',
    });
    expect((await kbsOf(ws))[0]).toMatchObject({
      title: 'Hochschul-Wissen',
      accentLight: '#4a5c66',
      accentDark: '#80ba24',
    });
    const bad = await h.call('PUT', `/api/admin/kbs/${ws}`, { body: { ...body, accentDark: 'green' } });
    expect(bad.status).toBe(422);
    const cleared = await h.json('PUT', `/api/admin/kbs/${ws}`, {
      body: { workspaceId: ws, name: 'Alles', title: '', color: '#1f6feb' },
    });
    expect(cleared).toMatchObject({ title: null, accentLight: null, accentDark: null });
  });
});

describe('own knowledge bases', () => {
  it('may be created empty and filled later; an empty one finds nothing', async () => {
    const empty = await h.json('POST', '/api/admin/kbs', { body: { workspaceId: ws, name: 'Leer' } });
    expect(empty).toMatchObject({ sourceIds: [], wikiSpaceIds: [], folders: [] });
    const { hits } = await h.json('POST', '/api/search', { body: { query: 'Inhalt', filters: { kbIds: [empty.id] } } });
    expect(hits).toEqual([]);
    expect((await h.call('DELETE', `/api/admin/kbs/${empty.id}`)).status).toBeLessThan(300);
  });

  it('accept a colour as #rrggbb only', async () => {
    const bad = await h.call('POST', '/api/admin/kbs', {
      body: { workspaceId: ws, name: 'Bunt', sourceIds: [`upload-${ws}`], color: 'red' },
    });
    expect([400, 422]).toContain(bad.status);
  });

  it('are created, coloured, updated and deleted', async () => {
    const kb = await h.json('POST', '/api/admin/kbs', {
      body: { workspaceId: ws, name: 'Uploads', sourceIds: [`upload-${ws}`], color: '#d4a72c' },
    });
    expect(kb).toMatchObject({ name: 'Uploads', color: '#d4a72c', isDefault: false });
    const up = await h.json('PUT', `/api/admin/kbs/${kb.id}`, {
      body: { workspaceId: ws, name: 'Uploads 2', sourceIds: [`upload-${ws}`], color: null },
    });
    expect(up).toMatchObject({ name: 'Uploads 2', color: null });
    expect((await h.call('DELETE', `/api/admin/kbs/${kb.id}`)).status).toBe(204);
    expect((await kbsOf(ws)).map((k) => k.id)).toEqual([ws]);
  });

  it('only workspace admins change them', async () => {
    await h.json('POST', '/api/admin/mappings', {
      body: { idpGroup: 'kb-members', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
    });
    const member = await h.person('Mitglied', ['kb-members']);
    const res = await h.call('POST', '/api/admin/kbs', {
      as: member,
      body: { workspaceId: ws, name: 'Nope', sourceIds: [`upload-${ws}`] },
    });
    expect(res.status).toBe(403);
    expect((await kbsOf(ws)).length).toBeGreaterThan(0);
  });
});

describe('contents of a knowledge base', () => {
  it('lists the documents the chat searches in it, and nothing outside', async () => {
    for (const name of ['eins.txt', 'zwei.txt']) {
      const res = await h.call('PUT', `/api/uploads/${ws}/${name}`, {
        raw: { data: form(name, Buffer.from(`Inhalt ${name}`), 'text/plain') },
      });
      expect(res.status).toBe(202);
      await h.jobs.ingest({ connectorId: `upload-${ws}`, externalId: name, op: 'upsert' });
    }
    const list = (kbId: string, q = '') =>
      h.json<{ total: number; items: { title: string }[] }>('GET', `/api/documents?kbId=${kbId}${q}`);
    const uploads = await h.json('POST', '/api/admin/kbs', {
      body: { workspaceId: ws, name: 'Dateien', sourceIds: [`upload-${ws}`] },
    });
    expect((await list(uploads.id)).total).toBe(2);
    expect((await list(uploads.id, '&q=zwei')).total).toBe(1);
    // The standard knowledge base holds everything of the workspace.
    expect((await list(ws)).total).toBe(2);
    // A folder that holds nothing: no documents, not the whole source.
    const folder = await h.json('POST', '/api/admin/kbs', {
      body: { workspaceId: ws, name: 'Ordner', folders: [{ sourceId: `upload-${ws}`, path: 'nichts' }] },
    });
    expect((await list(folder.id)).total).toBe(0);
  });

  it('an upload into a folder belongs to a knowledge base with that folder, titled by its file name', async () => {
    const name = 'Planung/drei.txt';
    const res = await h.call('PUT', `/api/uploads/${ws}/${encodeURIComponent(name)}`, {
      raw: { data: form('drei.txt', Buffer.from('Inhalt drei'), 'text/plain') },
    });
    expect(res.status).toBe(202);
    await h.jobs.ingest({ connectorId: `upload-${ws}`, externalId: name, op: 'upsert' });
    const kb = await h.json('POST', '/api/admin/kbs', {
      body: { workspaceId: ws, name: 'Planung', folders: [{ sourceId: `upload-${ws}`, path: 'Planung' }] },
    });
    const docs = await h.json<{ total: number; items: { title: string }[] }>('GET', `/api/documents?kbId=${kb.id}`);
    expect(docs.items.map((d) => d.title)).toEqual(['drei']);
  });
});

describe('chats by knowledge base', () => {
  it('the chat list names the knowledge bases chosen in a chat, so the sidebar can file it', async () => {
    const kb = await h.json<{ id: string }>('POST', '/api/admin/kbs', {
      body: { workspaceId: ws, name: 'Chatgruppe', sourceIds: [`upload-${ws}`] },
    });
    const ask = async (message: string, kbIds?: string[]) => {
      const res = await h.call('POST', '/api/chat', {
        body: { message, workspaceId: ws, ...(kbIds ? { filters: { kbIds } } : {}) },
      });
      expect(res.status).toBe(200);
      await res.text();
    };
    await ask('Frage mit Wissensbasis', [kb.id]);
    await ask('Frage ohne Wissensbasis');
    const chats = await h.json<{ title: string; kbIds: string[] }[]>('GET', `/api/chats?workspaceId=${ws}`);
    const byTitle = new Map(chats.map((c) => [c.title, c.kbIds]));
    expect([...byTitle.entries()].find(([t]) => t.startsWith('Frage mit'))?.[1]).toEqual([kb.id]);
    expect([...byTitle.entries()].find(([t]) => t.startsWith('Frage ohne'))?.[1]).toEqual([]);
  });
});
