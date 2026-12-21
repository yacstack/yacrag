import { createServer, type Server } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdminService } from '@yacrag/services';
import { extensions } from '../src/ee.ts';
import { startHarness, type Harness } from './harness.ts';

/**
 * Source webhooks over HTTP, end to end: token handling, what deleting a source does to its webhook and
 * documents, and that a SharePoint source cancels its Graph subscriptions before it goes.
 */
const pages = new Map<string, string>([
  ['/', '<html><head><title>Start</title></head><body><main>Willkommen bei Beispiel</main></body></html>'],
  ['/produkt', '<html><head><title>Produkt</title></head><body><main>Unser Produkt Kolibri</main></body></html>'],
]);
let server: Server;
let site: string;
let h: Harness;
let ws: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const host = `http://${req.headers.host}`;
    if (req.url === '/sitemap.xml')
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
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Hooks' } })).id;
}, 120_000);
afterAll(async () => {
  await h?.close();
  await new Promise<void>((r) => server.close(() => r()));
}, 60_000);
afterEach(() => vi.unstubAllGlobals());

const webSource = (name: string, paused = false) =>
  h.json('POST', '/api/admin/connectors', {
    body: {
      name,
      type: 'web',
      workspaceIds: [ws],
      config: { startUrl: `${site}/sitemap.xml`, mode: 'sitemap', delayMs: 0 },
      confirmReadableByAll: true,
      scheduleMinutes: 1440,
      paused,
    },
  });

/** The hook as an external system calls it: no session, no CSRF header. */
const hook = (id: string, authorization?: string) =>
  h.call('POST', `/api/hooks/sources/${id}`, {
    as: null,
    noCsrf: true,
    headers: authorization ? { authorization } : {},
  });

describe('source webhook over HTTP', () => {
  let id: string;
  let token: string;

  it('is created by an admin and shown once with its URL', async () => {
    id = (await webSource('Mit Webhook')).id;
    const created = await h.json('POST', `/api/admin/connectors/${id}/webhook`);
    token = created.token;
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(created.url).toMatch(new RegExp(`/api/hooks/sources/${id}$`));
    const detail = await h.json('GET', `/api/admin/connectors/${id}`);
    expect(JSON.stringify(detail)).not.toContain(token);
  });

  it('needs the CSRF header to be created or removed from a browser session', async () => {
    expect((await h.call('POST', `/api/admin/connectors/${id}/webhook`, { noCsrf: true })).status).toBe(403);
    expect((await h.call('DELETE', `/api/admin/connectors/${id}/webhook`, { noCsrf: true })).status).toBe(403);
  });

  it('starts a sync with the token, as Bearer or bare, without session or CSRF header', async () => {
    const bearer = await hook(id, `Bearer ${token}`);
    expect(bearer.status).toBe(202);
    expect(await bearer.json()).toEqual({ queued: true });
    expect((await hook(id, token)).status).toBe(202);
  });

  it('refuses a wrong token, no token and an unknown source alike', async () => {
    for (const res of [
      await hook(id, 'Bearer falsch'),
      await hook(id),
      await hook('00000000-0000-4000-8000-000000000000', `Bearer ${token}`),
    ]) {
      expect(res.status).toBe(401);
      expect((await res.json()).error).toBe('invalid_token');
    }
  });

  it('does not queue a sync for a paused source', async () => {
    await h.json('PATCH', `/api/admin/connectors/${id}`, { body: { paused: true } });
    expect(await (await hook(id, `Bearer ${token}`)).json()).toEqual({ queued: false });
    await h.json('PATCH', `/api/admin/connectors/${id}`, { body: { paused: false } });
  });

  it('rotating the token makes the old one invalid', async () => {
    const next = (await h.json('POST', `/api/admin/connectors/${id}/webhook`)).token;
    expect((await hook(id, `Bearer ${token}`)).status).toBe(401);
    expect((await hook(id, `Bearer ${next}`)).status).toBe(202);
    token = next;
  });

  it('removing the webhook makes the token invalid, the source stays', async () => {
    expect((await h.call('DELETE', `/api/admin/connectors/${id}/webhook`)).status).toBeLessThan(300);
    expect((await hook(id, `Bearer ${token}`)).status).toBe(401);
    expect((await h.call('GET', `/api/admin/connectors/${id}`)).status).toBe(200);
  });

  it('deleting the source makes its token invalid', async () => {
    const other = (await webSource('Wird gelöscht', true)).id;
    const t = (await h.json('POST', `/api/admin/connectors/${other}/webhook`)).token;
    expect((await h.call('DELETE', `/api/admin/connectors/${other}`)).status).toBe(202);
    expect((await hook(other, `Bearer ${t}`)).status).toBe(401);
  });
});

describe('deleting a source and its documents', () => {
  const docs = async (connectorId: string) =>
    (await h.json('GET', `/api/documents?workspaceId=${ws}&connectorId=${connectorId}&limit=50`)).items as unknown[];

  it('keepDocuments: the documents stay searchable in the workspace', async () => {
    const id = (await webSource('Behalten')).id;
    await h.jobs.sync({ connectorId: id, trigger: 'manual', full: true });
    expect(await docs(id)).toHaveLength(2);
    expect((await h.call('DELETE', `/api/admin/connectors/${id}?keepDocuments=true`)).status).toBe(202);
    expect(await docs(id)).toHaveLength(2);
    const hits = await h.json('POST', '/api/search', { body: { query: 'Kolibri', filters: { workspaceIds: [ws] } } });
    expect(JSON.stringify(hits)).toContain('Kolibri');
  });

  it('default: the cleanup removes every document of the source', async () => {
    const id = (await webSource('Weg damit')).id;
    await h.jobs.sync({ connectorId: id, trigger: 'manual', full: true });
    expect(await docs(id)).toHaveLength(2);
    expect((await h.call('DELETE', `/api/admin/connectors/${id}`)).status).toBe(202);
    await h.jobs.cleanup({ kind: 'connector-deleted', connectorId: id });
    expect(await docs(id)).toHaveLength(0);
  });
});

describe.skipIf(!extensions.connectors.sharepoint)('deleting a SharePoint source with push', () => {
  it('cancels its Graph subscriptions first and forgets them', async () => {
    const id = (
      await h.json('POST', '/api/admin/connectors', {
        body: {
          name: 'SharePoint mit Push',
          type: 'sharepoint',
          workspaceIds: [ws],
          config: {
            tenantId: 't1',
            site: 'contoso.sharepoint.com:/sites/hr',
            auth: 'application',
            drives: ['Dokumente'],
            push: true,
          },
          secrets: { clientId: 'c', clientSecret: 's' },
          confirmReadableByAll: true,
          scheduleMinutes: 1440,
          paused: true,
        },
      })
    ).id;
    const sub = {
      resource: '/drives/d1/root',
      clientState: 'x',
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    };
    await h.rt.state.setPushState(id, {
      subscriptions: [
        { id: 'sub1', ...sub },
        { id: 'sub2', ...sub },
      ],
      checkedAt: new Date().toISOString(),
      error: null,
    });
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.includes('login.microsoftonline.com')) return Response.json({ access_token: 'at', expires_in: 3600 });
      calls.push(`${init.method ?? 'GET'} ${url.replace('https://graph.microsoft.com/v1.0', '')}`);
      return new Response(null, { status: 204 });
    });
    expect((await h.call('DELETE', `/api/admin/connectors/${id}`)).status).toBe(202);
    expect(calls).toEqual(['DELETE /subscriptions/sub1', 'DELETE /subscriptions/sub2']);
    expect(await h.rt.state.pushState(id)).toBeNull();
  });

  it('still deletes the source when Graph refuses', async () => {
    const id = (
      await h.json('POST', '/api/admin/connectors', {
        body: {
          name: 'SharePoint Graph down',
          type: 'sharepoint',
          workspaceIds: [ws],
          config: {
            tenantId: 't1',
            site: 'contoso.sharepoint.com:/sites/hr',
            auth: 'application',
            drives: ['Dokumente'],
            push: true,
          },
          secrets: { clientId: 'c', clientSecret: 's' },
          confirmReadableByAll: true,
          scheduleMinutes: 1440,
          paused: true,
        },
      })
    ).id;
    const sub = {
      id: 'sub1',
      resource: '/drives/d1/root',
      clientState: 'x',
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    };
    await h.rt.state.setPushState(id, { subscriptions: [sub], checkedAt: new Date().toISOString(), error: null });
    vi.stubGlobal('fetch', async (input: string | URL) =>
      String(input).includes('login.microsoftonline.com')
        ? Response.json({ access_token: 'at', expires_in: 3600 })
        : Response.json({ error: { code: 'Forbidden', message: 'nope' } }, { status: 403 }),
    );
    expect((await h.call('DELETE', `/api/admin/connectors/${id}`)).status).toBe(202);
    expect((await h.call('GET', `/api/admin/connectors/${id}`)).status).toBe(404);
    expect(await h.rt.state.pushState(id)).toBeNull();
  });

  it('does not hang when Graph does not answer: the delete goes on after the time limit', async () => {
    const id = (
      await h.json('POST', '/api/admin/connectors', {
        body: {
          name: 'SharePoint Graph hängt',
          type: 'sharepoint',
          workspaceIds: [ws],
          config: {
            tenantId: 't1',
            site: 'contoso.sharepoint.com:/sites/hr',
            auth: 'application',
            drives: ['Dokumente'],
            push: true,
          },
          secrets: { clientId: 'c', clientSecret: 's' },
          confirmReadableByAll: true,
          scheduleMinutes: 1440,
          paused: true,
        },
      })
    ).id;
    const sub = {
      id: 'sub1',
      resource: '/drives/d1/root',
      clientState: 'x',
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    };
    await h.rt.state.setPushState(id, { subscriptions: [sub], checkedAt: new Date().toISOString(), error: null });
    vi.stubGlobal('fetch', () => new Promise<Response>(() => undefined));
    const before = AdminService.pushRemoveTimeoutMs;
    AdminService.pushRemoveTimeoutMs = 200;
    try {
      const started = Date.now();
      expect((await h.call('DELETE', `/api/admin/connectors/${id}`)).status).toBe(202);
      expect(Date.now() - started).toBeLessThan(3000);
      expect((await h.call('GET', `/api/admin/connectors/${id}`)).status).toBe(404);
    } finally {
      AdminService.pushRemoveTimeoutMs = before;
    }
  });
});
