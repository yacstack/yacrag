import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.ts';

let h: Harness;
let ws: string;
beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Auth' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'auth-members', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('sign-in and session', () => {
  it('answers health without a session, everything else needs one', async () => {
    expect((await h.call('GET', '/api/health', { as: null })).status).toBe(200);
    expect((await h.call('GET', '/api/me', { as: null })).status).toBe(401);
    expect((await h.call('GET', '/api/me', { as: 'kb_session=forged.value' })).status).toBe(401);
  });

  it('refuses a wrong password', async () => {
    const res = await h.call('POST', '/api/auth/password', {
      as: null,
      body: { user: 'admin', password: 'wrong-password-123' },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('needs the CSRF header for changes made with the cookie', async () => {
    const res = await h.call('POST', '/api/admin/workspaces', { body: { name: 'ohne Header' }, noCsrf: true });
    expect(res.status).toBe(403);
  });

  it('logout clears the cookie; a password session has no IdP to log out from', async () => {
    const res = await h.call('POST', '/api/auth/logout');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, redirect: null });
    expect(res.headers.get('set-cookie')).toMatch(/kb_session=;|Max-Age=0/i);
  });

  it('a person gets the workspaces of their groups and nothing else', async () => {
    const anna = await h.person('Anna', ['auth-members'], 'anna@example.org');
    const me = await h.json('GET', '/api/me', { as: anna });
    expect(me.workspaces.map((w: { id: string }) => w.id)).toEqual([ws]);
    expect((await h.call('GET', '/api/admin/workspaces/' + ws + '/invites', { as: anna })).status).toBe(403);
    const nobody = await h.person('Nobody', [], 'nobody@example.org');
    expect((await h.json('GET', '/api/me', { as: nobody })).workspaces).toEqual([]);
  });
});
