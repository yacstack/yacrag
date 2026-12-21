import { microsoftEntraId } from 'better-auth/plugins/generic-oauth';
import { clientCredentials, type GroupSource, type IdpProvider } from '@yacrag/auth';

const LOGIN = 'https://login.microsoftonline.com';

/** Direct sign-in with Microsoft Entra ID (`AUTH_PROVIDER=entra`). */
export const entraIdp: IdpProvider = {
  id: 'entra',
  oauth: (c, scopes) =>
    microsoftEntraId({
      clientId: c.AUTH_CLIENT_ID!,
      clientSecret: c.AUTH_CLIENT_SECRET!,
      tenantId: c.AUTH_TENANT_ID!,
      scopes,
      pkce: true,
    }),
  // `xms_edov` is an optional claim (domain owner verified); without it Entra addresses receive no e-mail grants.
  identify: (claims) => ({
    id: claims.oid,
    emailVerified: claims.xms_edov === true,
    groupsOverage: Boolean(
      claims._claim_names && typeof claims._claim_names === 'object' && 'groups' in claims._claim_names,
    ),
  }),
  issuer: (c) => `${LOGIN}/${c.AUTH_TENANT_ID}/v2.0`,
  jwksUrl: (c) => `${LOGIN}/${c.AUTH_TENANT_ID}/discovery/v2.0/keys`,
  logoutEndpoint: (c) => `${LOGIN}/${encodeURIComponent(c.AUTH_TENANT_ID!)}/oauth2/v2.0/logout`,
  groups: (c) =>
    c.AUTH_TENANT_ID
      ? new EntraGroups(
          c.AUTH_TENANT_ID,
          c.AUTH_SYNC_CLIENT_ID ?? c.AUTH_CLIENT_ID!,
          c.AUTH_SYNC_CLIENT_SECRET ?? c.AUTH_CLIENT_SECRET!,
        )
      : null,
};

/** Groups through Graph `transitiveMemberOf`: covers nested groups and more groups than fit into the token. */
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
