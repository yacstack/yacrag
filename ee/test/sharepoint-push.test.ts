import { afterEach, describe, expect, it, vi } from 'vitest';
import { SubscriptionGoneError } from '@yacrag/connectors';
import { SharepointConnector } from '../src/sharepoint.ts';

/** Graph and Entra answered from a table; records every call. */
function mockGraph(routes: Record<string, (init: RequestInit) => Response>) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    calls.push({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
    if (url.includes('login.microsoftonline.com')) return Response.json({ access_token: 'at', expires_in: 3600 });
    const key = `${method} ${url.replace('https://graph.microsoft.com/v1.0', '')}`;
    const route = Object.entries(routes).find(([k]) => key.startsWith(k));
    if (!route) return new Response('{}', { status: 404 });
    return route[1](init);
  });
  return calls;
}

const connector = () =>
  new SharepointConnector(
    'sp1',
    { tenantId: 't1', site: 'contoso.sharepoint.com:/sites/hr', auth: 'application', drives: ['Dokumente'] },
    { clientId: 'c', clientSecret: 's' },
  );

afterEach(() => vi.unstubAllGlobals());

describe('SharePoint change notifications (Graph subscriptions)', () => {
  it('subscribes to the root of every synced library', async () => {
    const calls = mockGraph({
      'GET /sites/contoso': () => Response.json({ id: 'site1' }),
      'GET /sites/site1/drives': () =>
        Response.json({
          value: [
            { id: 'd1', name: 'Dokumente', driveType: 'documentLibrary' },
            { id: 'd2', name: 'Archiv', driveType: 'documentLibrary' },
          ],
        }),
      'POST /subscriptions': () =>
        Response.json({ id: 'sub1', expirationDateTime: '2027-01-05T00:00:00Z' }, { status: 201 }),
    });
    const c = connector();
    const resources = await c.pushResources();
    expect(resources).toEqual(['/drives/d1/root']);
    const until = new Date('2027-01-05T00:00:00Z');
    const sub = await c.subscribe(resources[0]!, 'https://kb.example.de/api/hooks/graph/sp1', 'secret', until);
    expect(sub).toEqual({ id: 'sub1', expiresAt: '2027-01-05T00:00:00Z' });
    expect(calls.find((x) => x.method === 'POST' && x.url.endsWith('/subscriptions'))?.body).toEqual({
      changeType: 'updated',
      notificationUrl: 'https://kb.example.de/api/hooks/graph/sp1',
      resource: '/drives/d1/root',
      expirationDateTime: until.toISOString(),
      clientState: 'secret',
    });
  });

  it('renews, reports a vanished subscription and ignores 404 on delete', async () => {
    mockGraph({
      'PATCH /subscriptions/ok': () => Response.json({ expirationDateTime: '2027-02-01T00:00:00Z' }),
      'PATCH /subscriptions/gone': () =>
        Response.json({ error: { code: 'ResourceNotFound', message: 'gone' } }, { status: 404 }),
      'DELETE /subscriptions/gone': () => new Response('{}', { status: 404 }),
      'DELETE /subscriptions/ok': () => new Response(null, { status: 204 }),
    });
    const c = connector();
    expect(await c.renewSubscription('ok', new Date('2027-02-01T00:00:00Z'))).toEqual({
      expiresAt: '2027-02-01T00:00:00Z',
    });
    const err = await c.renewSubscription('gone', new Date()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SubscriptionGoneError);
    await expect(c.unsubscribe('gone')).resolves.toBeUndefined();
    await expect(c.unsubscribe('ok')).resolves.toBeUndefined();
  });
});
