import { createServer, type Server } from 'node:http';
import { copyKeys } from '@yacrag/connectors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.ts';

/** A small website like example.com: no /sitemap.xml, robots.txt names a sitemap index. */
const pages = new Map<string, string>([
  ['/', '<html><head><title>Start</title></head><body><main>Willkommen bei Beispiel</main></body></html>'],
  ['/produkt', '<html><head><title>Produkt</title></head><body><main>Unser Produkt Kolibri</main></body></html>'],
  ['/blog', '<html><head><title>Blog</title></head><body><main>Neuigkeiten</main></body></html>'],
]);
let server: Server;
let site: string;
let h: Harness;
let ws: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const host = `http://${req.headers.host}`;
    if (req.url === '/robots.txt')
      return res
        .writeHead(200, { 'content-type': 'text/plain' })
        .end(`User-agent: *\nAllow: /\nSitemap: ${host}/sitemap-index.xml\n`);
    if (req.url === '/sitemap-index.xml')
      return res
        .writeHead(200, { 'content-type': 'application/xml' })
        .end(`<sitemapindex><sitemap><loc>${host}/sitemap-0.xml</loc></sitemap></sitemapindex>`);
    if (req.url === '/sitemap-0.xml')
      return res
        .writeHead(200, { 'content-type': 'application/xml' })
        .end(`<urlset>${[...pages.keys()].map((p) => `<url><loc>${host}${p}</loc></url>`).join('')}</urlset>`);
    const html = pages.get(req.url ?? '');
    if (!html) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const a = server.address();
  site = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Web' } })).id;
}, 120_000);
afterAll(async () => {
  await h?.close();
  await new Promise<void>((r) => server.close(() => r()));
}, 60_000);

async function webSource(name: string, extra: Record<string, unknown> = {}) {
  return h.json('POST', '/api/admin/connectors', {
    body: {
      name,
      type: 'web',
      workspaceIds: [ws],
      config: { startUrl: `${site}/sitemap-index.xml`, mode: 'sitemap', delayMs: 0 },
      confirmReadableByAll: true,
      scheduleMinutes: 1440,
      ...extra,
    },
  });
}

describe('web source in sitemap mode', () => {
  let id: string;

  it('follows the sitemap index and indexes every page', async () => {
    id = (await webSource('Beispiel')).id;
    await h.jobs.sync({ connectorId: id, trigger: 'manual', full: true });
    const detail = await h.json('GET', `/api/admin/connectors/${id}`);
    expect(detail.sync).toMatchObject({ status: 'ok', documents: 3, failed: 0 });
  });

  it('shows the details of a run: counters, documents and log', async () => {
    const r = await h.json('GET', `/api/admin/connectors/${id}/runs/latest`);
    expect(r.run).toMatchObject({ status: 'ok', added: 3 });
    expect(r.documents.map((d: { uri: string }) => d.uri).sort()).toEqual([
      `${site}/`,
      `${site}/blog`,
      `${site}/produkt`,
    ]);
    const same = await h.json('GET', `/api/admin/connectors/${id}/runs/${r.run.id}`);
    expect(same.run.id).toBe(r.run.id);
    expect((await h.call('GET', `/api/admin/connectors/${id}/runs/abc`)).status).toBe(404);
    expect((await h.call('GET', `/api/admin/connectors/${id}/runs/999999`)).status).toBe(404);
  });

  it('lists the pages of the source, searchable by title and address', async () => {
    const all = await h.json('GET', `/api/documents?connectorId=${id}`);
    expect(all.total).toBe(3);
    const byUrl = await h.json('GET', `/api/documents?connectorId=${id}&q=${encodeURIComponent('/blog')}`);
    expect(byUrl.items.map((d: { source: { uri: string } }) => d.source.uri)).toEqual([`${site}/blog`]);
    const byTitle = await h.json('GET', `/api/documents?connectorId=${id}&q=Produkt`);
    expect(byTitle.items.map((d: { title: string }) => d.title)).toEqual(['Produkt']);
  });

  it('lists every website page of the workspaces by source type (documents page)', async () => {
    const web = await h.json('GET', `/api/documents?sourceType=web&limit=200`);
    const items = web.items as { connectorId: string; source: { type: string } }[];
    expect(items.every((d) => d.source.type === 'web')).toBe(true);
    expect(items.filter((d) => d.connectorId === id)).toHaveLength(3);
    expect((await h.call('GET', `/api/documents?sourceType=nope`)).status).toBe(400);
  });

  it('a full run removes vanished pages and logs them', async () => {
    pages.delete('/blog');
    await h.jobs.sync({ connectorId: id, trigger: 'manual', full: true });
    const r = await h.json('GET', `/api/admin/connectors/${id}/runs/latest`);
    expect(r.run).toMatchObject({ status: 'ok', deleted: 1 });
    expect(r.log).toEqual([
      expect.objectContaining({
        level: 'info',
        external_id: `${site}/blog`,
        message: expect.stringContaining('Entfernt'),
      }),
    ]);
    pages.set('/blog', '<html><head><title>Blog</title></head><body><main>Neuigkeiten</main></body></html>');
  });

  it('reports a missing sitemap.xml with its address; deletes nothing', async () => {
    const bare = createServer((_req, res) => res.writeHead(404).end());
    await new Promise<void>((r) => bare.listen(0, '127.0.0.1', r));
    const a = bare.address();
    const url = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
    try {
      const src = await h.json('POST', '/api/admin/connectors', {
        body: {
          name: 'Ohne',
          type: 'web',
          workspaceIds: [ws],
          config: { startUrl: `${url}/sitemap.xml`, mode: 'sitemap', delayMs: 0 },
          confirmReadableByAll: true,
          scheduleMinutes: 1440,
        },
      });
      await h.jobs.sync({ connectorId: src.id, trigger: 'manual', full: true }).catch(() => undefined);
      const r = await h.json('GET', `/api/admin/connectors/${src.id}/runs/latest`);
      expect(r.run.status).toBe('unreachable');
      expect(r.run.message).toContain(`${url}/sitemap.xml`);
    } finally {
      await new Promise<void>((r) => bare.close(() => r()));
    }
  });
});

describe('sync cancel', () => {
  it('refuses when nothing runs, accepts while a run is active', async () => {
    const id = (await webSource('Abbrechen')).id;
    expect((await h.call('POST', `/api/admin/connectors/${id}/sync/cancel`)).status).toBe(400);
    await h.rt.state.start(id);
    expect((await h.call('POST', `/api/admin/connectors/${id}/sync/cancel`)).status).toBe(202);
  });
});

describe('cron schedule', () => {
  it('is stored, kept by a PATCH that leaves it out, and cleared with null', async () => {
    const created = await webSource('Cron', { scheduleCron: '0 3 * * 1', paused: true });
    expect(created.scheduleCron).toBe('0 3 * * 1');
    const id = created.id;
    expect(
      await h.json('PATCH', `/api/admin/connectors/${id}`, { body: { paused: true, scheduleMinutes: 1440 } }),
    ).toMatchObject({
      scheduleCron: '0 3 * * 1',
    });
    expect(await h.json('PATCH', `/api/admin/connectors/${id}`, { body: { scheduleCron: null } })).toMatchObject({
      scheduleCron: null,
    });
  });

  it('refuses invalid expressions and runs closer than 5 minutes', async () => {
    for (const scheduleCron of ['0 3 * *', '61 * * * *', '* * * * *']) {
      const res = await h.call('POST', '/api/admin/connectors', {
        body: {
          name: 'Falsch',
          type: 'web',
          workspaceIds: [ws],
          config: { startUrl: `${site}/` },
          confirmReadableByAll: true,
          scheduleCron,
        },
      });
      expect(res.status).toBe(422);
    }
  });

  it('takes a valid time zone in the settings only', async () => {
    expect((await h.call('PUT', '/api/admin/settings', { body: { scheduleTimezone: 'Mars/Olympus' } })).status).toBe(
      422,
    );
    expect(await h.json('PUT', '/api/admin/settings', { body: { scheduleTimezone: 'UTC' } })).toMatchObject({
      scheduleTimezone: 'UTC',
    });
    await h.json('PUT', '/api/admin/settings', { body: { scheduleTimezone: 'Europe/Berlin' } });
  });
});

describe('keep a copy in S3', () => {
  it('stores every original and serves it as the document file', async () => {
    const id = (await webSource('Kopie', { keepCopy: true })).id;
    await h.jobs.sync({ connectorId: id, trigger: 'manual', full: true });
    expect(await h.rt.storage.head(copyKeys(id, `${site}/produkt`).file)).not.toBeNull();
    const { items } = await h.json('GET', `/api/documents?workspaceId=${ws}&connectorId=${id}`);
    const doc = items.find((d: { source: { externalId: string } }) => d.source.externalId === `${site}/produkt`);
    expect(await h.json('GET', `/api/documents/${doc.id}`)).toMatchObject({ hasFile: true });
    const file = await h.call('GET', `/api/documents/${doc.id}/file?inline=1`);
    expect(file.status).toBe(200);
    // HTML is never shown inline from the platform's origin.
    expect(file.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(await file.text()).toContain('Kolibri');
  });

  it('is refused for source types without copies, e.g. the built-in uploads', async () => {
    expect(
      (await h.call('PATCH', `/api/admin/connectors/upload-${ws}`, { body: { keepCopy: true } })).status,
    ).toBeGreaterThanOrEqual(400);
  });
});

describe('built-in sources', () => {
  it('cannot be deleted or reconfigured, only recoloured', async () => {
    await h.call('PUT', `/api/uploads/${ws}/a.txt`, { raw: { data: Buffer.from('Hallo'), type: 'text/plain' } });
    expect((await h.call('DELETE', `/api/admin/connectors/upload-${ws}`)).status).toBe(400);
    expect((await h.call('PATCH', `/api/admin/connectors/upload-${ws}`, { body: { config: { x: 1 } } })).status).toBe(
      400,
    );
    expect((await h.call('PATCH', `/api/admin/connectors/upload-${ws}`, { body: { color: '#2da44e' } })).status).toBe(
      200,
    );
  });
});
