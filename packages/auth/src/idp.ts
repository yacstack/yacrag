import { keycloak, type GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';
import type { Config } from '@yacrag/core';
import { KeycloakGroups, type GroupSource } from './groups.ts';

/**
 * What sign-in, bearer tokens and group sync need to know about an identity provider. Keycloak is built in; others
 * come from outside the core (`Extensions` of the runtime).
 */
export interface IdpProvider {
  /** Value of `AUTH_PROVIDER` and prefix of the user IDs. */
  id: string;
  /** Client for the OIDC round trip (better-auth's generic OAuth plugin). */
  oauth(c: Config, scopes: string[]): GenericOAuthConfig;
  /** Reads the claims that differ between providers. `id` must be stable, never the address (FR-IAM-10). */
  identify(claims: Record<string, unknown>): {
    id: unknown;
    /** The provider vouches for the address in `email`. */
    emailVerified: boolean;
    /** More groups than fit into the token; they are read through `groups` then. */
    groupsOverage: boolean;
  };
  /** Issuer and signing keys of access tokens. */
  issuer(c: Config): string;
  jwksUrl(c: Config): string;
  /** End of the session at the provider (RP-initiated logout). */
  logoutEndpoint(c: Config): string;
  /** Current groups of a user for the periodic sync; null if not set up. */
  groups(c: Config): GroupSource | null;
}

const issuerOf = (c: Config) => (c.AUTH_ISSUER ?? '').replace(/\/$/, '');
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);

export const keycloakIdp: IdpProvider = {
  id: 'keycloak',
  oauth: (c, scopes) =>
    keycloak({
      clientId: c.AUTH_CLIENT_ID!,
      clientSecret: c.AUTH_CLIENT_SECRET!,
      issuer: c.AUTH_ISSUER!,
      scopes,
      pkce: true,
    }),
  identify: (claims) => ({
    id:
      text(claims['subject-id']) ??
      text(claims['pairwise-id']) ??
      text(claims.sub) ??
      text(claims.eduPersonPrincipalName),
    emailVerified: claims.email_verified === true,
    groupsOverage: false,
  }),
  issuer: issuerOf,
  jwksUrl: (c) => `${issuerOf(c)}/protocol/openid-connect/certs`,
  logoutEndpoint: (c) => `${issuerOf(c)}/protocol/openid-connect/logout`,
  groups: (c) =>
    c.AUTH_ISSUER && c.AUTH_SYNC_CLIENT_ID && c.AUTH_SYNC_CLIENT_SECRET
      ? new KeycloakGroups(c.AUTH_ISSUER, c.AUTH_SYNC_CLIENT_ID, c.AUTH_SYNC_CLIENT_SECRET)
      : null,
};

/** The provider chosen with `AUTH_PROVIDER`; null for `none`. Throws if this build does not have it. */
export function resolveIdp(c: Config, extra: IdpProvider[] = []): IdpProvider | null {
  if (c.AUTH_PROVIDER === 'none') return null;
  const idp = [keycloakIdp, ...extra].find((x) => x.id === c.AUTH_PROVIDER);
  if (!idp)
    throw new Error(`AUTH_PROVIDER=${c.AUTH_PROVIDER} is not available in this build (it comes from the ee/ folder)`);
  return idp;
}
