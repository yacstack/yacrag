import { createServer, type Server } from 'node:http';
import { decryptSecret } from '@yacrag/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.ts';

/** Workspace admins connect external sources themselves; the server reaches only public addresses for them. */
let h: Harness;
let ws: string;
let other: string;
let wsAdmin: string;
let server: Server;
let site: string;

beforeAll(async () => {
  server = createServer((_req, res) =>
    res.writeHead(200, { 'content-type': 'text/html' }).end('<html><main>intern</main></html>'),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const a = server.address();
  site = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Team' } })).id;
  other = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Fremd' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'team-admins', workspaceId: ws, workspaceRole: 'admin', tenantRole: null },
  });
  wsAdmin = await h.person('Wanda', ['team-admins']);
}, 120_000);
afterAll(async () => {
  await h?.close();
  await new Promise<void>((r) => server.close(() => r()));
}, 60_000);

const source = (type: string, config: Record<string, unknown>, workspaceIds = [ws]) => ({
  name: `${type} Quelle`,
  type,
  workspaceIds,
  config,
  confirmReadableByAll: true,
  scheduleMinutes: 1440,
  paused: true,
});

describe('workspace admins and external sources', () => {
  let id: string;

  it('connect a public web site; the source is marked public only', async () => {
    const c = await h.json('POST', '/api/admin/connectors', {
      as: wsAdmin,
      body: source('web', { startUrl: 'https://1.1.1.1/sitemap.xml', mode: 'sitemap' }),
    });
    expect(c).toMatchObject({ type: 'web', publicOnly: true });
    id = c.id;
  });

  it('are refused internal addresses, server folders and the platform S3 keys', async () => {
    const refused = async (body: unknown, status: number, text?: RegExp) => {
      const res = await h.call('POST', '/api/admin/connectors', { as: wsAdmin, body });
      expect(res.status).toBe(status);
      if (text) expect(await res.text()).toMatch(text);
    };
    await refused(source('web', { startUrl: `${site}/` }), 400, /interne Adresse/);
    await refused(source('bookstack', { baseUrl: 'http://169.254.169.254' }), 400, /interne Adresse/);
    await refused(source('git', { url: 'ssh://git@1.1.1.1/r.git' }), 400, /Protokoll/);
    await refused(source('s3', { bucket: 'quellen-bucket', platformCredentials: true }), 400, /Mandanten-Admins/);
    await refused(source('folder', { path: '/etc' }), 403);
  });

  it('put a new source straight into knowledge bases of its workspaces, never the standard one or foreign ones', async () => {
    const kb = await h.json('POST', '/api/admin/kbs', { as: wsAdmin, body: { workspaceId: ws, name: 'Messe' } });
    const foreign = await h.json('POST', '/api/admin/kbs', { body: { workspaceId: other, name: 'Fremd' } });
    const web = (kbIds: string[]) => ({ ...source('web', { startUrl: 'https://1.1.1.1/' }), kbIds });
    const c = await h.json('POST', '/api/admin/connectors', { as: wsAdmin, body: web([kb.id]) });
    const kbs = await h.json<{ id: string; sourceIds: string[] }[]>('GET', `/api/kbs?workspaceId=${ws}`, {
      as: wsAdmin,
    });
    expect(kbs.find((k) => k.id === kb.id)?.sourceIds).toEqual([c.id]);
    expect((await h.call('POST', '/api/admin/connectors', { as: wsAdmin, body: web([ws]) })).status).toBe(400);
    expect((await h.call('POST', '/api/admin/connectors', { as: wsAdmin, body: web([foreign.id]) })).status).toBe(404);
    // A tenant admin may see the foreign one, but the source does not belong to its workspace.
    expect((await h.call('POST', '/api/admin/connectors', { body: web([foreign.id]) })).status).toBe(400);
  });

  it('only in their own workspaces', async () => {
    const res = await h.call('POST', '/api/admin/connectors', {
      as: wsAdmin,
      body: source('web', { startUrl: 'https://1.1.1.1/' }, [other]),
    });
    expect(res.status).toBe(403);
  });

  it('cannot point their source into the internal network later', async () => {
    const res = await h.call('PATCH', `/api/admin/connectors/${id}`, {
      as: wsAdmin,
      body: { config: { startUrl: `${site}/sitemap.xml`, mode: 'sitemap' } },
    });
    expect(res.status).toBe(400);
  });

  it('the connection test says why, without a request to the address', async () => {
    const r = await h.json('POST', '/api/admin/connectors/test', {
      as: wsAdmin,
      body: source('web', { startUrl: `${site}/` }),
    });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('interne Adresse') });
  });

  it('the worker refuses too, even if the database says otherwise', async () => {
    await h.rt.app.connectors.update(id, {
      config: { startUrl: `${site}/`, mode: 'crawl', delayMs: 0 },
      paused: false,
    });
    await h.jobs.sync({ connectorId: id, trigger: 'manual', full: true }).catch(() => undefined);
    const r = await h.json('GET', `/api/admin/connectors/${id}/runs/latest`);
    expect(r.run.status).toBe('unreachable');
    expect(r.run.message).toContain('interne Adresse');
  });

  it('a tenant admin saving the connection lifts the rule', async () => {
    const c = await h.json('PATCH', `/api/admin/connectors/${id}`, {
      body: { config: { startUrl: `${site}/`, mode: 'crawl', delayMs: 0, maxPages: 1 } },
    });
    expect(c.publicOnly).toBe(false);
  });

  it('domain lists: only the super admin maintains them', async () => {
    await h.json('POST', '/api/admin/mappings', {
      body: { idpGroup: 'kb-tenant-admins', workspaceId: null, workspaceRole: null, tenantRole: 'tenant_admin' },
    });
    const tenantAdmin = await h.person('Theo', ['kb-tenant-admins']);
    expect(
      (await h.call('PUT', '/api/admin/settings', { as: tenantAdmin, body: { sourceDomainDeny: ['example.org'] } }))
        .status,
    ).toBe(403);
    expect(
      (await h.call('PUT', '/api/admin/settings', { as: tenantAdmin, body: { chatRetentionDays: 300 } })).status,
    ).toBe(200);
    const s = await h.json('PUT', '/api/admin/settings', {
      body: { sourceDomainAllow: ['https://1.1.1.1/', '*.Example.org'], sourceDomainDeny: ['intern.example.org'] },
    });
    expect(s).toMatchObject({
      sourceDomainAllow: ['1.1.1.1', 'example.org'],
      sourceDomainDeny: ['intern.example.org'],
    });
  });

  it('domain lists: workspace admins only get allowed domains, denied ones never', async () => {
    const create = (url: string) =>
      h.call('POST', '/api/admin/connectors', { as: wsAdmin, body: source('web', { startUrl: url }) });
    const other = await create('https://8.8.8.8/');
    expect(other.status).toBe(400);
    expect(await other.text()).toContain('nicht freigegeben');
    const denied = await create('https://intern.example.org/');
    expect(denied.status).toBe(400);
    expect(await denied.text()).toContain('gesperrt');
    expect((await create('https://1.1.1.1/')).status).toBe(201);
  });

  it('domain lists: the worker applies them to existing sources', async () => {
    await h.rt.app.connectors.update(id, {
      config: { startUrl: 'https://intern.example.org/', mode: 'crawl', delayMs: 0 },
      publicOnly: true,
      paused: false,
    });
    await h.jobs.sync({ connectorId: id, trigger: 'manual', full: true }).catch(() => undefined);
    const r = await h.json('GET', `/api/admin/connectors/${id}/runs/latest`);
    expect(r.run).toMatchObject({ status: 'unreachable', message: expect.stringContaining('gesperrt') });
    await h.json('PUT', '/api/admin/settings', { body: { sourceDomainAllow: [], sourceDomainDeny: [] } });
  });

  it('source types: the super admin switches one off for the whole instance', async () => {
    const tenantAdmin = await h.person('Theo', ['kb-tenant-admins']);
    expect(
      (await h.call('PUT', '/api/admin/settings', { as: tenantAdmin, body: { sourceTypesDisabled: ['web'] } })).status,
    ).toBe(403);
    expect((await h.call('PUT', '/api/admin/settings', { body: { sourceTypesDisabled: ['wiki'] } })).status).toBe(422);
    expect(await h.json('PUT', '/api/admin/settings', { body: { sourceTypesDisabled: ['web'] } })).toMatchObject({
      sourceTypesDisabled: ['web'],
    });
    const create = await h.call('POST', '/api/admin/connectors', {
      body: source('web', { startUrl: 'https://1.1.1.1/' }),
    });
    expect(create.status).toBe(409);
    expect(await create.text()).toContain('abgeschaltet');
    expect((await h.call('POST', `/api/admin/connectors/${id}/sync`)).status).toBe(409);
    // Existing sources do not run, not even from a job queued before.
    expect(await h.jobs.sync({ connectorId: id, trigger: 'manual', full: true })).toEqual({ skipped: 'type disabled' });
    // Other types are not affected.
    expect(
      (await h.call('POST', '/api/admin/connectors', { body: source('git', { url: 'https://1.1.1.1/r.git' }) })).status,
    ).toBe(201);
    await h.json('PUT', '/api/admin/settings', { body: { sourceTypesDisabled: [] } });
    expect(
      (await h.call('POST', '/api/admin/connectors', { body: source('web', { startUrl: 'https://1.1.1.1/' }) })).status,
    ).toBe(201);
  });

  it('may delete their sources', async () => {
    expect((await h.call('DELETE', `/api/admin/connectors/${id}`, { as: wsAdmin })).status).toBe(202);
  });

  it('may delete a source and keep its documents', async () => {
    const kept = (
      await h.json('POST', '/api/admin/connectors', {
        body: source('web', { startUrl: 'https://1.1.1.1/' }),
        as: wsAdmin,
      })
    ).id;
    expect((await h.call('DELETE', `/api/admin/connectors/${kept}?keepDocuments=maybe`, { as: wsAdmin })).status).toBe(
      422,
    );
    expect((await h.call('DELETE', `/api/admin/connectors/${kept}?keepDocuments=true`, { as: wsAdmin })).status).toBe(
      202,
    );
    expect((await h.call('GET', `/api/admin/connectors/${kept}`, { as: wsAdmin })).status).toBe(404);
  });
});

describe('credentials stay with their target', () => {
  let id: string;
  const stored = async () => {
    const c = await h.rt.app.connectors.get(id);
    return c?.secretsEnc ? (JSON.parse(decryptSecret(c.secretsEnc, h.rt.c.SECRETS_KEY)) as Record<string, string>) : {};
  };

  it('a tenant admin connects BookStack with a token', async () => {
    const c = await h.json('POST', '/api/admin/connectors', {
      body: {
        ...source('bookstack', { baseUrl: 'https://1.1.1.1' }),
        secrets: { tokenId: 'org-id', tokenSecret: 'org-secret' },
      },
    });
    id = c.id;
    expect(c.hasSecrets).toBe(true);
  });

  it('a workspace admin cannot point the stored token at another host', async () => {
    const res = await h.call('PATCH', `/api/admin/connectors/${id}`, {
      as: wsAdmin,
      body: { config: { baseUrl: 'https://8.8.8.8' } },
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('secrets_required');
    expect((await h.rt.app.connectors.get(id))?.config).toMatchObject({ baseUrl: 'https://1.1.1.1' });
  });

  it('filters keep the token', async () => {
    const git = await h.json('POST', '/api/admin/connectors', {
      body: { ...source('git', { url: 'https://1.1.1.1/team/repo.git' }), secrets: { token: 'org-pat' } },
    });
    const c = await h.json('PATCH', `/api/admin/connectors/${git.id}`, {
      as: wsAdmin,
      body: { config: { url: 'https://1.1.1.1/team/repo.git', include: ['docs/**'] } },
    });
    expect(c.hasSecrets).toBe(true);
    const res = await h.call('PATCH', `/api/admin/connectors/${git.id}`, {
      as: wsAdmin,
      body: { config: { url: 'https://1.1.1.1/other/repo.git' } },
    });
    expect(res.status).toBe(400);
  });

  it('a new target with new credentials replaces the old ones completely', async () => {
    await h.json('PATCH', `/api/admin/connectors/${id}`, {
      as: wsAdmin,
      body: { config: { baseUrl: 'https://8.8.8.8' }, secrets: { tokenSecret: 'own-secret' } },
    });
    expect(await stored()).toEqual({ tokenSecret: 'own-secret' });
  });

  it('a tenant admin may still change the target and keep the token', async () => {
    await h.json('PATCH', `/api/admin/connectors/${id}`, {
      body: { config: { baseUrl: 'https://1.1.1.1' }, secrets: { tokenId: 'org-id' } },
    });
    expect(await stored()).toEqual({ tokenId: 'org-id', tokenSecret: 'own-secret' });
    await h.json('PATCH', `/api/admin/connectors/${id}`, { body: { config: { baseUrl: 'https://8.8.8.8' } } });
    expect(await stored()).toEqual({ tokenId: 'org-id', tokenSecret: 'own-secret' });
  });
});

describe('website sources: limits for depth, documents and schedule', () => {
  const web = (config: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const { scheduleMinutes: _s, ...body } = source('web', { startUrl: 'https://1.1.1.1/', ...config });
    return { ...body, ...extra };
  };

  it('a new source crawls with depth 1 and at most 10 documents, and fetches once', async () => {
    const c = await h.json('POST', '/api/admin/connectors', { as: wsAdmin, body: web({ mode: 'crawl' }) });
    expect(c.config).toMatchObject({ mode: 'crawl', depth: 1, maxPages: 10 });
    expect(c.scheduleMinutes).toBe(0);
  });

  it('refuses a depth above 3 and a sitemap address that is no .xml file', async () => {
    expect((await h.call('POST', '/api/admin/connectors', { as: wsAdmin, body: web({ depth: 4 }) })).status).toBe(400);
    const res = await h.call('POST', '/api/admin/connectors', { as: wsAdmin, body: web({ mode: 'sitemap' }) });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('sitemap.xml');
  });

  it('more than 250 documents only for super admins; a higher stored number may stay', async () => {
    const res = await h.call('POST', '/api/admin/connectors', { as: wsAdmin, body: web({ maxPages: 251 }) });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Super-Admin');
    // The local admin is a super admin.
    const big = await h.json('POST', '/api/admin/connectors', {
      body: web({ maxPages: 1000 }, { workspaceIds: [ws] }),
    });
    expect(big.config.maxPages).toBe(1000);
    const keep = await h.call('PATCH', `/api/admin/connectors/${big.id}`, {
      as: wsAdmin,
      body: { config: { ...big.config, include: ['/de/**'] } },
    });
    expect(keep.status).toBe(200);
    const more = await h.call('PATCH', `/api/admin/connectors/${big.id}`, {
      as: wsAdmin,
      body: { config: { ...big.config, maxPages: 2000 } },
    });
    expect(more.status).toBe(400);
  });

  it('runs once or at most hourly', async () => {
    expect(
      (await h.call('POST', '/api/admin/connectors', { as: wsAdmin, body: web({}, { scheduleMinutes: 15 }) })).status,
    ).toBe(400);
    expect(
      (await h.call('POST', '/api/admin/connectors', { as: wsAdmin, body: web({}, { scheduleCron: '*/30 * * * *' }) }))
        .status,
    ).toBe(400);
    const hourly = await h.json('POST', '/api/admin/connectors', {
      as: wsAdmin,
      body: web({}, { scheduleMinutes: 60 }),
    });
    expect(hourly.scheduleMinutes).toBe(60);
  });
});
