import {
  applyLocalLogin,
  createLocalLogin,
  type AccountOutcome,
  type LocalLogin,
  type LocalSession,
} from '@yacrag/auth';
import { log, type Mail } from '@yacrag/core';
import { PASSWORD_MAX, PASSWORD_MIN, type ApiLocale, type ResetLinkResult } from '@yacrag/shared';
import { ServiceError, badRequest, notFound } from './errors.ts';
import { accountMail, resetMail } from './mail-texts.ts';
import type { Runtime } from './runtime.ts';

/** Long enough for the length rule, but tried first by everyone who guesses. Compared in lower case, letters and digits only. */
const COMMON_PASSWORDS = [
  'password',
  'passwort',
  'kennwort',
  'qwertyuiop',
  'qwertzuiop',
  'asdfghjkl',
  'letmein',
  'welcome',
  'willkommen',
  'iloveyou',
  'administrator',
  'changeme',
  'yacrag',
  '123456789',
  '1234567890',
  '0123456789',
  '987654321',
];

/** Throws if the password breaks a rule: length, too few different characters, a common one, the own address. */
export function checkPassword(password: string, email: string) {
  if (password.length < PASSWORD_MIN) throw badRequest(`Das Passwort braucht mindestens ${PASSWORD_MIN} Zeichen`);
  if (password.length > PASSWORD_MAX) throw badRequest(`Das Passwort darf höchstens ${PASSWORD_MAX} Zeichen haben`);
  const lower = password.toLowerCase();
  const local = email.toLowerCase().split('@')[0]!;
  if (lower === email.toLowerCase() || (local.length >= 4 && lower.replaceAll(local, '').length < 6))
    throw badRequest('Das Passwort darf nicht aus der E-Mail-Adresse bestehen');
  const plain = lower.replace(/[^\p{L}\p{N}]/gu, '');
  const rest = COMMON_PASSWORDS.reduce((s, word) => s.replaceAll(word, ''), plain);
  // What is left once the common words are gone has to be more than a year or a few digits.
  if (new Set(password).size < 5 || (rest !== plain && rest.length < 6))
    throw badRequest('Dieses Passwort ist zu leicht zu erraten');
}

export interface LocalInviteOutcome extends AccountOutcome {
  /** Only when no mail went out; the caller passes it on to super admins only. */
  link: string | null;
}

/**
 * Accounts with e-mail address and password (`LOCAL_ACCOUNTS`): invitation, registration, sign-in, passwords. The
 * link in a mail proves that the address belongs to the person, so links go to that address, or to a super admin when
 * there is no mail server – never to a workspace admin, who could otherwise take over any address.
 */
export class LocalAccountService {
  readonly login: LocalLogin | null;
  private readonly background = new Set<Promise<void>>();

  constructor(
    private readonly rt: Runtime,
    private readonly instanceName: () => Promise<string>,
  ) {
    this.login = createLocalLogin(rt.c, rt.app);
  }

  get enabled() {
    return Boolean(this.login);
  }

  /** People may register themselves: domains are allowed and mails can be sent. */
  get signupEnabled() {
    return this.enabled && this.rt.mailer.available && this.rt.c.SIGNUP_EMAIL_DOMAINS.length > 0;
  }

  private on(): LocalLogin {
    if (!this.login) throw notFound('Lokale Konten sind nicht eingeschaltet');
    return this.login;
  }

  private link(page: 'invite' | 'reset', token: string) {
    // After `#`: browsers do not send that part, so it ends up in no server log and no referrer.
    return `${this.rt.c.PUBLIC_URL.replace(/\/$/, '')}/${page}#${token}`;
  }

  private async deliver(mail: Mail): Promise<{ mailSent: boolean; message: string | null }> {
    if (!this.rt.mailer.available) return { mailSent: false, message: null };
    try {
      await this.rt.mailer.send(mail);
      return { mailSent: true, message: null };
    } catch (e) {
      // Without addresses: a server that quotes the refused mail must not bring the link into the log.
      const message = (e as Error).message.replace(/\S*(https?:|#)\S*/g, '…').slice(0, 200);
      log('warn', 'mail.failed', { message });
      return { mailSent: false, message };
    }
  }

  /* ----------------------------------------------------------- Invitations ---- */

  /** Sends an address the link to set up its account; an address that has one already gets no mail. */
  async invite(email: string, opts: { locale: ApiLocale; invitedBy: string | null }): Promise<LocalInviteOutcome> {
    const login = this.on();
    await this.refuseLocked(email);
    if (await this.rt.app.localAccounts.idByEmail(email))
      return { account: 'existing', mailSent: false, message: null, link: null };
    const link = this.link('invite', await login.createInvite(email));
    const instance = await this.instanceName();
    const sent = await this.deliver(accountMail({ to: email, instance, link, ...opts }));
    return { account: 'created', ...sent, link: sent.mailSent ? null : link };
  }

  /** A lock is for the person: while an account with the address is locked, the address gets no other one. */
  async refuseLocked(email: string): Promise<void> {
    if (await this.rt.app.users.addressLocked(email, { verifiedOnly: false }))
      throw badRequest('Zu dieser Adresse gibt es ein gesperrtes Konto');
  }

  /** The open link of an address goes once nothing invites it any more. */
  async withdraw(email: string): Promise<void> {
    if (!(await this.rt.app.grants.anyFor(email))) await this.rt.app.localAccounts.dropInviteLinks(email);
  }

  /** The address a link is for, so the page can show it; does not use the link up. */
  async linkEmail(kind: 'invite' | 'reset', token: string): Promise<string> {
    const login = this.on();
    const email = kind === 'invite' ? await login.inviteEmail(token) : await login.resetEmail(token);
    if (!email) throw this.linkInvalid();
    return email;
  }

  private linkInvalid() {
    return new ServiceError(400, 'link_invalid', 'Der Link ist abgelaufen oder wurde schon benutzt');
  }

  /** Sets name and password from an invitation or registration and signs the person in. */
  async accept(input: { token: string; name: string; password: string }): Promise<LocalSession> {
    const login = this.on();
    const email = await this.linkEmail('invite', input.token);
    if (await this.rt.app.users.addressLocked(email, { verifiedOnly: false })) throw this.linkInvalid();
    checkPassword(input.password, email);
    const res = await login.acceptInvite(input.token, input);
    if (res === 'invalid') throw this.linkInvalid();
    if (res === 'exists')
      throw new ServiceError(
        409,
        'account_exists',
        'Für diese Adresse gibt es schon ein Konto. Bitte melden Sie sich an',
      );
    const session = await this.signIn(email, input.password);
    if (!session) throw new ServiceError(503, 'unavailable', 'Das Konto wurde angelegt. Bitte melden Sie sich an');
    return session;
  }

  /* --------------------------------------------------------------- Sign-in ---- */

  /** Address and password → session, with the rights of the address applied. Null for every failure, also a lock. */
  async signIn(email: string, password: string): Promise<LocalSession | null> {
    const session = await this.on().signIn(email.trim().toLowerCase(), password);
    if (!session) return null;
    if ((await this.rt.app.users.get(session.userId))?.disabled) {
      await this.rt.app.localAccounts.endSession(session.sessionId);
      return null;
    }
    await applyLocalLogin(this.rt.app, session);
    return session;
  }

  /* ---------------------------------------------- Registration and passwords ---- */

  /**
   * Work that must not change how long the answer takes, else the duration tells whether an address has an account.
   * Failures are logged; the person can ask again.
   */
  private later(work: () => Promise<void>) {
    const p: Promise<void> = new Promise<void>((resolve) => setImmediate(resolve))
      .then(work)
      .catch((e: unknown) => log('error', 'accounts.background_failed', { error: e as Error }))
      .finally(() => this.background.delete(p));
    this.background.add(p);
  }

  /** Waits for mails that are still being sent (tests, shutdown). */
  async idle() {
    while (this.background.size) await Promise.all(this.background);
  }

  /**
   * Registration: sends the same link as an invitation if the domain is allowed. An address with an account gets the
   * mail for a new password instead. The caller learns none of that.
   */
  requestAccount(email: string, locale: ApiLocale) {
    if (!this.signupEnabled) throw notFound('Selbstregistrierung ist nicht eingeschaltet');
    const domain = email.split('@').pop()!;
    if (!this.rt.c.SIGNUP_EMAIL_DOMAINS.includes(domain)) return;
    this.later(async () => {
      const existing = await this.rt.app.localAccounts.idByEmail(email);
      if (existing) return this.sendReset(existing, locale);
      if (await this.rt.app.users.addressLocked(email, { verifiedOnly: false })) return;
      const out = await this.invite(email, { locale, invitedBy: null });
      await this.rt.app.audit.add({
        actor: 'system',
        actorType: 'system',
        action: 'account.signup',
        target: null,
        details: { email, mailSent: out.mailSent },
      });
    });
  }

  /** "Forgot password": sends a link if the address has an account that is not locked. The answer never tells. */
  requestReset(email: string, locale: ApiLocale) {
    this.on();
    if (!this.rt.mailer.available) throw notFound('Es ist kein Mailserver eingerichtet');
    this.later(async () => {
      const id = await this.rt.app.localAccounts.idByEmail(email);
      if (id) await this.sendReset(id, locale);
    });
  }

  private async sendReset(userId: string, locale: ApiLocale): Promise<void> {
    const { mailSent } = await this.resetFor(userId, locale).catch(() => ({ mailSent: false }));
    await this.rt.app.audit.add({
      actor: 'system',
      actorType: 'system',
      action: 'account.reset_requested',
      target: userId,
      details: { mailSent },
    });
  }

  /** A new reset link for an account, by mail to its address; `link` only when no mail went out. */
  async resetFor(userId: string, locale: ApiLocale): Promise<ResetLinkResult> {
    const login = this.on();
    const user = await this.rt.app.users.get(userId);
    if (!user?.email || user.method !== 'password') throw notFound('Konto nicht gefunden');
    if (user.disabled) throw badRequest('Das Konto ist gesperrt');
    const link = this.link('reset', await login.createReset(userId));
    const instance = await this.instanceName();
    const sent = await this.deliver(resetMail({ to: user.email, instance, link, locale }));
    return { ...sent, link: sent.mailSent ? null : link };
  }

  /** Sets a new password with a link; every session of the account ends. */
  async reset(token: string, password: string): Promise<void> {
    const login = this.on();
    checkPassword(password, await this.linkEmail('reset', token));
    const userId = await login.reset(token, password);
    if (!userId) throw this.linkInvalid();
    await this.rt.app.audit.add({
      actor: userId,
      actorType: 'user',
      action: 'account.password_reset',
      target: userId,
      details: {},
    });
  }

  /** Changes the own password; the session it is changed in stays, all others end. False: current one is wrong. */
  async changePassword(userId: string, input: { current: string; password: string }, sessionId?: string) {
    const login = this.on();
    const user = await this.rt.app.users.get(userId);
    if (!user?.email || user.method !== 'password')
      throw badRequest('Das Passwort dieses Kontos wird nicht in yacRag verwaltet');
    checkPassword(input.password, user.email);
    if (!(await login.changePassword(userId, input.current, input.password, sessionId))) return false;
    await this.rt.app.audit.add({
      actor: userId,
      actorType: 'user',
      action: 'account.password_change',
      target: userId,
      details: {},
    });
    return true;
  }
}
