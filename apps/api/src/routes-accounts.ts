import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { decodeSession, LoginThrottle, clientOf, readCookie, SESSION_COOKIE, type LocalSession } from '@yacrag/auth';
import { ServiceError, type Runtime } from '@yacrag/services';
import type { Services } from './app.ts';
import { body, fromApp, localeOf, who, type Env } from './http.ts';

const HOUR = 60 * 60 * 1000;
/** Mails (registration, forgotten password) per address and hour. */
const MAILS_PER_ADDRESS = 3;
/** Requests for mails per client and hour; many people may share one address of a proxy. */
const MAILS_PER_CLIENT = 30;

const Address = z.object({
  email: z
    .email()
    .max(320)
    .transform((e) => e.trim().toLowerCase()),
});
const Token = z.string().min(20).max(200);
const Password = z.string().max(500);

/**
 * Local accounts (`LOCAL_ACCOUNTS`) for people who are not signed in: registration, setting up an account and a new
 * password through the link in a mail; plus changing the own password. The answers for an address are always the
 * same, whether it has an account or not.
 */
export function accountRoutes(
  rt: Runtime,
  svc: Services,
  startSession: (c: Context<Env>, s: LocalSession, details: Record<string, unknown>) => Promise<void>,
) {
  const r = new Hono<Env>();
  const { local } = svc.admin;
  const perAddress = new LoginThrottle(MAILS_PER_ADDRESS, HOUR);
  const perClient = new LoginThrottle(MAILS_PER_CLIENT, HOUR);
  const guesses = new LoginThrottle();

  /** Counts a request for a mail. False = the address got enough of them; the caller answers as always. */
  const mailAllowed = (c: Context<Env>, email: string) => {
    const client = clientOf(c.req.header('x-forwarded-for'), rt.c.TRUSTED_PROXY_HOPS);
    if (perClient.blocked(client))
      throw new ServiceError(429, 'throttled', 'Zu viele Anfragen, bitte versuchen Sie es in einer Stunde erneut');
    perClient.fail(client);
    if (perAddress.blocked(email)) return false;
    perAddress.fail(email);
    return true;
  };

  r.post('/api/auth/signup', async (c) => {
    fromApp(c);
    if (!local.signupEnabled) throw new ServiceError(404, 'not_found', 'Selbstregistrierung ist nicht eingeschaltet');
    const { email } = await body(c, Address);
    if (mailAllowed(c, email)) local.requestAccount(email, localeOf(c));
    return c.json({ ok: true }, 202);
  });

  r.post('/api/auth/password/forgot', async (c) => {
    fromApp(c);
    if (!local.enabled || !rt.mailer.available)
      throw new ServiceError(404, 'not_found', 'Es ist kein Mailserver eingerichtet');
    const { email } = await body(c, Address);
    if (mailAllowed(c, email)) local.requestReset(email, localeOf(c));
    return c.json({ ok: true }, 202);
  });

  /** The address behind a link, for the form; the link stays usable. */
  r.post('/api/auth/link', async (c) => {
    fromApp(c);
    const input = await body(c, z.object({ kind: z.enum(['invite', 'reset']), token: Token }));
    return c.json({ email: await local.linkEmail(input.kind, input.token) });
  });

  /** Sets up the account behind an invitation or registration and signs the person in. */
  r.post('/api/auth/invite/accept', async (c) => {
    fromApp(c);
    const input = await body(
      c,
      z.object({ token: Token, name: z.string().trim().min(1).max(100), password: Password }),
    );
    const session = await local.accept(input);
    await rt.app.audit.add({
      actor: session.userId,
      actorType: 'user',
      action: 'account.create',
      target: session.userId,
      details: { email: session.email },
    });
    await startSession(c, session, { via: 'invite' });
    return c.json({ ok: true }, 201);
  });

  r.post('/api/auth/password/reset', async (c) => {
    fromApp(c);
    const input = await body(c, z.object({ token: Token, password: Password }));
    await local.reset(input.token, input.password);
    return c.json({ ok: true });
  });

  /** Changes the own password; the current one is asked for, and every other session ends. */
  r.post('/api/me/password', async (c) => {
    const p = who(c);
    if (p.kind !== 'user' || c.get('via') !== 'cookie')
      throw new ServiceError(403, 'user_required', 'Nur für angemeldete Personen');
    if (guesses.blocked(p.id))
      throw new ServiceError(429, 'throttled', 'Zu viele Fehlversuche, bitte 15 Minuten warten');
    const input = await body(c, z.object({ current: Password, password: Password }));
    const sid = decodeSession(readCookie(c.req.header('cookie'), SESSION_COOKIE), rt.c.BETTER_AUTH_SECRET)?.sid;
    if (!(await local.changePassword(p.id, input, sid))) {
      guesses.fail(p.id);
      throw new ServiceError(400, 'wrong_password', 'Das aktuelle Passwort ist falsch');
    }
    guesses.succeed(p.id);
    return c.json({ ok: true });
  });

  return r;
}
