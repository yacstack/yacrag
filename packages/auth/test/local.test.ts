import mysql from 'mysql2/promise';
import pg from 'pg';
import { getMigrations } from 'better-auth/db/migration';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testConfig, type Config } from '@yacrag/core';
import { createAppDb, type AppDb } from '@yacrag/db-app';
import {
  applyLocalLogin,
  createLocalLogin,
  createPersonalKey,
  localAuthOptions,
  principalOfPersonalKey,
  principalOfSession,
  type LocalLogin,
  type LocalSession,
} from '../src/index.ts';

const PG = process.env.TEST_PG_URL ?? 'postgres://kb:kb@127.0.0.1:5433/kb';
const MYSQL_ROOT = process.env.TEST_MYSQL_ROOT_URL ?? 'mysql://root:root@127.0.0.1:3309';
const rootConn = () =>
  mysql.createConnection({ uri: MYSQL_ROOT, allowPublicKeyRetrieval: true } as mysql.ConnectionOptions);
const stamp = Date.now();
const schema = `test_local_${stamp}`;
const myDb = `kb_test_local_${stamp}`;

const c: Config = testConfig({ LOCAL_ACCOUNTS: 'true' });
const dbs: Record<string, AppDb> = {};

beforeAll(async () => {
  const conn = await rootConn();
  await conn.query(`CREATE DATABASE ${myDb}`);
  await conn.end();
  dbs.pg = createAppDb(`${PG}?schema=${schema}`);
  dbs.mysql = createAppDb(`${MYSQL_ROOT}/${myDb}?allowPublicKeyRetrieval=true`);
  for (const db of Object.values(dbs)) await db.migrate();
}, 60_000);

afterAll(async () => {
  for (const db of Object.values(dbs)) await db.close();
  const client = new pg.Client(PG);
  await client.connect();
  await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await client.end();
  const conn = await rootConn();
  await conn.query(`DROP DATABASE IF EXISTS ${myDb}`);
  await conn.end();
});

it('is off without LOCAL_ACCOUNTS', () => {
  expect(createLocalLogin(testConfig(), dbs.pg!)).toBeNull();
});

describe.each(['pg', 'mysql'])('local accounts on %s', (d) => {
  const db = () => dbs[d]!;
  let login: LocalLogin;
  const password = 'correct horse battery';
  const cookie = (s: LocalSession) => ({
    uid: s.userId,
    name: s.name,
    method: 'password' as const,
    exp: Date.now() + 60_000,
    sid: s.sessionId,
  });
  const active = async (s: LocalSession) => Boolean(await principalOfSession(db(), cookie(s), { localAccounts: true }));

  beforeAll(() => {
    login = createLocalLogin(c, db())!;
  });

  it('the migration has every table, column and index the installed better-auth expects', async () => {
    const m = await getMigrations(localAuthOptions(c, db()));
    expect({ created: m.toBeCreated, added: m.toBeAdded }).toEqual({ created: [], added: [] });
    expect((await m.compileMigrations()).replace(/;/g, '').trim()).toBe('');
  });

  it('an account needs a valid link, which works once and is stored as a hash', async () => {
    const token = await login.createInvite('Anna@example.com');
    const rows = await db().sql.query<{ identifier: string }>('SELECT identifier FROM auth_verifications');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.identifier).not.toContain(token);
    expect(await login.inviteEmail(token)).toBe('anna@example.com');
    expect(await login.resetEmail(token)).toBeNull();
    expect(await login.acceptInvite('x'.repeat(43), { name: 'X', password })).toBe('invalid');
    const both = await Promise.all([
      login.acceptInvite(token, { name: 'Anna', password }),
      login.acceptInvite(token, { name: 'Other', password }),
    ]);
    expect(both.sort()).toEqual(['created', 'invalid']);
    expect(await login.inviteEmail(token)).toBeNull();
  });

  it('a new link replaces the old one; an expired one is refused', async () => {
    const old = await login.createInvite('bert@example.com');
    const next = await login.createInvite('bert@example.com');
    expect(await login.inviteEmail(old)).toBeNull();
    expect(await login.inviteEmail(next)).toBe('bert@example.com');
    await db().sql.exec('UPDATE auth_verifications SET expires_at = ?', [new Date(Date.now() - 1000)]);
    expect(await login.acceptInvite(next, { name: 'Bert', password })).toBe('invalid');
  });

  it('a second account for the same address is refused', async () => {
    const token = await login.createInvite('anna@example.com');
    expect(await login.acceptInvite(token, { name: 'Again', password })).toBe('exists');
  });

  it('signs in with the address in any case; wrong password and unknown address look the same', async () => {
    expect(await login.signIn('anna@example.com', 'wrong password!')).toBeNull();
    expect(await login.signIn('nobody@example.com', password)).toBeNull();
    expect(await login.signIn('not an address', password)).toBeNull();
    const s = (await login.signIn('ANNA@example.com', password))!;
    expect(s).toMatchObject({ email: 'anna@example.com' });
    expect(s.userId).toMatch(/^account:/);
  });

  it('the session counts only while it exists, for its own account, and with local accounts on', async () => {
    const s = (await login.signIn('anna@example.com', password))!;
    await applyLocalLogin(db(), s);
    expect(await active(s)).toBe(true);
    expect(await principalOfSession(db(), cookie(s))).toBeNull();
    expect(await principalOfSession(db(), { ...cookie(s), sid: undefined }, { localAccounts: true })).toBeNull();
    expect(await principalOfSession(db(), { ...cookie(s), uid: 'account:x' }, { localAccounts: true })).toBeNull();
    await db().localAccounts.endSession(s.sessionId);
    expect(await active(s)).toBe(false);
  });

  it('a changed password ends the other sessions and open reset links', async () => {
    const here = (await login.signIn('anna@example.com', password))!;
    const there = (await login.signIn('anna@example.com', password))!;
    const reset = await login.createReset(here.userId);
    expect(await login.changePassword(here.userId, 'wrong password!', 'another good one', here.sessionId)).toBe(false);
    expect(await active(there)).toBe(true);
    expect(await login.changePassword(here.userId, password, 'another good one', here.sessionId)).toBe(true);
    expect([await active(here), await active(there)]).toEqual([true, false]);
    expect(await login.resetEmail(reset)).toBeNull();
    expect(await login.signIn('anna@example.com', password)).toBeNull();
  });

  it('a reset link sets the password once and ends every session', async () => {
    const s = (await login.signIn('anna@example.com', 'another good one'))!;
    const token = await login.createReset(s.userId);
    expect(await login.resetEmail(token)).toBe('anna@example.com');
    expect(await login.inviteEmail(token)).toBeNull();
    expect(await login.reset(token, password)).toBe(s.userId);
    expect(await login.reset(token, 'a third password')).toBeNull();
    expect(await active(s)).toBe(false);
    expect(await login.signIn('anna@example.com', password)).not.toBeNull();
  });

  it('personal keys work without a session, not for a locked account or with local accounts off', async () => {
    const s = (await login.signIn('anna@example.com', password))!;
    const key = await createPersonalKey(db(), s.userId, {
      name: 'k',
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    });
    if (!('plain' in key)) throw new Error('no key');
    expect(await principalOfPersonalKey(db(), key.plain, { localAccounts: true })).toMatchObject({ id: s.userId });
    expect(await principalOfPersonalKey(db(), key.plain)).toBeNull();
    await db().users.setDisabled(s.userId, true);
    expect(await principalOfPersonalKey(db(), key.plain, { localAccounts: true })).toBeNull();
    expect(await active(s)).toBe(false);
    await db().users.setDisabled(s.userId, false);
  });

  it('invitations reach the account; a changed mapping keeps them', async () => {
    const ws = await db().workspaces.create({ name: 'Team' });
    await db().grants.upsert({
      email: 'anna@example.com',
      workspaceId: ws.id,
      role: 'member',
      source: 'invite',
      invitedBy: 'test',
      account: 'local',
    });
    await db().memberships.reapplyAll([]);
    const s = (await login.signIn('anna@example.com', password))!;
    const p = await principalOfSession(db(), cookie(s), { localAccounts: true });
    expect(p?.workspaces).toEqual([{ id: ws.id, name: 'Team', role: 'member' }]);
    expect((await db().grants.ofWorkspace(ws.id))[0]).toMatchObject({ account: 'local', userName: 'Anna' });
  });

  it('cleanup removes expired sessions and links only', async () => {
    const s = (await login.signIn('anna@example.com', password))!;
    const old = (await login.signIn('anna@example.com', password))!;
    await db().sql.exec('UPDATE auth_sessions SET expires_at = ? WHERE id = ?', [new Date(0), old.sessionId]);
    expect(await db().localAccounts.cleanup()).toBeGreaterThan(0);
    expect([await active(s), await active(old)]).toEqual([true, false]);
  });
});
