import type { Config } from '@yacrag/core';
import { log } from '@yacrag/core';
import type { IdpProvider } from './idp.ts';

/**
 * Reads a user's current IdP groups for the periodic group sync (FR-IAM-06), so a removal works without a new
 * login. Keycloak: Admin REST API with a service account. Shibboleth has no query API: removal applies from the
 * next login (FR-IAM-11).
 */
export interface GroupSource {
  /** Groups of one user (ID without provider prefix), or null if the user no longer exists in the IdP. */
  groupsOf(userId: string): Promise<string[] | null>;
}

export async function clientCredentials(
  tokenUrl: string,
  clientId: string,
  clientSecret: string,
  scope?: string,
): Promise<string> {
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  });
  if (scope) body.set('scope', scope);
  const res = await fetch(tokenUrl, { method: 'POST', body, signal: AbortSignal.timeout(30_000) });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!res.ok || !json.access_token)
    throw new Error(`Token für Gruppen-Sync fehlgeschlagen: ${json.error ?? res.status}`);
  return json.access_token;
}

export class KeycloakGroups implements GroupSource {
  private token: { v: string; until: number } | null = null;
  private readonly adminBase: string;
  constructor(
    private readonly issuer: string,
    private readonly clientId: string,
    private readonly clientSecret: string,
  ) {
    // https://host/realms/kb → https://host/admin/realms/kb
    this.adminBase = issuer.replace(/\/realms\//, '/admin/realms/').replace(/\/$/, '');
  }

  private async bearer() {
    if (this.token && this.token.until > Date.now()) return this.token.v;
    const v = await clientCredentials(
      `${this.issuer.replace(/\/$/, '')}/protocol/openid-connect/token`,
      this.clientId,
      this.clientSecret,
    );
    this.token = { v, until: Date.now() + 50_000 };
    return v;
  }

  async groupsOf(userId: string): Promise<string[] | null> {
    const res = await fetch(
      `${this.adminBase}/users/${encodeURIComponent(userId)}/groups?briefRepresentation=true&max=1000`,
      {
        headers: { Authorization: `Bearer ${await this.bearer()}` },
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Keycloak Admin API: HTTP ${res.status}`);
    const groups = (await res.json()) as { name: string; path: string }[];
    return groups.map((g) => g.name);
  }
}

/** Where the periodic group sync reads groups; null if the identity provider offers none or is not set up for it. */
export function createGroupSource(c: Config, idp: IdpProvider | null): GroupSource | null {
  try {
    return idp?.groups(c) ?? null;
  } catch (e) {
    log('error', 'groups.source_failed', { error: e as Error });
    return null;
  }
}
