import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeycloakAccounts } from '../src/accounts.ts';

type Call = { url: string; method: string; body?: string };

/** Fake Keycloak: token endpoint, user search, user create, execute-actions mail. */
function fakeKeycloak(opts: {
  existing?: boolean;
  createStatus?: number;
  mailStatus?: number;
  requiredActions?: string[];
}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: typeof init.body === 'string' ? init.body : undefined });
    const json = (v: unknown, status = 200, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
    if (url.endsWith('/protocol/openid-connect/token')) return json({ access_token: 't' });
    if (url.includes('/users?email=')) return json(opts.existing ? [{ id: 'u1', email: 'neu@x.de' }] : []);
    if (url.endsWith('/users') && init.method === 'POST')
      return new Response(null, {
        status: opts.createStatus ?? 201,
        headers: { location: 'https://kc/admin/realms/r/users/u2' },
      });
    if (url.includes('/execute-actions-email')) return new Response(null, { status: opts.mailStatus ?? 204 });
    if (url.endsWith('/users/u1')) return json({ id: 'u1', requiredActions: opts.requiredActions ?? [] });
    return json({}, 404);
  });
  return calls;
}

const kc = () => new KeycloakAccounts('https://kc/realms/r', 'sync', 'secret', 'kb-web', 'https://kb.example/');

afterEach(() => vi.unstubAllGlobals());

describe('KeycloakAccounts', () => {
  it('leaves an existing account alone', async () => {
    const calls = fakeKeycloak({ existing: true });
    expect(await kc().invite('neu@x.de')).toEqual({ account: 'existing', mailSent: false, message: null });
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/users'))).toBe(false);
  });

  it('creates the account and sends the invitation mail back to the platform', async () => {
    const calls = fakeKeycloak({});
    expect(await kc().invite('neu@x.de')).toEqual({ account: 'created', mailSent: true, message: null });
    const create = calls.find((c) => c.method === 'POST' && c.url === 'https://kc/admin/realms/r/users')!;
    expect(JSON.parse(create.body!)).toMatchObject({
      username: 'neu@x.de',
      email: 'neu@x.de',
      enabled: true,
      emailVerified: false,
    });
    const mail = calls.find((c) => c.url.includes('/users/u2/execute-actions-email'))!;
    expect(mail.url).toContain('client_id=kb-web');
    expect(mail.url).toContain('redirect_uri=https%3A%2F%2Fkb.example%2F');
    expect(JSON.parse(mail.body!)).toEqual(['VERIFY_EMAIL', 'UPDATE_PASSWORD']);
  });

  it('reports a missing mail and a missing role instead of throwing', async () => {
    fakeKeycloak({ mailStatus: 500 });
    expect(await kc().invite('neu@x.de')).toMatchObject({ account: 'created', mailSent: false });
    fakeKeycloak({ createStatus: 403 });
    const r = await kc().invite('neu@x.de');
    expect(r.account).toBe('failed');
    expect(r.message).toContain('manage-users');
  });
});

describe('KeycloakAccounts.resend', () => {
  it('sends the open steps again while the account is not set up', async () => {
    const calls = fakeKeycloak({ existing: true, requiredActions: ['UPDATE_PASSWORD'] });
    expect(await kc().resend('neu@x.de')).toEqual({ account: 'created', mailSent: true, message: null });
    const mail = calls.find((c) => c.url.includes('/users/u1/execute-actions-email'))!;
    expect(JSON.parse(mail.body!)).toEqual(['UPDATE_PASSWORD']);
  });

  it('sends nothing to a finished account, so no working password gets reset', async () => {
    const calls = fakeKeycloak({ existing: true, requiredActions: [] });
    expect(await kc().resend('neu@x.de')).toEqual({ account: 'existing', mailSent: false, message: null });
    expect(calls.some((c) => c.url.includes('/execute-actions-email'))).toBe(false);
  });

  it('creates a missing account as on the first invitation', async () => {
    fakeKeycloak({});
    expect(await kc().resend('neu@x.de')).toEqual({ account: 'created', mailSent: true, message: null });
  });
});
