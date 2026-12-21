import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testConfig, type Config } from '@yacrag/core';
import { createAppDb, type AppDb } from '@yacrag/db-app';
import {
  LOCAL_ADMIN_ID,
  LoginThrottle,
  applyLogin,
  clientOf,
  createOidcLogin,
  createPersonalKey,
  createServiceKey,
  decodeSession,
  encodeSession,
  identityOf,
  keycloakIdp,
  resolveIdp,
  principalOfKey,
  principalOfPersonalKey,
  principalOfSession,
  safeNext,
  syncAllGroups,
} from '../src/index.ts';

const PG = process.env.TEST_PG_URL ?? 'postgres://kb:kb@127.0.0.1:5433/kb';
const schema = `test_auth_${Date.now()}`;
let db: AppDb;

beforeAll(async () => {
  db = createAppDb(`${PG}?schema=${schema}`);
  await db.migrate();
});

afterAll(async () => {
  await db.close();
  const c = new pg.Client(PG);
  await c.connect();
  await c.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await c.end();
});

describe('session', () => {
  it('signs, verifies and expires', () => {
    const s = { uid: 'u1', name: 'A', method: 'oidc' as const, exp: Date.now() + 1000 };
    const v = encodeSession(s, 'secret');
    expect(decodeSession(v, 'secret')?.uid).toBe('u1');
    expect(decodeSession(v, 'other')).toBeNull();
    expect(decodeSession(v.replace(/^./, 'x'), 'secret')).toBeNull();
    expect(decodeSession(v, 'secret', Date.now() + 5000)).toBeNull();
  });

  it('throttles after 10 failures and uses the last XFF entry', () => {
    const t = new LoginThrottle();
    for (let i = 0; i < 10; i++) t.fail('1.2.3.4');
    expect(t.blocked('1.2.3.4')).toBe(true);
    expect(t.blocked('1.2.3.4', Date.now() + 16 * 60_000)).toBe(false);
    expect(clientOf('6.6.6.6, 1.2.3.4')).toBe('1.2.3.4');
    expect(clientOf(undefined)).toBe('direct');
  });

  it('skips trusted proxy hops in X-Forwarded-For', () => {
    // Browser 9.9.9.9 → Traefik (appends 9.9.9.9) → web (appends Traefik 172.18.0.2) → API.
    expect(clientOf('9.9.9.9, 172.18.0.2', 1)).toBe('9.9.9.9');
    // A forged entry from the caller stays left of the trusted ones.
    expect(clientOf('6.6.6.6, 9.9.9.9, 172.18.0.2', 1)).toBe('9.9.9.9');
    // API reached through the proxy without the web app: one entry only.
    expect(clientOf('9.9.9.9', 1)).toBe('9.9.9.9');
    expect(clientOf('9.9.9.9, 172.18.0.2', 0)).toBe('172.18.0.2');
    expect(safeNext('//evil.com')).toBe('/');
    expect(safeNext('/wiki?x=1')).toBe('/wiki?x=1');
  });
});

describe('identity', () => {
  it('uses stable IDs, never the address', () => {
    expect(identityOf({ sub: 'abc', email: 'A@x.de', groups: ['/kb-vertrieb'] }, keycloakIdp, 'groups')).toMatchObject({
      id: 'keycloak:abc',
      email: 'a@x.de',
      groups: ['kb-vertrieb'],
    });
    expect(identityOf({ email: 'a@x.de' }, keycloakIdp, 'groups')).toBeNull();
    // Only an address the IdP verified may receive e-mail grants; a username is never one.
    expect(identityOf({ sub: 's', email: 'a@x.de', email_verified: true }, keycloakIdp, 'groups')?.emailVerified).toBe(
      true,
    );
    expect(identityOf({ sub: 's', email: 'a@x.de' }, keycloakIdp, 'groups')?.emailVerified).toBe(false);
    expect(
      identityOf({ sub: 's', preferred_username: 'a@x.de', email_verified: true }, keycloakIdp, 'groups')
        ?.emailVerified,
    ).toBe(false);
  });

  it('refuses a provider this build does not have', () => {
    const c = (AUTH_PROVIDER: string) => ({ AUTH_PROVIDER }) as Config;
    expect(resolveIdp(c('none'))).toBeNull();
    expect(resolveIdp(c('keycloak'))).toBe(keycloakIdp);
    expect(() => resolveIdp(c('entra'))).toThrow('AUTH_PROVIDER=entra is not available in this build');
    const entra = { ...keycloakIdp, id: 'entra' };
    expect(resolveIdp(c('entra'), [entra])).toBe(entra);
  });
});

describe('principals', () => {
  it('local admin, users from groups, keys bound to workspaces', async () => {
    const a = await db.workspaces.create({ name: 'Allgemein' });
    const b = await db.workspaces.create({ name: 'Vertrieb' });
    await db.mappings.create({
      idpGroup: 'kb-allgemein',
      workspaceId: a.id,
      workspaceRole: 'member',
      tenantRole: null,
    });
    await db.mappings.create({ idpGroup: 'kb-vertrieb', workspaceId: b.id, workspaceRole: 'admin', tenantRole: null });

    const admin = await principalOfSession(db, { uid: LOCAL_ADMIN_ID, name: 'Admin', method: 'password', exp: 0 });
    expect(admin?.tenantRoles).toEqual(['superadmin']);
    expect(admin?.workspaces.map((w) => w.id).sort()).toEqual([a.id, b.id].sort());
    // The local admin ID with an OIDC session is not the local admin.
    expect(await principalOfSession(db, { uid: LOCAL_ADMIN_ID, name: 'x', method: 'oidc', exp: 0 })).toBeNull();

    const access = await applyLogin(
      db,
      {
        id: 'keycloak:alice',
        name: 'Alice',
        email: 'alice@x.de',
        emailVerified: false,
        groups: ['kb-allgemein'],
        groupsOverage: false,
      },
      null,
    );
    expect(access.workspaces.map((w) => w.id)).toEqual([a.id]);

    // Group sync removes the group: access is gone without a new login.
    const res = await syncAllGroups(db, { groupsOf: async () => [] });
    expect(res.lostAll).toEqual(['keycloak:alice']);
    expect(
      (await principalOfSession(db, { uid: 'keycloak:alice', name: 'Alice', method: 'oidc', exp: 0 }))?.workspaces,
    ).toEqual([]);

    const key = await createServiceKey(
      db,
      {
        name: 'CI',
        workspaceIds: [b.id],
        allWorkspaces: false,
        scopes: ['search:read'],
        expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      },
      LOCAL_ADMIN_ID,
    );
    if ('error' in key) throw new Error(key.error);
    const p = await principalOfKey(db, key.plain);
    expect(p?.workspaces.map((w) => w.id)).toEqual([b.id]);
    expect(p?.scopes).toEqual(['search:read']);
    await db.keys.revoke(key.row.id);
    expect(await principalOfKey(db, key.plain)).toBeNull();

    const tooLong = await createServiceKey(
      db,
      {
        name: 'x',
        workspaceIds: [],
        allWorkspaces: true,
        scopes: ['mcp'],
        expiresAt: new Date(Date.now() + 400 * 86400_000).toISOString(),
      },
      LOCAL_ADMIN_ID,
    );
    expect('error' in tooLong).toBe(true);
  });
});

describe('personal MCP keys', () => {
  it("act with the owner's current rights, can be revoked only by the owner and expire", async () => {
    const ws = await db.workspaces.create({ name: 'Persönlich' });
    await db.mappings.create({ idpGroup: 'kb-pk', workspaceId: ws.id, workspaceRole: 'member', tenantRole: null });
    await applyLogin(
      db,
      { id: 'keycloak:bob', name: 'Bob', email: 'bob@x.de', groups: ['kb-pk'], groupsOverage: false },
      null,
    );
    const soon = new Date(Date.now() + 86400_000).toISOString();

    const created = await createPersonalKey(db, 'keycloak:bob', { name: 'Claude', expiresAt: soon });
    if ('error' in created) throw new Error(created.error);
    expect(created.plain.startsWith('kb_pk_')).toBe(true);
    expect(created.row.hash).not.toContain(created.plain);

    const p = await principalOfPersonalKey(db, created.plain);
    expect(p?.kind).toBe('user');
    expect(p?.id).toBe('keycloak:bob');
    expect(p?.actorType).toBe('mcp_client');
    expect(p?.workspaces.map((w) => w.id)).toEqual([ws.id]);
    // A service key verifier does not take personal keys, and vice versa.
    expect(await principalOfKey(db, created.plain)).toBeNull();
    expect(await principalOfPersonalKey(db, `${created.plain}x`)).toBeNull();

    // Rights follow the owner: without the group the key sees nothing.
    await db.memberships.applyGroups('keycloak:bob', [], await db.mappings.list());
    expect((await principalOfPersonalKey(db, created.plain))?.workspaces).toEqual([]);

    // Only the owner revokes; afterwards the key is dead.
    expect(await db.personalKeys.revoke(created.row.id, 'keycloak:eve')).toBe(false);
    expect(await db.personalKeys.revoke(created.row.id, 'keycloak:bob')).toBe(true);
    expect(await principalOfPersonalKey(db, created.plain)).toBeNull();

    expect(
      'error' in
        (await createPersonalKey(db, 'keycloak:bob', {
          name: 'alt',
          expiresAt: new Date(Date.now() - 1000).toISOString(),
        })),
    ).toBe(true);
    expect(
      'error' in
        (await createPersonalKey(db, 'keycloak:bob', {
          name: 'lang',
          expiresAt: new Date(Date.now() + 400 * 86400_000).toISOString(),
        })),
    ).toBe(true);
  });
});

describe('e-mail grants at login', () => {
  it('superadmin from config sees every workspace as admin; an invitation applies at login', async () => {
    const ws = await db.workspaces.create({ name: 'Eingeladen' });
    await db.grants.upsert({ email: 'boss@x.de', tenantRole: 'superadmin', source: 'config', invitedBy: 'config' });
    await db.grants.upsert({
      email: 'gast@x.de',
      workspaceId: ws.id,
      role: 'member',
      source: 'invite',
      invitedBy: 'Admin',
    });
    const login = (id: string, email: string, emailVerified: boolean) =>
      applyLogin(db, { id, name: id, email, emailVerified, groups: [], groupsOverage: false }, null);

    await login('keycloak:boss', 'boss@x.de', true);
    const boss = await principalOfSession(db, { uid: 'keycloak:boss', name: 'Boss', method: 'oidc', exp: 0 });
    expect(boss?.tenantRoles).toEqual(['superadmin']);
    expect(boss?.workspaces.every((w) => w.role === 'admin')).toBe(true);
    expect(boss?.workspaces.map((w) => w.id)).toContain(ws.id);

    // Same address, not verified by the IdP: nothing.
    await login('keycloak:fake', 'boss@x.de', false);
    expect(
      (await principalOfSession(db, { uid: 'keycloak:fake', name: 'F', method: 'oidc', exp: 0 }))?.tenantRoles,
    ).toEqual([]);

    expect((await login('keycloak:gast', 'gast@x.de', true)).workspaces).toEqual([
      { id: ws.id, name: 'Eingeladen', role: 'member' },
    ]);
  });
});

describe('logout at the IdP', () => {
  const kc = testConfig({
    AUTH_PROVIDER: 'keycloak',
    AUTH_ISSUER: 'https://id.example/realms/kb/',
    AUTH_CLIENT_ID: 'kb-web',
    AUTH_CLIENT_SECRET: 's',
  });

  it('sends the ID token as hint, so Keycloak logs out without asking', () => {
    const url = new URL(
      createOidcLogin(kc, {} as AppDb, keycloakIdp)!.logoutUrl('id.tok.en', 'https://kb.example/login'),
    );
    expect(url.origin + url.pathname).toBe('https://id.example/realms/kb/protocol/openid-connect/logout');
    expect(url.searchParams.get('id_token_hint')).toBe('id.tok.en');
    expect(url.searchParams.get('client_id')).toBe('kb-web');
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe('https://kb.example/login');
  });

  it('falls back to the client ID without a token', () => {
    const url = new URL(createOidcLogin(kc, {} as AppDb, keycloakIdp)!.logoutUrl(null, 'https://kb.example/login'));
    expect(url.searchParams.has('id_token_hint')).toBe(false);
    expect(url.searchParams.get('client_id')).toBe('kb-web');
  });
});
