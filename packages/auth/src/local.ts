import { randomBytes } from 'node:crypto';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { PASSWORD_MAX, PASSWORD_MIN } from '@yacrag/shared';
import { inviteLinkValue, LOCAL_ACCOUNT_PREFIX, type AppDb } from '@yacrag/db-app';
import { log, type Config } from '@yacrag/core';

/**
 * Accounts with e-mail address and password (`LOCAL_ACCOUNTS`). better-auth stores them, hashes the passwords and
 * keeps the sessions; it runs on the server only. None of its HTTP routes is reachable, and its sign-up is closed:
 * an account comes into being through `acceptInvite`, after the link in the mail proved the address.
 *
 * This is a second instance next to the one in `oidc.ts`, which has no database.
 */
export interface LocalLogin {
  /** Checks address and password and starts a session; null for every failure. */
  signIn(email: string, password: string): Promise<LocalSession | null>;
  /** A new link token for an address; the one before stops working. */
  createInvite(email: string): Promise<string>;
  /** The address behind an open invitation token, without using it up. */
  inviteEmail(token: string): Promise<string | null>;
  /** Uses up the token and creates the account. `invalid`: unknown, used or expired; `exists`: address has one. */
  acceptInvite(token: string, input: { name: string; password: string }): Promise<'created' | 'invalid' | 'exists'>;
  /** A new token to set a new password; the one before stops working. */
  createReset(userId: string): Promise<string>;
  /** The address behind an open reset token, without using it up. */
  resetEmail(token: string): Promise<string | null>;
  /** Uses up the token, sets the password and ends every session. Returns the account, or null if invalid. */
  reset(token: string, password: string): Promise<string | null>;
  /** Changes the password with the current one; other sessions end. False: the current password is wrong. */
  changePassword(userId: string, current: string, next: string, keepSession?: string): Promise<boolean>;
}

export interface LocalSession {
  /** ID in `users`: `account:…`. */
  userId: string;
  name: string;
  email: string;
  sessionId: string;
}

export const INVITE_LINK_HOURS = 7 * 24;
export const RESET_LINK_HOURS = 1;

const token = () => randomBytes(32).toString('base64url');
const inHours = (h: number) => new Date(Date.now() + h * 3600_000);
const inviteKey = (t: string) => `invite:${t}`;
/** The prefix better-auth looks up in its `resetPassword`. */
const resetKey = (t: string) => `reset-password:${t}`;

const timestamps = { createdAt: 'created_at', updatedAt: 'updated_at' };

/** Table and column names of migration `0020_local_accounts`; exported for the test that compares both. */
export function localAuthOptions(c: Config, db: AppDb) {
  return {
    appName: c.INSTANCE_NAME,
    baseURL: c.API_PUBLIC_URL,
    basePath: '/internal/local-accounts',
    secret: c.BETTER_AUTH_SECRET,
    database: db.sql.pool as unknown as NonNullable<BetterAuthOptions['database']>,
    user: { modelName: 'auth_users', fields: { emailVerified: 'email_verified', ...timestamps } },
    session: {
      modelName: 'auth_sessions',
      fields: {
        userId: 'user_id',
        expiresAt: 'expires_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        ...timestamps,
      },
      expiresIn: c.SESSION_HOURS * 3600,
    },
    account: {
      modelName: 'auth_accounts',
      fields: {
        userId: 'user_id',
        accountId: 'account_id',
        providerId: 'provider_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        ...timestamps,
      },
    },
    verification: {
      modelName: 'auth_verifications',
      fields: { expiresAt: 'expires_at', ...timestamps },
      // Only a hash of the token is stored.
      storeIdentifier: 'hashed' as const,
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: true,
      minPasswordLength: PASSWORD_MIN,
      maxPasswordLength: PASSWORD_MAX,
      revokeSessionsOnPasswordReset: true,
    },
    // The routes in front of this instance count attempts themselves (`apps/api/src/routes-accounts.ts`).
    rateLimit: { enabled: false },
    telemetry: { enabled: false },
    logger: {
      level: 'error' as const,
      log: (_level: string, message: string) =>
        log('error', 'auth.local_accounts', { message: String(message).slice(0, 300) }),
    },
  } satisfies BetterAuthOptions;
}

/** better-auth reports refused input as an `APIError` with a status; everything else is a real failure. */
const refused = (e: unknown) => {
  const status = (e as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500;
};

export function createLocalLogin(c: Config, db: AppDb): LocalLogin | null {
  if (!c.LOCAL_ACCOUNTS) return null;
  const auth = betterAuth(localAuthOptions(c, db));
  const context = async () => {
    const ctx = await auth.$context;
    return { password: ctx.password, store: ctx.internalAdapter };
  };
  const idOf = (userId: string) => userId.slice(LOCAL_ACCOUNT_PREFIX.length);
  /** Value of an open link, or null; expired ones are treated as missing. */
  const open = async (key: string) => {
    const v = await (await context()).store.findVerificationValue(key);
    return v && new Date(v.expiresAt) > new Date() ? v.value : null;
  };
  const invited = (value: string | null) => (value?.startsWith('invite:') ? value.slice('invite:'.length) : null);

  return {
    async signIn(email, password) {
      let res: { token: string; user: { id: string; name: string; email: string } };
      try {
        res = await auth.api.signInEmail({ body: { email, password } });
      } catch (e) {
        if (refused(e)) return null;
        throw e;
      }
      const found = await (await context()).store.findSession(res.token);
      if (!found) return null;
      return {
        userId: `${LOCAL_ACCOUNT_PREFIX}${res.user.id}`,
        name: res.user.name,
        email: res.user.email,
        sessionId: found.session.id,
      };
    },

    async createInvite(email) {
      const t = token();
      await db.localAccounts.dropInviteLinks(email);
      await (
        await context()
      ).store.createVerificationValue({
        identifier: inviteKey(t),
        value: inviteLinkValue(email),
        expiresAt: inHours(INVITE_LINK_HOURS),
      });
      return t;
    },

    inviteEmail: async (t) => invited(await open(inviteKey(t))),

    async acceptInvite(t, input) {
      const { store, password } = await context();
      const email = invited(await open(inviteKey(t)));
      if (!email) return 'invalid';
      const hash = await password.hash(input.password);
      // Atomic: of two requests with the same link only one gets the row.
      if (!(await store.consumeVerificationValue(inviteKey(t)))) return 'invalid';
      if (await db.localAccounts.idByEmail(email)) return 'exists';
      const user = await store.createUser(
        { email, name: input.name, emailVerified: true },
        { method: 'email-password' },
      );
      await store.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: hash });
      return 'created';
    },

    async createReset(userId) {
      const t = token();
      await db.localAccounts.dropResetLinks(userId);
      await (
        await context()
      ).store.createVerificationValue({
        identifier: resetKey(t),
        value: idOf(userId),
        expiresAt: inHours(RESET_LINK_HOURS),
      });
      return t;
    },

    async resetEmail(t) {
      const id = await open(resetKey(t));
      return id ? ((await (await context()).store.findUserById(id))?.email ?? null) : null;
    },

    async reset(t, password) {
      const id = await open(resetKey(t));
      if (!id) return null;
      try {
        await auth.api.resetPassword({ body: { newPassword: password, token: t } });
      } catch (e) {
        if (refused(e)) return null;
        throw e;
      }
      return `${LOCAL_ACCOUNT_PREFIX}${id}`;
    },

    async changePassword(userId, current, next, keepSession) {
      const { store, password } = await context();
      const credential = await store.findCredentialAccount(idOf(userId));
      if (!credential?.password) return false;
      if (!(await password.verify({ hash: credential.password, password: current }))) return false;
      await store.updatePassword(idOf(userId), await password.hash(next));
      await db.localAccounts.endSessions(userId, keepSession);
      await db.localAccounts.dropResetLinks(userId);
      return true;
    },
  };
}
