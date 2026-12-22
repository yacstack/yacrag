import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Mail } from '@yacrag/core';
import { startHarness, type Harness, type HarnessOptions } from './harness.ts';

const MYSQL_ROOT = process.env.TEST_MYSQL_ROOT_URL ?? 'mysql://root:root@127.0.0.1:3309';
const myDb = `kb_test_accounts_${Date.now()}`;
const mysqlRoot = async (sql: string) => {
  const c = await mysql.createConnection({ uri: MYSQL_ROOT, allowPublicKeyRetrieval: true } as mysql.ConnectionOptions);
  await c.query(sql).finally(() => c.end());
};
const PASSWORD = 'correct horse battery';
const SMTP = { SMTP_HOST: 'localhost', MAIL_FROM: 'yacRag <noreply@example.com>', SMTP_SECURITY: 'none' };

/** Collects mails instead of sending them. */
function mailbox() {
  const mails: Mail[] = [];
  let failure: string | null = null;
  return {
    mails,
    fail: (reason: string | null) => (failure = reason),
    setup: ((rt) => {
      rt.mailer = {
        available: true,
        send: async (m) => {
          if (failure) throw new Error(failure);
          mails.push(m);
        },
      };
    }) satisfies HarnessOptions['setup'],
    /** The token in the last mail to an address. */
    token(to: string) {
      const mail = mails.filter((m) => m.to === to).at(-1);
      return /#([\w-]+)/.exec(mail?.text ?? '')?.[1] ?? '';
    },
  };
}

const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0]!;

describe.each(['pg', 'mysql'])('local accounts with a mail server (%s)', (dialect) => {
  const box = mailbox();
  let h: Harness;
  let ws: string;
  let anna: string;
  const from = (ip: string) => ({ 'x-forwarded-for': ip });

  const post = (path: string, body: unknown, opts: { as?: string | null; headers?: Record<string, string> } = {}) =>
    h.call('POST', path, { as: null, body, ...opts });
  const signIn = async (user: string, password: string, ip = '10.0.0.1') => {
    const res = await post('/api/auth/password', { user, password }, { headers: from(ip) });
    return { status: res.status, cookie: cookieOf(res), body: await res.json() };
  };
  const invite = (email: string, as?: string, extra = {}) =>
    h.json('POST', `/api/admin/workspaces/${ws}/invites`, { body: { email, role: 'member', ...extra }, as });
  const join = async (email: string, name: string) => {
    await invite(email);
    const res = await post('/api/auth/invite/accept', { token: box.token(email), name, password: PASSWORD });
    expect(res.status).toBe(201);
    return cookieOf(res);
  };
  const idOf = async (email: string) =>
    (await h.json('GET', '/api/admin/users')).find((u: { email: string }) => u.email === email).id as string;

  beforeAll(async () => {
    if (dialect === 'mysql') await mysqlRoot(`CREATE DATABASE ${myDb}`);
    h = await startHarness({
      env: {
        LOCAL_ACCOUNTS: 'true',
        SIGNUP_EMAIL_DOMAINS: 'example.com',
        SUPERADMIN_EMAILS: 'boss@example.org',
        ...SMTP,
      },
      setup: box.setup,
      ...(dialect === 'mysql' ? { appUrl: `${MYSQL_ROOT}/${myDb}?allowPublicKeyRetrieval=true` } : {}),
    });
    ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Team' } })).id;
  }, 120_000);
  afterAll(async () => {
    await h?.close();
    if (dialect === 'mysql') await mysqlRoot(`DROP DATABASE IF EXISTS ${myDb}`);
  }, 60_000);

  it('tells the sign-in page what is possible', async () => {
    expect(await h.json('GET', '/api/auth/config', { as: null })).toMatchObject({
      oidc: null,
      password: true,
      accounts: true,
      signup: true,
      resetByMail: true,
    });
  });

  it('invitation: mail with a link, no link in the answer or the audit log', async () => {
    const r = await invite('anna@example.org');
    expect(r).toMatchObject({ account: 'created', mailSent: true, link: null, invite: { account: 'local' } });
    const mail = box.mails.at(-1)!;
    expect(mail).toMatchObject({ to: 'anna@example.org' });
    expect(mail.text).toContain('http://localhost:3010/invite#');
    const audit = JSON.stringify(await h.json('GET', '/api/admin/audit'));
    expect(audit).not.toContain(box.token('anna@example.org'));
  });

  it('the link shows its address, refuses weak passwords and stays usable until it is accepted', async () => {
    const token = box.token('anna@example.org');
    expect(await (await post('/api/auth/link', { kind: 'invite', token })).json()).toEqual({
      email: 'anna@example.org',
    });
    expect((await post('/api/auth/link', { kind: 'reset', token })).status).toBe(400);
    for (const password of ['short', 'aaaaaaaaaaaaaaaa', 'Password-2026!', 'anna@example.org', 'x'.repeat(129)])
      expect((await post('/api/auth/invite/accept', { token, name: 'Anna', password })).status, password).toBe(400);
    const res = await post('/api/auth/invite/accept', { token, name: 'Anna', password: PASSWORD });
    expect(res.status).toBe(201);
    anna = cookieOf(res);
    expect(await h.json('GET', '/api/me', { as: anna })).toMatchObject({
      name: 'Anna',
      email: 'anna@example.org',
      method: 'password',
      kind: 'user',
      workspaces: [{ id: ws, role: 'member' }],
    });
    const again = await post('/api/auth/invite/accept', { token, name: 'Eve', password: PASSWORD });
    expect(again.status).toBe(400);
    expect((await again.json()).error).toBe('link_invalid');
  });

  it('signs in with address and password; the local admin keeps working; failures all look the same', async () => {
    expect((await signIn('Anna@Example.org', PASSWORD)).status).toBe(200);
    expect((await signIn('admin', 'a-long-test-password')).status).toBe(200);
    const wrong = await signIn('anna@example.org', 'wrong password!');
    const unknown = await signIn('nobody@example.org', PASSWORD);
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(unknown.body).toEqual(wrong.body);
  });

  it('new requests from outside need the header of the web app', async () => {
    for (const path of ['password', 'signup', 'password/forgot', 'password/reset', 'invite/accept', 'link'])
      expect((await h.call('POST', `/api/auth/${path}`, { as: null, body: {}, noCsrf: true })).status, path).toBe(403);
  });

  it('an invited address with an account gets no second mail', async () => {
    const before = box.mails.length;
    expect(await invite('anna@example.org')).toMatchObject({ account: 'existing', mailSent: false });
    expect(box.mails).toHaveLength(before);
  });

  it('withdrawing the last invitation ends the open link', async () => {
    const { invite: i } = await invite('carl@example.org');
    const token = box.token('carl@example.org');
    expect((await h.call('DELETE', `/api/admin/workspaces/${ws}/invites/${i.id}`)).status).toBe(204);
    expect((await post('/api/auth/link', { kind: 'invite', token })).status).toBe(400);
  });

  it('sending again replaces the link, in the language of the person who sends', async () => {
    const { invite: i } = await invite('dora@example.org');
    const old = box.token('dora@example.org');
    const r = await h.json('POST', `/api/admin/workspaces/${ws}/invites/${i.id}/resend`, {
      headers: { 'accept-language': 'en' },
    });
    expect(r).toMatchObject({ account: 'created', mailSent: true });
    expect(box.mails.at(-1)!.subject).toMatch(/^Invitation to /);
    expect((await post('/api/auth/link', { kind: 'invite', token: old })).status).toBe(400);
  });

  it('a workspace admin never gets a link, not even when the mail server refuses the mail', async () => {
    const boss = await join('eva@example.org', 'Eva');
    await h.json('POST', `/api/admin/workspaces/${ws}/invites`, { body: { email: 'eva@example.org', role: 'admin' } });
    box.fail('550 mailbox unavailable');
    const asAdmin = await invite('boss@example.org', boss);
    const asSuper = await invite('fritz@example.org');
    box.fail(null);
    expect(asAdmin).toMatchObject({ account: 'created', mailSent: false, message: '550 mailbox unavailable' });
    expect(asAdmin.link).toBeNull();
    expect(asSuper.link).toContain('/invite#');
  });

  it('registration: only allowed domains get a mail, the answer is always the same', async () => {
    const answers = [];
    for (const email of [
      'new@example.com',
      'new@other.example',
      'new@sub.example.com',
      'new@not-example.com.example',
    ]) {
      const res = await post('/api/auth/signup', { email });
      answers.push([res.status, await res.text()]);
    }
    await h.svc.admin.local.idle();
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(box.mails.filter((m) => m.to.startsWith('new@')).map((m) => m.to)).toEqual(['new@example.com']);
    const res = await post('/api/auth/invite/accept', {
      token: box.token('new@example.com'),
      name: 'New',
      password: PASSWORD,
    });
    expect(res.status).toBe(201);
    expect((await h.json('GET', '/api/me', { as: cookieOf(res) })).workspaces).toEqual([]);
    // Registering again: the mail for a new password, no second account.
    await post('/api/auth/signup', { email: 'new@example.com' });
    await h.svc.admin.local.idle();
    expect(box.mails.at(-1)!.text).toContain('/reset#');
  });

  it('forgotten password: same answer for unknown addresses; the link ends every session', async () => {
    const before = box.mails.length;
    const known = await post('/api/auth/password/forgot', { email: 'anna@example.org' });
    const unknown = await post('/api/auth/password/forgot', { email: 'nobody@example.org' });
    expect([known.status, await known.text()]).toEqual([unknown.status, await unknown.text()]);
    await h.svc.admin.local.idle();
    expect(box.mails).toHaveLength(before + 1);
    const token = box.token('anna@example.org');
    expect((await h.call('GET', '/api/me', { as: anna })).status).toBe(200);
    expect((await post('/api/auth/password/reset', { token, password: 'a brand new sentence' })).status).toBe(200);
    expect((await h.call('GET', '/api/me', { as: anna })).status).toBe(401);
    expect((await post('/api/auth/password/reset', { token, password: 'a brand new sentence 2' })).status).toBe(400);
    expect((await signIn('anna@example.org', PASSWORD)).status).toBe(401);
    anna = (await signIn('anna@example.org', 'a brand new sentence')).cookie;
  });

  it('at most three mails per address and hour, silently', async () => {
    const before = box.mails.length;
    for (let i = 0; i < 5; i++)
      expect((await post('/api/auth/password/forgot', { email: 'eva@example.org' })).status).toBe(202);
    await h.svc.admin.local.idle();
    expect(box.mails).toHaveLength(before + 3);
  });

  it('changing the password needs the current one and ends the other sessions', async () => {
    const other = (await signIn('anna@example.org', 'a brand new sentence')).cookie;
    const wrong = await post('/api/me/password', { current: 'nope', password: PASSWORD }, { as: anna });
    expect([wrong.status, (await wrong.json()).error]).toEqual([400, 'wrong_password']);
    const ok = await post('/api/me/password', { current: 'a brand new sentence', password: PASSWORD }, { as: anna });
    expect(ok.status).toBe(200);
    expect((await h.call('GET', '/api/me', { as: anna })).status).toBe(200);
    expect((await h.call('GET', '/api/me', { as: other })).status).toBe(401);
    expect((await post('/api/me/password', { current: 'x', password: PASSWORD }, { as: h.admin })).status).toBe(403);
  });

  it('a lock works at once, also for open links; unlocking brings the account back', async () => {
    const id = await idOf('anna@example.org');
    const { link, mailSent } = await h.json('POST', `/api/admin/users/${id}/password-reset`);
    expect([link, mailSent]).toEqual([null, true]);
    const token = box.token('anna@example.org');
    expect(await h.json('POST', `/api/admin/users/${id}/lock`)).toMatchObject({ disabled: true });
    expect((await h.call('GET', '/api/me', { as: anna })).status).toBe(401);
    expect((await signIn('anna@example.org', PASSWORD)).status).toBe(401);
    expect((await post('/api/auth/link', { kind: 'reset', token })).status).toBe(400);
    expect(await h.json('POST', `/api/admin/users/${id}/unlock`)).toMatchObject({ disabled: false });
    expect((await h.call('GET', '/api/me', { as: anna })).status).toBe(401);
    anna = (await signIn('anna@example.org', PASSWORD)).cookie;
    expect((await h.call('GET', '/api/me', { as: anna })).status).toBe(200);
  });

  it('only admins lock; nobody locks themselves; super admins are left to super admins', async () => {
    const boss = await join('boss@example.org', 'Boss');
    expect((await h.json('GET', '/api/me', { as: boss })).tenantRoles).toContain('superadmin');
    const bossId = await idOf('boss@example.org');
    await h.json('POST', '/api/admin/roles', { body: { email: 'gerd@example.org', role: 'tenant_admin' } });
    const token = box.token('gerd@example.org');
    const res = await post('/api/auth/invite/accept', { token, name: 'Gerd', password: PASSWORD });
    const gerd = cookieOf(res);
    const lock = (id: string, as: string) => h.call('POST', `/api/admin/users/${id}/lock`, { as });
    expect((await lock(bossId, anna)).status).toBe(403);
    expect((await lock(bossId, gerd)).status).toBe(403);
    expect((await lock(bossId, boss)).status).toBe(400);
    expect((await lock('account:unknown', boss)).status).toBe(404);
    expect((await h.call('POST', `/api/admin/users/${bossId}/password-reset`, { as: gerd })).status).toBe(403);
    expect((await h.call('GET', '/api/admin/mail', { as: gerd })).status).toBe(403);
    expect((await lock(await idOf('gerd@example.org'), boss)).status).toBe(200);
  });

  it('signing out ends the session itself, not only the cookie', async () => {
    const { cookie } = await signIn('anna@example.org', PASSWORD);
    expect((await h.call('POST', '/api/auth/logout', { as: cookie })).status).toBe(200);
    expect((await h.call('GET', '/api/me', { as: cookie })).status).toBe(401);
  });

  it('blocks a client after ten failures, and an address after thirty from many clients', async () => {
    for (let i = 0; i < 10; i++) await signIn('dora@example.org', 'wrong password!', '10.1.1.1');
    expect((await signIn('anna@example.org', PASSWORD, '10.1.1.1')).status).toBe(429);
    for (let i = 0; i < 20; i++) await signIn('dora@example.org', 'wrong password!', `10.2.0.${i}`);
    expect((await signIn('dora@example.org', PASSWORD, '10.3.3.3')).status).toBe(429);
    // The emergency access cannot be blocked from elsewhere.
    for (let i = 0; i < 31; i++) await signIn('admin', 'wrong password!', `10.4.0.${i}`);
    expect((await signIn('admin', 'a-long-test-password', '10.5.5.5')).status).toBe(200);
  });

  it('test mail: super admins only, reports the answer of the server', async () => {
    const send = () => h.json('POST', '/api/admin/mail/test', { body: { to: 'ops@example.org' } });
    expect(await send()).toEqual({ ok: true, message: null });
    box.fail('535 authentication failed');
    expect(await send()).toEqual({ ok: false, message: '535 authentication failed' });
    box.fail(null);
    const state = await h.json('GET', '/api/admin/mail');
    expect(state).toMatchObject({ available: true, host: 'localhost', signupDomains: ['example.com'] });
    expect((await h.call('POST', '/api/admin/mail/test', { as: anna, body: { to: 'a@example.org' } })).status).toBe(
      403,
    );
  });
});

describe('local accounts without a mail server', () => {
  let h: Harness;
  let ws: string;
  beforeAll(async () => {
    h = await startHarness({ env: { LOCAL_ACCOUNTS: 'true' } });
    ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Team' } })).id;
  }, 120_000);
  afterAll(() => h?.close(), 60_000);

  it('the super admin copies the link; registration and reset by mail are off', async () => {
    expect(await h.json('GET', '/api/auth/config', { as: null })).toMatchObject({ signup: false, resetByMail: false });
    const r = await h.json('POST', `/api/admin/workspaces/${ws}/invites`, {
      body: { email: 'anna@example.org', role: 'admin' },
    });
    expect(r).toMatchObject({ account: 'created', mailSent: false, message: null });
    const token = r.link.split('#')[1];
    const accepted = await h.call('POST', '/api/auth/invite/accept', {
      as: null,
      body: { token, name: 'Anna', password: PASSWORD },
    });
    expect(accepted.status).toBe(201);
    const second = await h.json('POST', `/api/admin/workspaces/${ws}/invites`, {
      as: cookieOf(accepted),
      body: { email: 'bert@example.org', role: 'member' },
    });
    expect(second).toMatchObject({ mailSent: false, link: null });
    for (const path of ['signup', 'password/forgot'])
      expect(
        (await h.call('POST', `/api/auth/${path}`, { as: null, body: { email: 'anna@example.org' } })).status,
      ).toBe(404);
  });

  it('the super admin copies the link for a new password', async () => {
    const [user] = await h.json('GET', '/api/admin/users');
    const r = await h.json('POST', `/api/admin/users/${user.id}/password-reset`);
    expect(r.link).toContain('/reset#');
  });
});

describe('local accounts next to an identity provider', () => {
  const box = mailbox();
  let h: Harness;
  let ws: string;
  beforeAll(async () => {
    h = await startHarness({
      env: {
        LOCAL_ACCOUNTS: 'true',
        AUTH_PROVIDER: 'keycloak',
        AUTH_ISSUER: 'http://127.0.0.1:1/realms/none',
        AUTH_CLIENT_ID: 'web',
        AUTH_CLIENT_SECRET: 'web-secret',
        ...SMTP,
      },
      setup: box.setup,
    });
    ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Team' } })).id;
  }, 120_000);
  afterAll(() => h?.close(), 60_000);

  it('the inviting person chooses the kind; without a choice it is the identity provider', async () => {
    const send = (body: object) => h.json('POST', `/api/admin/workspaces/${ws}/invites`, { body });
    expect(await send({ email: 'a@example.org', role: 'member' })).toMatchObject({
      account: 'unmanaged',
      invite: { account: 'idp' },
    });
    expect(box.mails).toHaveLength(0);
    expect(await send({ email: 'b@example.org', role: 'member', account: 'local' })).toMatchObject({
      account: 'created',
      mailSent: true,
    });
  });

  it('one address may have both kinds, each with the rights of the invitation', async () => {
    const idp = await h.person('Clara', [], 'clara@example.org');
    const r = await h.json('POST', `/api/admin/workspaces/${ws}/invites`, {
      body: { email: 'clara@example.org', role: 'member', account: 'local' },
    });
    expect(r).toMatchObject({ account: 'created', mailSent: true });
    const res = await h.call('POST', '/api/auth/invite/accept', {
      as: null,
      body: { token: box.token('clara@example.org'), name: 'Clara', password: PASSWORD },
    });
    for (const as of [idp, cookieOf(res)])
      expect((await h.json('GET', '/api/me', { as })).workspaces).toMatchObject([{ id: ws }]);
    expect((await h.json('GET', '/api/me', { as: idp })).method).toBe('oidc');
  });

  it('a locked person of the identity provider is out as well', async () => {
    const dan = await h.person('Dan', []);
    await h.json('POST', '/api/admin/users/keycloak:dan/lock');
    expect((await h.call('GET', '/api/me', { as: dan })).status).toBe(401);
    // A new login does not unlock.
    expect((await h.call('GET', '/api/me', { as: await h.person('Dan', []) })).status).toBe(401);
  });

  it('a lock is for the person: no second account with the same address', async () => {
    const invite = (email: string, account: string) =>
      h.call('POST', `/api/admin/workspaces/${ws}/invites`, { body: { email, role: 'admin', account } });
    const accept = (token: string) =>
      h.call('POST', '/api/auth/invite/accept', { as: null, body: { token, name: 'Emil', password: PASSWORD } });
    const lock = (id: string, on: boolean) => h.json('POST', `/api/admin/users/${id}/${on ? 'lock' : 'unlock'}`);
    const status = async (as: string) => (await h.call('GET', '/api/me', { as })).status;

    // An invitation that is still open does not help, nor does a new one.
    const idp = await h.person('Emil', [], 'emil@example.org');
    await invite('emil@example.org', 'local');
    const open = box.token('emil@example.org');
    await lock('keycloak:emil', true);
    expect((await accept(open)).status).toBe(400);
    expect((await invite('emil@example.org', 'local')).status).toBe(400);
    // Another address at the identity provider does not take the lock off the old one.
    expect(await status(await h.person('Emil', [], 'other@example.org'))).toBe(401);
    expect((await invite('emil@example.org', 'local')).status).toBe(400);
    expect((await invite('other@example.org', 'local')).status).toBe(201);
    await lock('keycloak:emil', false);
    expect(await status(idp)).toBe(200);

    // With both kinds of account, locking one locks both, and unlocking brings both back.
    await invite('emil@example.org', 'local');
    const local = cookieOf(await accept(box.token('emil@example.org')));
    expect(await status(local)).toBe(200);
    await lock('keycloak:emil', true);
    expect([await status(idp), await status(local)]).toEqual([401, 401]);
    await lock('keycloak:emil', false);
    expect(await status(idp)).toBe(200);

    // The other way round: a first sign-in through the identity provider.
    await invite('fina@example.org', 'local');
    await accept(box.token('fina@example.org'));
    const { id } = (await h.json('GET', '/api/admin/users')).find(
      (u: { email: string }) => u.email === 'fina@example.org',
    );
    await lock(id, true);
    expect(await status(await h.person('Fina', [], 'fina@example.org'))).toBe(401);
  });
});

describe('without LOCAL_ACCOUNTS', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  }, 120_000);
  afterAll(() => h?.close(), 60_000);

  it('every route of local accounts is off and an invitation cannot ask for one', async () => {
    expect(await h.json('GET', '/api/auth/config', { as: null })).toMatchObject({
      accounts: false,
      password: true,
      // Offer of the source code to everyone, also before the sign-in (AGPL section 13).
      sourceCodeUrl: 'https://github.com/yacstack/yacrag',
    });
    const token = 'x'.repeat(43);
    for (const [path, body] of [
      ['signup', { email: 'a@example.com' }],
      ['password/forgot', { email: 'a@example.com' }],
      ['link', { kind: 'invite', token }],
      ['invite/accept', { token, name: 'A', password: PASSWORD }],
      ['password/reset', { token, password: PASSWORD }],
    ] as const)
      expect((await h.call('POST', `/api/auth/${path}`, { as: null, body })).status, path).toBe(404);
    const ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Team' } })).id;
    const res = await h.call('POST', `/api/admin/workspaces/${ws}/invites`, {
      body: { email: 'a@example.com', role: 'member', account: 'local' },
    });
    expect(res.status).toBe(400);
  });
});
