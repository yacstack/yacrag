import type { Config } from '@yacrag/core';
import { clientCredentials } from './groups.ts';

/** What happened to the IdP account of an invited address. */
export interface AccountOutcome {
  account: 'existing' | 'created' | 'failed';
  mailSent: boolean;
  message: string | null;
}

/** Creates IdP accounts for invited addresses, so an invitation works for people without an account. */
export interface AccountProvisioner {
  invite(email: string): Promise<AccountOutcome>;
  /**
   * Sends the invitation mail again while the account is not set up yet (open steps such as setting the password).
   * A finished account gets no mail: that would make the person reset a working password. No account yet: it is
   * created as on the first invitation.
   */
  resend(email: string): Promise<AccountOutcome>;
}

/** Actions a new account has to complete from the invitation mail: confirm the address, set a password. */
const INVITE_ACTIONS = ['VERIFY_EMAIL', 'UPDATE_PASSWORD'];
const INVITE_LIFESPAN_SECONDS = 7 * 24 * 3600;

/**
 * Keycloak Admin REST API with the service account of the group sync client, which needs the realm-management
 * role `manage-users` for this. A new account gets Keycloak's "execute actions" mail; the link leads back to the
 * platform after the password is set. Existing accounts are left alone.
 */
export class KeycloakAccounts implements AccountProvisioner {
  private token: { v: string; until: number } | null = null;
  private readonly adminBase: string;
  constructor(
    private readonly issuer: string,
    private readonly syncClientId: string,
    private readonly syncClientSecret: string,
    private readonly loginClientId: string,
    private readonly redirectUri: string,
  ) {
    this.adminBase = issuer.replace(/\/realms\//, '/admin/realms/').replace(/\/$/, '');
  }

  private async call(path: string, init: RequestInit = {}) {
    if (!this.token || this.token.until <= Date.now()) {
      const v = await clientCredentials(
        `${this.issuer.replace(/\/$/, '')}/protocol/openid-connect/token`,
        this.syncClientId,
        this.syncClientSecret,
      );
      this.token = { v, until: Date.now() + 50_000 };
    }
    return fetch(`${this.adminBase}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${this.token.v}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(30_000),
    });
  }

  private async findByEmail(email: string): Promise<string | null> {
    const res = await this.call(`/users?email=${encodeURIComponent(email)}&exact=true&briefRepresentation=true`);
    if (!res.ok)
      throw new Error(
        `Keycloak: Konto suchen fehlgeschlagen (HTTP ${res.status}${res.status === 403 ? ', Rolle manage-users fehlt' : ''})`,
      );
    const users = (await res.json()) as { id: string; email?: string }[];
    return users.find((u) => u.email?.toLowerCase() === email)?.id ?? null;
  }

  async invite(email: string): Promise<AccountOutcome> {
    try {
      if (await this.findByEmail(email)) return { account: 'existing', mailSent: false, message: null };
      const created = await this.call('/users', {
        method: 'POST',
        body: JSON.stringify({
          username: email,
          email,
          enabled: true,
          emailVerified: false,
          requiredActions: INVITE_ACTIONS,
        }),
      });
      // 409: created in between, or the address is someone's username.
      if (created.status === 409) return { account: 'existing', mailSent: false, message: null };
      if (!created.ok)
        throw new Error(
          `Keycloak: Konto anlegen fehlgeschlagen (HTTP ${created.status}${created.status === 403 ? ', Rolle manage-users fehlt' : ''})`,
        );
      const id = created.headers.get('location')?.split('/').pop() ?? (await this.findByEmail(email));
      if (!id) throw new Error('Keycloak: angelegtes Konto nicht gefunden');
      return { account: 'created', ...(await this.sendActions(id, INVITE_ACTIONS)) };
    } catch (e) {
      return { account: 'failed', mailSent: false, message: (e as Error).message };
    }
  }

  async resend(email: string): Promise<AccountOutcome> {
    try {
      const id = await this.findByEmail(email);
      if (!id) return await this.invite(email);
      const res = await this.call(`/users/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(`Keycloak: Konto lesen fehlgeschlagen (HTTP ${res.status})`);
      const open = ((await res.json()) as { requiredActions?: string[] }).requiredActions ?? [];
      if (!open.length) return { account: 'existing', mailSent: false, message: null };
      return { account: 'created', ...(await this.sendActions(id, open)) };
    } catch (e) {
      return { account: 'failed', mailSent: false, message: (e as Error).message };
    }
  }

  /** Keycloak's "execute actions" mail; its link leads back to the platform once the steps are done. */
  private async sendActions(id: string, actions: string[]): Promise<{ mailSent: boolean; message: string | null }> {
    const q = new URLSearchParams({
      client_id: this.loginClientId,
      redirect_uri: this.redirectUri,
      lifespan: String(INVITE_LIFESPAN_SECONDS),
    });
    const mail = await this.call(`/users/${encodeURIComponent(id)}/execute-actions-email?${q}`, {
      method: 'PUT',
      body: JSON.stringify(actions),
    });
    if (mail.ok) return { mailSent: true, message: null };
    const detail = (await mail.text().catch(() => '')).slice(0, 200);
    // Only the cause: the UI words the sentence around it.
    return { mailSent: false, message: `HTTP ${mail.status}${detail ? `: ${detail}` : ''}` };
  }
}

/** Keycloak with a sync client can create accounts; otherwise invitations only grant access (`unmanaged`). */
export function createAccountProvisioner(c: Config): AccountProvisioner | null {
  if (
    !c.INVITE_CREATE_ACCOUNTS ||
    c.AUTH_PROVIDER !== 'keycloak' ||
    !c.AUTH_ISSUER ||
    !c.AUTH_SYNC_CLIENT_ID ||
    !c.AUTH_SYNC_CLIENT_SECRET ||
    !c.AUTH_CLIENT_ID
  )
    return null;
  return new KeycloakAccounts(
    c.AUTH_ISSUER,
    c.AUTH_SYNC_CLIENT_ID,
    c.AUTH_SYNC_CLIENT_SECRET,
    c.AUTH_CLIENT_ID,
    c.PUBLIC_URL,
  );
}
