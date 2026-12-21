import { randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { genericOAuth } from 'better-auth/plugins/generic-oauth';
import type { AppDb } from '@yacrag/db-app';
import type { Config } from '@yacrag/core';
import { log } from '@yacrag/core';
import type { IdpProvider } from './idp.ts';
import { safeNext } from './session.ts';

/**
 * OIDC login through better-auth, without a database (stateless), as in the elUid checker: better-auth only does the
 * round trip to the identity provider; at `/api/auth/done` the platform starts its own signed session. What the token
 * says (stable ID, name, groups) travels through a short handoff row in the app database, so the callback and
 * `/done` may hit different instances.
 */
export const AUTH_BASE_PATH = '/api/auth';
export const AUTH_DONE_PATH = `${AUTH_BASE_PATH}/done`;
const HANDOFF_SECONDS = 5 * 60;

export interface OidcIdentity {
  /** Stable ID (FR-IAM-10), e.g. Keycloak `sub` (or brokered `subject-id`/`pairwise-id`). Never the address. */
  id: string;
  name: string;
  email: string | null;
  /**
   * The IdP vouches for the address, so e-mail grants (invitations, SUPERADMIN_EMAILS) may use it. Keycloak:
   * `email_verified`.
   */
  emailVerified: boolean;
  groups: string[];
  /** More groups than fit into the token; the group source resolves them. */
  groupsOverage: boolean;
}

export type OidcResult =
  { ok: true; identity: OidcIdentity; idToken: string | null } | { ok: false; reason: 'no_session' | 'no_identity' };

export interface OidcLogin {
  providerId: string;
  signIn(request: Request, next: string): Promise<Response>;
  callback(request: Request): Promise<Response>;
  finish(headers: Headers): Promise<{ result: OidcResult; clear: string[] }>;
  /**
   * Where the browser goes to end the session at the IdP too (RP-initiated logout), then back to `redirect`.
   * With the ID token the IdP logs out without asking; without it Keycloak asks once.
   */
  logoutUrl(idToken: string | null, redirect: string): string;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Reads the identity from the token/userinfo profile. */
export function identityOf(
  profile: Record<string, unknown>,
  idp: Pick<IdpProvider, 'id' | 'identify'>,
  groupsClaim: string,
): OidcIdentity | null {
  const own = idp.identify(profile);
  const id = str(own.id);
  if (!id) return null;
  const raw = profile[groupsClaim];
  const groups = Array.isArray(raw)
    ? raw.filter((g): g is string => typeof g === 'string').map((g) => g.replace(/^\//, ''))
    : [];
  return {
    id: `${idp.id}:${id}`,
    name: str(profile.name) ?? str(profile.preferred_username) ?? 'Unbekannt',
    email: (str(profile.email) ?? str(profile.preferred_username) ?? null)?.toLowerCase() ?? null,
    emailVerified: Boolean(str(profile.email)) && own.emailVerified,
    groups,
    groupsOverage: own.groupsOverage,
  };
}

export function createOidcLogin(c: Config, db: AppDb, idp: IdpProvider | null): OidcLogin | null {
  if (!idp) return null;
  const base = idp.oauth(c, ['openid', 'profile', 'email']);
  const providerId = base.providerId;

  const auth = betterAuth({
    appName: c.INSTANCE_NAME,
    baseURL: c.API_PUBLIC_URL,
    basePath: AUTH_BASE_PATH,
    secret: c.BETTER_AUTH_SECRET,
    trustedOrigins: [c.PUBLIC_URL, c.API_PUBLIC_URL],
    emailAndPassword: { enabled: false },
    plugins: [
      genericOAuth({
        config: [
          {
            ...base,
            // The handoff key in `name` is new on every login; without this a repeated login keeps the old, already
            // consumed key and ends in no_identity.
            overrideUserInfo: true,
            // Groups come with userinfo (Keycloak: groups mapper) or the ID token.
            mapProfileToUser: async (profile) => {
              const identity = identityOf(profile as Record<string, unknown>, idp, c.AUTH_GROUPS_CLAIM);
              const key = randomUUID();
              if (identity) await db.handoff.put(key, identity, HANDOFF_SECONDS);
              log('info', 'auth.oidc_profile', {
                hasId: Boolean(identity),
                groups: identity?.groups.length ?? 0,
                overage: identity?.groupsOverage ?? false,
              });
              // The handoff key rides in the name field of better-auth's short-lived session; nothing else is kept.
              return { email: identity?.email ?? `${key}@handoff.invalid`, name: key, emailVerified: true };
            },
          },
        ],
      }),
    ],
    session: { expiresIn: HANDOFF_SECONDS, cookieCache: { enabled: true, maxAge: HANDOFF_SECONDS } },
    advanced: { cookiePrefix: 'kb_auth', useSecureCookies: c.API_PUBLIC_URL.startsWith('https://') },
    telemetry: { enabled: false },
    logger: {
      level: 'warn',
      log: (level, message) =>
        log(level === 'error' ? 'error' : 'warn', 'auth.better_auth', { message: String(message).slice(0, 300) }),
    },
  });

  return {
    providerId,
    async signIn(request, next) {
      const response = await auth.api.signInSocial({
        body: {
          provider: providerId,
          callbackURL: `${c.API_PUBLIC_URL}${AUTH_DONE_PATH}?next=${encodeURIComponent(safeNext(next))}`,
          errorCallbackURL: `${c.PUBLIC_URL}/login?error=oidc_failed`,
        },
        headers: request.headers,
        asResponse: true,
      });
      const body = (await response.json().catch(() => undefined)) as { url?: unknown } | undefined;
      if (!response.ok || typeof body?.url !== 'string') {
        log('error', 'auth.oidc_sign_in_failed', { status: response.status });
        return new Response(null, {
          status: 302,
          headers: { location: `${c.PUBLIC_URL}/login?error=oidc_failed`, 'cache-control': 'no-store' },
        });
      }
      const headers = new Headers({ location: body.url, 'cache-control': 'no-store' });
      for (const cookie of response.headers.getSetCookie()) headers.append('set-cookie', cookie);
      return new Response(null, { status: 302, headers });
    },
    callback: (request) => auth.handler(request),
    async finish(headers) {
      const session = await auth.api.getSession({ headers }).catch(() => null);
      if (!session) return { result: { ok: false, reason: 'no_session' }, clear: [] };
      // The ID token, for a logout at the IdP without a confirmation page.
      // Without a database better-auth keeps the account (tokens included) in its own short-lived cookie.
      const tokens = (await auth.api
        .getAccessToken({ body: { useAccountCookie: true }, headers })
        .catch(() => null)) as { idToken?: unknown } | null;
      const idToken = typeof tokens?.idToken === 'string' ? tokens.idToken : null;
      if (!idToken) log('warn', 'auth.oidc_no_id_token', {});
      const signedOut = await auth.api.signOut({ headers, asResponse: true }).catch(() => null);
      const clear = signedOut?.headers.getSetCookie() ?? [];
      const key = (session.user as { name?: string }).name ?? '';
      const identity = key ? await db.handoff.take<OidcIdentity>(key) : null;
      if (!identity) return { result: { ok: false, reason: 'no_identity' }, clear };
      return { result: { ok: true, identity, idToken }, clear };
    },
    logoutUrl(idToken, redirect) {
      const q = new URLSearchParams({ client_id: c.AUTH_CLIENT_ID!, post_logout_redirect_uri: redirect });
      if (idToken) q.set('id_token_hint', idToken);
      return `${idp.logoutEndpoint(c)}?${q}`;
    },
  };
}
