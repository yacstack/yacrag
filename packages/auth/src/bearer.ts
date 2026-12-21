import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { Config } from '@yacrag/core';
import type { AppDb } from '@yacrag/db-app';
import type { IdpProvider } from './idp.ts';
import { identityOf } from './oidc.ts';
import type { Principal } from './principal.ts';
import { principalOfSession } from './principal.ts';

/**
 * Access tokens of the tenant's IdP for MCP and REST (FR-MCP-03, FR-WIK-08). The token only identifies the user;
 * rights come from the synchronised memberships (FR-IAM-07). Unknown users (never logged in) get nothing.
 */
export class BearerVerifier {
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
  readonly issuer: string;
  readonly audience: string[];

  constructor(
    private readonly c: Config,
    private readonly db: AppDb,
    private readonly idp: IdpProvider | null,
  ) {
    this.issuer = idp?.issuer(c) ?? '';
    // Only tokens meant for this platform: the client ID (Keycloak audience mapper), the app URI, or our URLs.
    // Not `account`: every Keycloak client in the realm gets that one.
    this.audience = [c.AUTH_CLIENT_ID ?? '', `api://${c.AUTH_CLIENT_ID}`, c.MCP_PUBLIC_URL, c.API_PUBLIC_URL].filter(
      Boolean,
    );
  }

  private keys(idp: IdpProvider) {
    this.jwks ??= createRemoteJWKSet(new URL(idp.jwksUrl(this.c)));
    return this.jwks;
  }

  async verify(token: string): Promise<JWTPayload | null> {
    if (!this.idp) return null;
    try {
      const { payload } = await jwtVerify(token, this.keys(this.idp), {
        issuer: this.issuer,
        audience: this.audience,
        clockTolerance: 30,
      });
      return payload;
    } catch {
      return null;
    }
  }

  async principal(token: string): Promise<Principal | null> {
    const payload = await this.verify(token);
    if (!payload || !this.idp) return null;
    const identity = identityOf(payload as Record<string, unknown>, this.idp, this.c.AUTH_GROUPS_CLAIM);
    if (!identity) return null;
    const p = await principalOfSession(this.db, {
      uid: identity.id,
      name: identity.name,
      method: 'oidc',
      exp: Date.now() + 60_000,
    });
    return p ? { ...p, actorType: 'mcp_client' } : null;
  }
}
