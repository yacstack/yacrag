import { randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppDb, type AppDb } from '../src/index.ts';

const PG = process.env.TEST_PG_URL ?? 'postgres://kb:kb@127.0.0.1:5433/kb';
const MYSQL_ROOT = process.env.TEST_MYSQL_ROOT_URL ?? 'mysql://root:root@127.0.0.1:3309';
const Q = '?allowPublicKeyRetrieval=true';
const rootConn = () =>
  mysql.createConnection({ uri: MYSQL_ROOT, allowPublicKeyRetrieval: true } as mysql.ConnectionOptions);
const stamp = Date.now();
const pgSchema = `test_app_${stamp}`;
const myDb = `kb_test_${stamp}`;

const dbs: Record<string, AppDb> = {};

beforeAll(async () => {
  const conn = await rootConn();
  await conn.query(`CREATE DATABASE ${myDb}`);
  await conn.end();
  dbs.pg = createAppDb(`${PG}?schema=${pgSchema}`);
  dbs.mysql = createAppDb(`${MYSQL_ROOT}/${myDb}${Q}`);
  for (const db of Object.values(dbs)) await db.migrate();
});

afterAll(async () => {
  for (const db of Object.values(dbs)) await db.close();
  const c = new pg.Client(PG);
  await c.connect();
  await c.query(`DROP SCHEMA IF EXISTS ${pgSchema} CASCADE`);
  await c.end();
  const conn = await rootConn();
  await conn.query(`DROP DATABASE IF EXISTS ${myDb}`);
  await conn.end();
});

describe('both dialects have the same schema', () => {
  it('tables and columns match', async () => {
    const pgCols = await dbs.pg!.sql.query<{ t: string; c: string }>(
      `SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = ? ORDER BY 1, 2`,
      [pgSchema],
    );
    const myCols = await dbs.mysql!.sql.query<{ t: string; c: string }>(
      `SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = ? ORDER BY 1, 2`,
      [myDb],
    );
    const norm = (rows: { t: string; c: string }[]) => rows.map((r) => `${r.t}.${r.c}`).sort();
    expect(norm(myCols)).toEqual(norm(pgCols));
  });
});

describe.each(['pg', 'mysql'])('repositories on %s', (d) => {
  const db = () => dbs[d]!;

  it('maps IdP groups to memberships and detects lost access', async () => {
    const ws = await db().workspaces.create({ name: `WS ${d}` });
    await db().mappings.create({ idpGroup: 'g-ws', workspaceId: ws.id, workspaceRole: 'member', tenantRole: null });
    await db().mappings.create({
      idpGroup: 'g-ws-admin',
      workspaceId: ws.id,
      workspaceRole: 'admin',
      tenantRole: null,
    });
    await db().mappings.create({
      idpGroup: 'g-tenant',
      workspaceId: null,
      workspaceRole: null,
      tenantRole: 'tenant_admin',
    });
    const user = `oidc:${randomUUID()}`;
    await db().users.upsertLogin({ id: user, name: 'Alice', email: 'a@example.test', method: 'oidc' });
    const maps = await db().mappings.list();
    await db().memberships.applyGroups(user, ['g-ws', 'g-ws-admin', 'g-tenant', 'other'], maps);
    const access = await db().memberships.accessOf(user);
    expect(access.workspaces).toEqual([{ id: ws.id, name: `WS ${d}`, role: 'admin' }]);
    expect(access.tenantRoles).toEqual(['tenant_admin']);
    const { lostAll } = await db().memberships.applyGroups(user, [], maps);
    expect(lostAll).toBe(true);
    expect((await db().memberships.accessOf(user)).workspaces).toEqual([]);
  });

  it('e-mail grants apply only to verified addresses, next to group mappings, and go with revoke', async () => {
    const ws = await db().workspaces.create({ name: `Inv ${d}` });
    const verified = `oidc:${randomUUID()}`;
    const unverified = `oidc:${randomUUID()}`;
    const mail = `inv-${d}-${randomUUID().slice(0, 8)}@example.test`;
    await db().users.upsertLogin({ id: verified, name: 'Vera', email: mail, emailVerified: true, method: 'oidc' });
    await db().users.upsertLogin({ id: unverified, name: 'Udo', email: mail, emailVerified: false, method: 'oidc' });
    const g = await db().grants.upsert({
      email: mail.toUpperCase(),
      workspaceId: ws.id,
      role: 'member',
      source: 'invite',
      invitedBy: 'Admin',
    });
    expect(g).toMatchObject({ email: mail, role: 'member', userName: 'Vera', source: 'invite' });
    // A second invitation changes the role of the same row.
    const again = await db().grants.upsert({
      email: mail,
      workspaceId: ws.id,
      role: 'admin',
      source: 'invite',
      invitedBy: 'Admin',
    });
    expect(again.id).toBe(g.id);
    await db().grants.upsert({ email: mail, tenantRole: 'workspace_creator', source: 'invite', invitedBy: 'Admin' });
    expect(await db().users.idsByVerifiedEmail(mail)).toEqual([verified]);
    const maps = await db().mappings.list();
    await db().memberships.reapplyUser(verified, maps);
    await db().memberships.reapplyUser(unverified, maps);
    expect(await db().memberships.accessOf(verified)).toEqual({
      workspaces: [{ id: ws.id, name: `Inv ${d}`, role: 'admin' }],
      tenantRoles: ['workspace_creator'],
    });
    expect(await db().memberships.accessOf(unverified)).toEqual({ workspaces: [], tenantRoles: [] });
    // Unknown to the IdP: no e-mail grants either.
    await db().memberships.applyGroups(verified, [], maps, { emailGrants: false });
    expect((await db().memberships.accessOf(verified)).workspaces).toEqual([]);
    await db().grants.delete(g.id);
    await db().memberships.reapplyUser(verified, maps);
    expect((await db().memberships.accessOf(verified)).workspaces).toEqual([]);
    expect((await db().grants.ofWorkspace(ws.id)).length).toBe(0);
  });

  it('config grants follow the configured list', async () => {
    const a = `sa-${d}-a@example.test`;
    const b = `sa-${d}-b@example.test`;
    expect((await db().grants.syncConfig('superadmin', [a, b])).sort()).toEqual([a, b]);
    expect(await db().grants.syncConfig('superadmin', [b, a])).toEqual([]);
    expect(await db().grants.syncConfig('superadmin', [b])).toEqual([a]);
    const rows = (await db().grants.tenantRoles()).filter((r) => r.source === 'config');
    expect(rows.map((r) => [r.email, r.tenantRole])).toEqual([[b, 'superadmin']]);
    await db().grants.syncConfig('superadmin', []);
  });

  it('workspace instructions: set, kept when omitted, cleared with null', async () => {
    const ws = await db().workspaces.create({ name: 'Anw', instructions: 'Antworte in Stichpunkten.' });
    expect((await db().workspaces.get(ws.id))?.instructions).toBe('Antworte in Stichpunkten.');
    await db().workspaces.update(ws.id, { name: 'Anw 2' });
    expect(await db().workspaces.get(ws.id)).toMatchObject({
      name: 'Anw 2',
      instructions: 'Antworte in Stichpunkten.',
    });
    await db().workspaces.update(ws.id, { name: 'Anw 2', instructions: null });
    expect((await db().workspaces.get(ws.id))?.instructions).toBeNull();
  });

  it('wiki writes need the current etag', async () => {
    const ws = await db().workspaces.create({ name: 'Wiki' });
    const space = await db().wiki.createSpace({ workspaceId: ws.id, name: 'Handbuch', slug: 'handbuch' });
    const first = await db().wiki.writeVersion({
      pageId: null,
      spaceId: space.id,
      path: 'a',
      title: 'A',
      author: 'u',
      s3Key: (v, id) => `${id}/${v}`,
      etag: 'e1',
      expectEtag: null,
    });
    expect(first.ok).toBe(true);
    const pageId = first.ok ? first.pageId : '';
    const stale = await db().wiki.writeVersion({
      pageId,
      spaceId: space.id,
      path: 'a',
      title: 'A2',
      author: 'u',
      s3Key: (v, id) => `${id}/${v}`,
      etag: 'e2',
      expectEtag: 'wrong',
    });
    expect(stale).toEqual({ ok: false, reason: 'conflict' });
    const ok = await db().wiki.writeVersion({
      pageId,
      spaceId: space.id,
      path: 'a',
      title: 'A2',
      author: 'u',
      s3Key: (v, id) => `${id}/${v}`,
      etag: 'e2',
      expectEtag: 'e1',
    });
    expect(ok).toMatchObject({ ok: true, version: 2 });
    const dup = await db().wiki.writeVersion({
      pageId: null,
      spaceId: space.id,
      path: 'a',
      title: 'X',
      author: 'u',
      s3Key: (v, id) => `${id}/${v}`,
      etag: 'e3',
      expectEtag: null,
    });
    expect(dup).toEqual({ ok: false, reason: 'exists' });
    expect((await db().wiki.versions(pageId)).map((v) => v.version)).toEqual([2, 1]);
  });

  it('wiki folders: add, move with subfolders, delete with LIKE characters', async () => {
    const ws = await db().workspaces.create({ name: 'Ordner' });
    const space = await db().wiki.createSpace({ workspaceId: ws.id, name: 'Ordner', slug: 'ordner' });
    expect(await db().wiki.addFolders(space.id, ['a', 'a/b', 'a_x', 'a'], 'u')).toEqual(['a', 'a/b', 'a_x']);
    expect(await db().wiki.addFolders(space.id, ['a'], 'u')).toEqual([]);
    await db().wiki.moveFolders(space.id, 'a', 'z/a', 'u');
    expect(await db().wiki.folders(space.id)).toEqual(['a_x', 'z/a', 'z/a/b']);
    // `_` is a LIKE wildcard: deleting `a_x` must not touch `z/a`, and deleting `z` takes its subfolders.
    await db().wiki.addFolders(space.id, ['a_x/c', 'abx'], 'u');
    await db().wiki.deleteFolders(space.id, 'a_x');
    expect(await db().wiki.folders(space.id)).toEqual(['abx', 'z/a', 'z/a/b']);
    await db().wiki.deleteFolders(space.id, 'z');
    expect(await db().wiki.folders(space.id)).toEqual(['abx']);
    await db().wiki.deleteSpace(space.id);
    expect(await db().wiki.folders(space.id)).toEqual([]);
  });

  it('service keys lose a deleted workspace and are revoked when none is left', async () => {
    const a = await db().workspaces.create({ name: 'A' });
    const b = await db().workspaces.create({ name: 'B' });
    const k1 = randomUUID();
    const k2 = randomUUID();
    const base = {
      name: 'k',
      prefix: 'kb_sk_x',
      scopes: ['search:read' as const],
      expiresAt: new Date(Date.now() + 86400e3).toISOString(),
      createdBy: 'u',
      allWorkspaces: false,
    };
    await db().keys.create({ ...base, id: k1, hash: `h1${k1}`.slice(0, 64), workspaceIds: [a.id, b.id] });
    await db().keys.create({ ...base, id: k2, hash: `h2${k2}`.slice(0, 64), workspaceIds: [a.id] });
    await db().keys.dropWorkspace(a.id);
    expect((await db().keys.get(k1))?.workspaceIds).toEqual([b.id]);
    expect((await db().keys.get(k1))?.revokedAt).toBeNull();
    expect((await db().keys.get(k2))?.revokedAt).not.toBeNull();
  });

  it('standard knowledge base: one per workspace, ID = workspace ID, listed first, name kept', async () => {
    const ws = await db().workspaces.create({ name: `Std ${d}` });
    await db().kbs.create({ workspaceId: ws.id, name: 'Aaa', sourceIds: ['x'], wikiSpaceIds: [], folders: [] });
    await db().kbs.ensureDefault(ws.id, 'Alle Inhalte');
    await db().kbs.ensureDefault(ws.id, 'Anderer Name');
    const list = await db().kbs.list([ws.id]);
    expect(list.map((k) => [k.name, k.isDefault])).toEqual([
      ['Alle Inhalte', true],
      ['Aaa', false],
    ]);
    expect(list[0]!.id).toBe(ws.id);
  });

  it('connectors keep the keepCopy flag', async () => {
    const ws = await db().workspaces.create({ name: `Copy ${d}` });
    const c = await db().connectors.create(
      {
        name: 'Web',
        type: 'web',
        config: { startUrl: 'https://example.org/' },
        workspaceIds: [ws.id],
        confirmReadableByAll: true,
        scheduleMinutes: 15,
        paused: true,
        keepCopy: true,
      },
      null,
    );
    expect(c.keepCopy).toBe(true);
    await db().connectors.update(c.id, { keepCopy: false });
    expect((await db().connectors.get(c.id))!.keepCopy).toBe(false);
    await db().connectors.update(c.id, { name: 'Web 2' });
    expect((await db().connectors.get(c.id))!.keepCopy).toBe(false);
    await db().connectors.delete(c.id);
  });

  it('handoff is taken once', async () => {
    await db().handoff.put('h1', { a: 1 }, 60);
    expect(await db().handoff.take('h1')).toEqual({ a: 1 });
    expect(await db().handoff.take('h1')).toBeNull();
  });

  it('settings and audit round-trip', async () => {
    await db().settings.set('x', { y: [1, 2] });
    expect(await db().settings.get('x', null)).toEqual({ y: [1, 2] });
    await db().audit.add({
      actor: 'local:admin',
      actorType: 'local_admin',
      action: 'test.do',
      target: 't',
      details: { n: 1 },
    });
    const [e] = await db().audit.list({ limit: 1 });
    expect(e).toMatchObject({ actor: 'local:admin', action: 'test.do', details: { n: 1 } });
  });

  it('knowledge bases: create, list per workspace, update with folders, delete with the workspace', async () => {
    const ws = await db().workspaces.create({ name: `KB ${d}` });
    const other = await db().workspaces.create({ name: `KB other ${d}` });
    const space = randomUUID();
    const kb = await db().kbs.create({
      workspaceId: ws.id,
      name: 'Vertrieb',
      sourceIds: ['c1'],
      wikiSpaceIds: [space],
      folders: [],
    });
    await db().kbs.create({ workspaceId: other.id, name: 'Fremd', sourceIds: ['c2'], wikiSpaceIds: [], folders: [] });
    expect((await db().kbs.list([ws.id])).map((k) => k.name)).toEqual(['Vertrieb']);
    expect(await db().kbs.get(kb.id)).toMatchObject({ sourceIds: ['c1'], wikiSpaceIds: [space] });
    await db().kbs.update(kb.id, {
      name: 'Sales',
      sourceIds: [],
      wikiSpaceIds: [space],
      folders: [{ sourceId: 'c1', path: 'Verträge/2026' }],
      color: '#1f6feb',
    });
    expect((await db().kbs.get(kb.id))?.color).toBe('#1f6feb');
    expect((await db().kbs.getMany([kb.id]))[0]).toMatchObject({
      name: 'Sales',
      sourceIds: [],
      folders: [{ sourceId: 'c1', path: 'Verträge/2026' }],
    });
    await db().workspaces.delete(ws.id);
    expect(await db().kbs.list([ws.id])).toEqual([]);
    expect(await db().kbs.list([other.id])).toHaveLength(1);
  });
});
