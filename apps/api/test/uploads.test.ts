import { pushKeys, uploadPrefix } from '@yacrag/connectors';
import { QUEUES, type PgBossJobQueue } from '@yacrag/db-rag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { form, pdf, png, startHarness, type Harness } from './harness.ts';

let h: Harness;
let ws: string;
let member: string;
let outsider: string;
let key: string;
beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Medien' } })).id;
  const other = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Fremd' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'medien', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'fremd', workspaceId: other, workspaceRole: 'member', tenantRole: null },
  });
  member = await h.person('Mia', ['medien']);
  outsider = await h.person('Otto', ['fremd']);
  const created = await h.json('POST', '/api/admin/keys', {
    body: {
      name: 'system',
      workspaceIds: [ws],
      scopes: ['ingest:write', 'search:read'],
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    },
  });
  key = `Bearer ${created.key}`;
}, 120_000);
afterAll(() => h?.close(), 60_000);

/** Uploads like the media page, then runs the ingest job the API queued. */
async function upload(name: string, data: Buffer, type: string, as = member) {
  const res = await h.call('PUT', `/api/uploads/${ws}/${encodeURIComponent(name)}`, {
    as,
    raw: { data: form(name, data, type) },
  });
  expect(res.status).toBe(202);
  await h.jobs.ingest({ connectorId: `upload-${ws}`, externalId: name, op: 'upsert' });
}

const docs = async (connectorId = `upload-${ws}`, extra = '') =>
  (await h.json('GET', `/api/documents?workspaceId=${ws}&connectorId=${connectorId}${extra}`)).items as {
    id: string;
    title: string;
    filetype: string;
    mimeType: string;
    source: { type: string; externalId: string };
  }[];

describe('uploads from the media page', () => {
  it('land in uploads/<workspace>/ and the built-in source „Uploads“', async () => {
    await upload('handbuch.pdf', pdf(['Seite eins', 'Zweite Seite Zitronenfalter']), 'application/pdf');
    expect(await h.rt.storage.head(pushKeys(uploadPrefix(ws), 'handbuch.pdf').file)).not.toBeNull();
    const src = (await h.json('GET', '/api/admin/connectors')).find((c: { id: string }) => c.id === `upload-${ws}`);
    expect(src).toMatchObject({ type: 'upload', name: 'Uploads' });
    const [doc] = await docs();
    expect(doc).toMatchObject({
      title: 'handbuch',
      filetype: 'pdf',
      source: { type: 'upload', externalId: 'handbuch.pdf' },
    });
  });

  it('are searchable in the standard knowledge base, with the page of the hit', async () => {
    const { hits } = await h.json('POST', '/api/search', {
      body: { query: 'Zitronenfalter', filters: { kbIds: [ws] } },
    });
    expect(hits[0]).toMatchObject({ title: 'handbuch', position: { page: 2 } });
  });

  it('are for people of the workspace only, not for keys or other workspaces', async () => {
    const f = () => ({ data: form('x.png', png(), 'image/png') });
    expect((await h.call('PUT', `/api/uploads/${ws}/x.png`, { as: outsider, raw: f() })).status).toBe(403);
    expect((await h.call('PUT', `/api/uploads/${ws}/x.png`, { as: key, raw: f() })).status).toBe(403);
  });

  it('the push API stays with service keys', async () => {
    const raw = () => ({ data: form('x.png', png(), 'image/png') });
    expect((await h.call('PUT', `/api/push/${ws}/items/uploads/x.png`, { as: member, raw: raw() })).status).toBe(403);
    expect([200, 202]).toContain(
      (await h.call('PUT', `/api/push/${ws}/items/system/x.png`, { as: key, raw: raw() })).status,
    );
  });

  it('can be deleted again', async () => {
    await upload('weg.png', png(), 'image/png');
    expect((await docs()).some((d) => d.title === 'weg')).toBe(true);
    expect((await h.call('DELETE', `/api/uploads/${ws}/weg.png`, { as: member })).status).toBe(202);
    expect(await h.rt.storage.head(pushKeys(uploadPrefix(ws), 'weg.png').file)).toBeNull();
    await h.jobs.ingest({ connectorId: `upload-${ws}`, externalId: 'weg.png', op: 'delete' });
    expect((await docs()).some((d) => d.title === 'weg')).toBe(false);
  });

  it('only the uploader or a workspace admin replaces or deletes a file', async () => {
    const other = await h.person('Max', ['medien']);
    await upload('mias.png', png(), 'image/png');
    const raw = () => ({ data: form('mias.png', png(), 'image/png') });
    expect((await h.call('PUT', `/api/uploads/${ws}/mias.png`, { as: other, raw: raw() })).status).toBe(403);
    expect((await h.call('DELETE', `/api/uploads/${ws}/mias.png`, { as: other })).status).toBe(403);
    expect((await h.call('PUT', `/api/uploads/${ws}/mias.png`, { as: member, raw: raw() })).status).toBe(202);
    // The admin (default caller) may delete anyone's file.
    expect((await h.call('DELETE', `/api/uploads/${ws}/mias.png`)).status).toBe(202);
    await h.jobs.ingest({ connectorId: `upload-${ws}`, externalId: 'mias.png', op: 'delete' });
  });

  it('the media filter returns only the asked file types', async () => {
    await upload('bild.png', png(), 'image/png');
    const images = await docs(`upload-${ws}`, '&filetype=png&filetype=jpg');
    expect(images.map((d) => d.title)).toEqual(['bild']);
    expect((await h.call('GET', `/api/documents?filetype=exe`)).status).toBe(400);
  });
});

describe('original file and preview', () => {
  const byTitle = async (t: string) => (await docs()).find((d) => d.title === t)!;

  it('says whether the platform keeps the file', async () => {
    const d = await byTitle('handbuch');
    expect(await h.json('GET', `/api/documents/${d.id}`)).toMatchObject({ hasFile: true });
  });

  it('lists uploads with hasFile, so lists open them only through the protected file route', async () => {
    const items = (await h.json('GET', `/api/documents?workspaceId=${ws}&connectorId=upload-${ws}`)).items as {
      hasFile: boolean;
    }[];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((d) => d.hasFile)).toBe(true);
  });

  it('shows PDFs and images inline only when asked, downloads with the file name', async () => {
    const d = await byTitle('handbuch');
    const dl = await h.call('GET', `/api/documents/${d.id}/file`);
    expect(dl.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''handbuch.pdf");
    const inline = await h.call('GET', `/api/documents/${d.id}/file?inline=1`);
    expect(inline.headers.get('content-type')).toBe('application/pdf');
    expect(inline.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(inline.headers.get('x-content-type-options')).toBe('nosniff');
    expect(
      Buffer.from(await inline.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');
  });

  it('blocks an SVG (it could carry script) and never serves it', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await upload('logo.svg', svg, 'image/svg+xml');
    const d = (await docs()).find((x) => x.source.externalId === 'logo.svg');
    expect(d).toBeDefined();
    const detail = (await h.json('GET', `/api/documents/${d!.id}`, { as: member })) as {
      processingStatus: string;
      hasFile: boolean;
    };
    expect(detail).toMatchObject({ processingStatus: 'blocked', hasFile: false });
    expect((await h.call('GET', `/api/documents/${d!.id}/file?inline=1`, { as: member })).status).toBe(404);
  });

  it('hides documents of other workspaces', async () => {
    const d = await byTitle('handbuch');
    expect((await h.call('GET', `/api/documents/${d.id}`, { as: outsider })).status).toBe(404);
    expect((await h.call('GET', `/api/documents/${d.id}/file`, { as: outsider })).status).toBe(404);
  });
});

describe('indexing state of uploads', () => {
  const put = async (name: string) =>
    (await h.json('PUT', `/api/uploads/${ws}/${name}`, {
      as: member,
      raw: { data: form(name, Buffer.from(`Text ${name}`), 'text/plain') },
    })) as {
      jobId: string;
    };
  const status = (jobIds: string[], as = member) =>
    h.call('POST', `/api/uploads/${ws}/status`, { as, body: { jobIds } });
  const states = async (jobIds: string[]) =>
    (await (await status(jobIds)).json()) as { jobId: string; state: string; message: string | null }[];

  it('follows the ingest job: waiting, running, done; a retry waits again with its error', async () => {
    const a = await put('status-a.txt');
    const b = await put('status-b.txt');
    expect((await states([a.jobId])).map((x) => x.state)).toEqual(['waiting']);
    // Like the worker: take every queued ingest job, finish one, let the other fail once (retries remain).
    const { boss } = h.rt.jobs as PgBossJobQueue;
    await boss.fetch(QUEUES.ingest, { batchSize: 1000 });
    expect((await states([a.jobId, b.jobId])).map((x) => x.state)).toEqual(['running', 'running']);
    await boss.complete(QUEUES.ingest, a.jobId);
    await boss.fail(QUEUES.ingest, b.jobId, { message: 'kaputt' });
    expect(await states([a.jobId, b.jobId])).toEqual([
      { jobId: a.jobId, state: 'done', message: null },
      { jobId: b.jobId, state: 'waiting', message: 'kaputt' },
    ]);
  });

  it('tells nothing about other jobs, and only to members', async () => {
    const other = await h.rt.jobs.send(QUEUES.ingest, { connectorId: 'upload-anderer', externalId: 'x', op: 'upsert' });
    const unknown = crypto.randomUUID();
    expect((await states([other!, unknown])).map((x) => x.state)).toEqual(['unknown', 'unknown']);
    expect((await status([unknown], outsider)).status).toBe(403);
    expect((await status([])).status).toBe(422);
  });
});
