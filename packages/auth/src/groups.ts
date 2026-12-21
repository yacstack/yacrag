import type { Config } from '@yacrag/core';
import { log } from '@yacrag/core';

/**
 * Reads a user's current IdP groups for the periodic group sync (FR-IAM-06), so a removal works without a new
 * login. Keycloak: Admin REST API with a service account. Entra: Graph `transitiveMemberOf` (covers nested groups
 * and the token overage). Shibboleth has no query API: removal applies from the next login (FR-IAM-11).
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

export class EntraGroups implements GroupSource {
  private token: { v: string; until: number } | null = null;
  constructor(
    private readonly tenantId: string,
    private readonly clientId: string,
    private readonly clientSecret: string,
  ) {}

  private async bearer() {
    if (this.token && this.token.until > Date.now()) return this.token.v;
    const v = await clientCredentials(
      `https://login.microsoftonline.com/${this.tenantId}/oauth2/v2.0/token`,
      this.clientId,
      this.clientSecret,
      'https://graph.microsoft.com/.default',
    );
    this.token = { v, until: Date.now() + 50 * 60_000 };
    return v;
  }

  async groupsOf(userId: string): Promise<string[] | null> {
    const out: string[] = [];
    let url: string | undefined =
      `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(userId)}/transitiveMemberOf/microsoft.graph.group?$select=id,displayName&$top=999`;
    while (url) {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${await this.bearer()}` },
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 404) return null;
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') ?? 5) * 1000));
        continue;
      }
      if (!res.ok) throw new Error(`Graph: HTTP ${res.status}`);
      const page = (await res.json()) as { value: { id: string; displayName: string }[]; '@odata.nextLink'?: string };
      // Mapping may name a group by object ID (stable) or display name.
      for (const g of page.value) out.push(g.id, g.displayName);
      url = page['@odata.nextLink'];
    }
    return out;
  }
}

export function createGroupSource(c: Config): GroupSource | null {
  try {
    if (c.AUTH_PROVIDER === 'keycloak' && c.AUTH_ISSUER && c.AUTH_SYNC_CLIENT_ID && c.AUTH_SYNC_CLIENT_SECRET)
      return new KeycloakGroups(c.AUTH_ISSUER, c.AUTH_SYNC_CLIENT_ID, c.AUTH_SYNC_CLIENT_SECRET);
    if (c.AUTH_PROVIDER === 'entra' && c.AUTH_TENANT_ID)
      return new EntraGroups(
        c.AUTH_TENANT_ID,
        c.AUTH_SYNC_CLIENT_ID ?? c.AUTH_CLIENT_ID!,
        c.AUTH_SYNC_CLIENT_SECRET ?? c.AUTH_CLIENT_SECRET!,
      );
  } catch (e) {
    log('error', 'groups.source_failed', { error: e as Error });
  }
  return null;
}
