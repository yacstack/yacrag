import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  BearerVerifier,
  LOCAL_ADMIN_ID,
  LoginThrottle,
  SESSION_COOKIE,
  applyLogin,
  clearSessionCookie,
  clientOf,
  createGroupSource,
  createPersonalKey,
  createOidcLogin,
  decodeSession,
  encodeSession,
  looksLikeKey,
  principalOfCookie,
  principalOfKey,
  readCookie,
  safeNext,
  sessionCookie,
  type LocalSession,
} from '@yacrag/auth';
import { log, safeEqual } from '@yacrag/core';
import {
  AdminService,
  ChatService,
  KnowledgeBaseService,
  PushService,
  ServiceError,
  WikiService,
  type Runtime,
} from '@yacrag/services';
import { PersonalKeyInput, type PersonalKey } from '@yacrag/shared';
import { z } from 'zod';
import { accountRoutes } from './routes-accounts.ts';
import { adminRoutes } from './routes-admin.ts';
import { skillRoutes } from './routes-skills.ts';
import { hookRoutes } from './routes-hooks.ts';
import { contentRoutes } from './routes-content.ts';
import { openApiRoutes } from './openapi.ts';
import { body, errorJson, fromApp, who, type Env } from './http.ts';
import { readBuildInfo } from './build-info.ts';

export interface Services {
  wiki: WikiService;
  push: PushService;
  chat: ChatService;
  admin: AdminService;
  kbs: KnowledgeBaseService;
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createApi(rt: Runtime) {
  const c = rt.c;
  const wiki = new WikiService(rt);
  const svc: Services = {
    wiki,
    push: new PushService(rt, wiki),
    chat: new ChatService(rt, wiki),
    admin: new AdminService(rt),
    kbs: new KnowledgeBaseService(rt),
  };
  const oidc = createOidcLogin(c, rt.app, rt.idp);
  const groupSource = createGroupSource(c, rt.idp);
  const bearer = new BearerVerifier(c, rt.app, rt.idp);
  const throttle = new LoginThrottle();
  /** Failed sign-ins per address, so many clients cannot guess one password together. */
  const addressThrottle = new LoginThrottle(30);
  const secure = c.PUBLIC_URL.startsWith('https://');
  const sessionSeconds = c.SESSION_HOURS * 3600;

  const app = new Hono<Env>();
  app.use('*', secureHeaders({ crossOriginResourcePolicy: 'same-site', contentSecurityPolicy: undefined }));

  // Who is calling: service key or IdP token in `Authorization`, else the session cookie.
  app.use('/api/*', async (ctx, next) => {
    // Webhooks bring their own proof (source token, Graph clientState); see routes-hooks.ts.
    if (ctx.req.path.startsWith('/api/hooks/')) {
      ctx.set('principal', null);
      ctx.set('via', 'none');
      return next();
    }
    const auth = ctx.req.header('authorization');
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null;
    if (token) {
      const p = looksLikeKey(token) ? await principalOfKey(rt.app, token) : await bearer.principal(token);
      if (!p) throw new ServiceError(401, 'invalid_token', 'Schlüssel oder Token ungültig, abgelaufen oder widerrufen');
      ctx.set('principal', p);
      ctx.set('via', 'bearer');
    } else {
      const p = await principalOfCookie(
        rt.app,
        readCookie(ctx.req.header('cookie'), SESSION_COOKIE),
        c.BETTER_AUTH_SECRET,
        { localAccounts: c.LOCAL_ACCOUNTS },
      );
      ctx.set('principal', p);
      ctx.set('via', p ? 'cookie' : 'none');
      // CSRF: cookie-authenticated changes need a custom header, which a foreign site cannot send without CORS.
      if (p && MUTATING.has(ctx.req.method) && !ctx.req.header('x-kb-request')) {
        throw new ServiceError(403, 'csrf', 'Header X-KB-Request fehlt');
      }
    }
    await next();
  });

  app.get('/api/health', async (ctx) => {
    const checks = await Promise.allSettled([rt.rag.ping(), rt.app.sql.query('SELECT 1')]);
    const ok = checks.every((r) => r.status === 'fulfilled');
    return ctx.json({ ok, rag: checks[0]!.status, app: checks[1]!.status }, ok ? 200 : 503);
  });

  /** Deployed version for the app's sidebar; signed-in callers only, so the version is not public. */
  const build = readBuildInfo();
  app.get('/api/build', (ctx) => {
    who(ctx);
    return ctx.json(build);
  });

  /* ---------------------------------------------------------------- Login ---- */

  app.get('/api/auth/config', async (ctx) =>
    ctx.json({
      instanceName: await svc.admin.instanceName(),
      edition: c.EDITION,
      sourceCodeUrl: c.SOURCE_CODE_URL,
      oidc: oidc ? { provider: c.AUTH_PROVIDER } : null,
      password: Boolean(c.admin) || svc.admin.local.enabled,
      accounts: svc.admin.local.enabled,
      signup: svc.admin.local.signupEnabled,
      resetByMail: svc.admin.local.enabled && rt.mailer.available,
    }),
  );

  /** Session cookie of a local account; `sid` ties it to the session in the app database. */
  const startLocalSession = async (ctx: Context<Env>, s: LocalSession, details: Record<string, unknown>) => {
    const session = encodeSession(
      { uid: s.userId, name: s.name, method: 'password', exp: Date.now() + sessionSeconds * 1000, sid: s.sessionId },
      c.BETTER_AUTH_SECRET,
    );
    await rt.app.audit.add({ actor: s.userId, actorType: 'user', action: 'login', target: null, details });
    ctx.header('set-cookie', sessionCookie(session, sessionSeconds, secure));
  };

  /**
   * Sign-in with a password: first the local admin (FR-IAM-13, constant-time compare), then local accounts, where
   * `user` is the e-mail address. 10 failures block the client for 15 minutes, 30 the address.
   */
  app.post('/api/auth/password', async (ctx) => {
    fromApp(ctx);
    if (!c.admin && !svc.admin.local.enabled)
      throw new ServiceError(404, 'not_found', 'Lokale Anmeldung ist nicht eingerichtet');
    const client = clientOf(ctx.req.header('x-forwarded-for'), c.TRUSTED_PROXY_HOPS);
    const input = await body(ctx, z.object({ user: z.string().max(320), password: z.string().max(500) }));
    const address = input.user.trim().toLowerCase();
    // Not for the local admin: nobody else may be able to block the emergency access.
    const counted = address.includes('@') && input.user !== c.admin?.user ? address : null;
    if (throttle.blocked(client) || (counted && addressThrottle.blocked(counted)))
      throw new ServiceError(429, 'throttled', 'Zu viele Fehlversuche, bitte 15 Minuten warten');
    const isAdmin =
      c.admin !== null && safeEqual(input.user, c.admin.user) && safeEqual(input.password, c.admin.password);
    const account = !isAdmin && svc.admin.local.enabled ? await svc.admin.local.signIn(address, input.password) : null;
    if (!isAdmin && !account) {
      throttle.fail(client);
      if (counted) addressThrottle.fail(counted);
      await rt.app.audit.add({
        actor: input.user.slice(0, 100),
        actorType: counted ? 'user' : 'local_admin',
        action: 'login.failed',
        target: null,
        details: { client },
      });
      throw new ServiceError(401, 'invalid_credentials', 'Benutzer oder Passwort falsch');
    }
    throttle.succeed(client);
    if (counted) addressThrottle.succeed(counted);
    if (account) {
      await startLocalSession(ctx, account, { client });
      return ctx.json({ ok: true });
    }
    const session = encodeSession(
      { uid: LOCAL_ADMIN_ID, name: c.admin!.user, method: 'password', exp: Date.now() + sessionSeconds * 1000 },
      c.BETTER_AUTH_SECRET,
    );
    await rt.app.audit.add({
      actor: LOCAL_ADMIN_ID,
      actorType: 'local_admin',
      action: 'login',
      target: null,
      details: { client },
    });
    ctx.header('set-cookie', sessionCookie(session, sessionSeconds, secure));
    return ctx.json({ ok: true });
  });

  app.route('/', accountRoutes(rt, svc, startLocalSession));

  app.get('/api/auth/login', async (ctx) => {
    if (!oidc) return ctx.redirect(`${c.PUBLIC_URL}/login?error=oidc_disabled`);
    return oidc.signIn(ctx.req.raw, ctx.req.query('next') ?? '/');
  });

  app.on(['GET', 'POST'], '/api/auth/callback/*', async (ctx) => {
    if (!oidc) return ctx.notFound();
    return oidc.callback(ctx.req.raw);
  });

  /** End of the OIDC round trip: groups → memberships, own session cookie, back into the app. */
  app.get('/api/auth/done', async (ctx) => {
    if (!oidc) return ctx.notFound();
    const { result, clear } = await oidc.finish(ctx.req.raw.headers);
    for (const cookie of clear) ctx.header('set-cookie', cookie, { append: true });
    if (!result.ok) {
      log('warn', 'auth.oidc_finish_failed', { reason: result.reason });
      return ctx.redirect(`${c.PUBLIC_URL}/login?error=${result.reason}`);
    }
    await applyLogin(rt.app, result.identity, groupSource);
    if ((await rt.app.users.get(result.identity.id))?.disabled)
      return ctx.redirect(`${c.PUBLIC_URL}/login?error=locked`);
    await rt.app.audit.add({
      actor: result.identity.id,
      actorType: 'user',
      action: 'login',
      target: null,
      details: { groups: result.identity.groups.length },
    });
    // The ID token stays on the server (too big for the cookie); the session only carries its key.
    const lk = result.idToken ? randomUUID() : undefined;
    if (lk) await rt.app.handoff.put(`logout:${lk}`, { idToken: result.idToken }, sessionSeconds);
    const session = encodeSession(
      {
        uid: result.identity.id,
        name: result.identity.name,
        method: 'oidc',
        exp: Date.now() + sessionSeconds * 1000,
        ...(lk ? { lk } : {}),
      },
      c.BETTER_AUTH_SECRET,
    );
    ctx.header('set-cookie', sessionCookie(session, sessionSeconds, secure), { append: true });
    ctx.header('cache-control', 'no-store');
    return ctx.redirect(`${c.PUBLIC_URL}${safeNext(ctx.req.query('next'))}`);
  });

  /**
   * Ends the own session and, after an OIDC login, names the IdP's logout address: the web app sends the browser
   * there, so the Keycloak/Entra session ends too and the next login asks for the password again.
   */
  app.post('/api/auth/logout', async (ctx) => {
    const s = decodeSession(readCookie(ctx.req.header('cookie'), SESSION_COOKIE), c.BETTER_AUTH_SECRET);
    ctx.header('set-cookie', clearSessionCookie(secure));
    if (s?.sid) await rt.app.localAccounts.endSession(s.sid);
    if (!oidc || s?.method !== 'oidc') return ctx.json({ ok: true, redirect: null });
    const stored = s.lk ? await rt.app.handoff.take<{ idToken: string }>(`logout:${s.lk}`).catch(() => null) : null;
    return ctx.json({ ok: true, redirect: oidc.logoutUrl(stored?.idToken ?? null, `${c.PUBLIC_URL}/login`) });
  });

  app.get('/api/me', async (ctx) => {
    const p = who(ctx);
    const user = p.kind === 'user' ? await rt.app.users.get(p.id) : null;
    return ctx.json({
      id: p.id,
      name: p.name,
      email: user?.email ?? null,
      // `password` with kind `user` = local account.
      method: p.kind === 'local_admin' ? 'password' : (user?.method ?? 'oidc'),
      kind: p.kind,
      tenantRoles: p.tenantRoles,
      workspaces: p.workspaces,
      scopes: p.scopes,
    });
  });

  app.get('/api/me/preferences', async (ctx) => ctx.json(await rt.app.preferences.get(who(ctx).id, {})));
  app.put('/api/me/preferences', async (ctx) => {
    const p = who(ctx);
    if (p.kind === 'service_key') throw new ServiceError(403, 'user_required', 'Nur für angemeldete Personen');
    const prefs = await body(ctx, z.record(z.string(), z.unknown()));
    if (JSON.stringify(prefs).length > 64_000) throw new ServiceError(413, 'too_large', 'Einstellungen zu groß');
    await rt.app.preferences.set(p.id, prefs);
    return ctx.json(prefs);
  });

  /** Personal MCP keys: only people with an account of their own, not the local admin; the key acts with their rights at the MCP server. */
  const keyOwner = (ctx: Parameters<typeof who>[0]) => {
    const p = who(ctx);
    if (p.kind !== 'user')
      throw new ServiceError(403, 'user_required', 'Persönliche Schlüssel gibt es nur für angemeldete Personen');
    return p;
  };
  const keyView = ({ id, name, prefix, expiresAt, createdAt, lastUsedAt, revokedAt }: PersonalKey): PersonalKey => ({
    id,
    name,
    prefix,
    expiresAt,
    createdAt,
    lastUsedAt,
    revokedAt,
  });
  app.get('/api/me/keys', async (ctx) => ctx.json((await rt.app.personalKeys.listOf(keyOwner(ctx).id)).map(keyView)));
  app.post('/api/me/keys', async (ctx) => {
    const p = keyOwner(ctx);
    const input = await body(ctx, PersonalKeyInput);
    const res = await createPersonalKey(rt.app, p.id, input);
    if ('error' in res) throw new ServiceError(400, 'bad_request', res.error);
    await rt.app.audit.add({
      actor: p.id,
      actorType: 'user',
      action: 'personal_key.create',
      target: res.row.id,
      details: { name: input.name },
    });
    return ctx.json({ ...keyView(res.row), key: res.plain }, 201);
  });
  app.delete('/api/me/keys/:id', async (ctx) => {
    const p = keyOwner(ctx);
    const id = ctx.req.param('id');
    if (!(await rt.app.personalKeys.revoke(id, p.id)))
      throw new ServiceError(404, 'not_found', 'Schlüssel nicht gefunden');
    await rt.app.audit.add({ actor: p.id, actorType: 'user', action: 'personal_key.revoke', target: id, details: {} });
    return ctx.body(null, 204);
  });

  app.route('/', hookRoutes(rt));
  app.route('/', contentRoutes(rt, svc));
  app.route('/', adminRoutes(rt, svc));
  app.route('/', skillRoutes(rt));
  app.route('/', openApiRoutes(c));

  // Messages are German unless the caller asks for English (`Accept-Language`); codes never change.
  app.notFound((ctx) => errorJson(ctx, 'not_found', 'Unbekannter Pfad', 404));
  app.onError((err, ctx) => {
    if (err instanceof ServiceError) {
      if (err.extra.retryAfter) ctx.header('retry-after', String(err.extra.retryAfter));
      return errorJson(ctx, err.code, err.message, err.status);
    }
    if (err instanceof HTTPException) {
      const status = err.status as ContentfulStatusCode;
      return errorJson(ctx, status === 413 ? 'too_large' : 'http_error', err.message || 'Fehler', status);
    }
    log('error', 'api.unhandled', { path: ctx.req.path, error: err });
    return errorJson(ctx, 'internal', 'Interner Fehler', 500);
  });

  return { app, svc };
}
