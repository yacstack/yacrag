import { createOidcLogin, identityOf } from '@yacrag/auth';
import { testConfig } from '@yacrag/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntraGroups, entraIdp } from '../src/entra.ts';

const config = (env: Record<string, string> = {}) =>
  testConfig({
    AUTH_PROVIDER: 'entra',
    AUTH_TENANT_ID: '11111111-2222-4333-8444-555555555555',
    AUTH_CLIENT_ID: 'web',
    AUTH_CLIENT_SECRET: 's',
    ...env,
  });

afterEach(() => vi.unstubAllGlobals());

describe('Entra ID', () => {
  it('uses the object ID, never the address or the pairwise subject', () => {
    expect(
      identityOf({ sub: 'pairwise', oid: 'o-1', _claim_names: { groups: 'src1' } }, entraIdp, 'groups'),
    ).toMatchObject({ id: 'entra:o-1', groupsOverage: true });
    expect(identityOf({ oid: 'o-1', groups: ['g1'] }, entraIdp, 'groups')).toMatchObject({
      groups: ['g1'],
      groupsOverage: false,
    });
    expect(identityOf({ sub: 'pairwise', email: 'a@example.com' }, entraIdp, 'groups')).toBeNull();
  });

  it('trusts an address only with xms_edov, not with email_verified', () => {
    const verified = (claims: Record<string, unknown>) =>
      identityOf({ oid: 'o', email: 'a@example.com', ...claims }, entraIdp, 'groups')?.emailVerified;
    expect(verified({})).toBe(false);
    expect(verified({ email_verified: true })).toBe(false);
    expect(verified({ xms_edov: true })).toBe(true);
  });

  it('knows issuer, signing keys and logout address of the tenant', () => {
    const c = config();
    expect(entraIdp.issuer(c)).toBe('https://login.microsoftonline.com/11111111-2222-4333-8444-555555555555/v2.0');
    expect(entraIdp.jwksUrl(c)).toBe(
      'https://login.microsoftonline.com/11111111-2222-4333-8444-555555555555/discovery/v2.0/keys',
    );
    const url = new URL(createOidcLogin(c, {} as never, entraIdp)!.logoutUrl(null, 'https://kb.example/login'));
    expect(url.origin + url.pathname).toBe(
      'https://login.microsoftonline.com/11111111-2222-4333-8444-555555555555/oauth2/v2.0/logout',
    );
    expect(url.searchParams.get('client_id')).toBe('web');
  });

  it('reads the groups of a person through Graph', async () => {
    expect(entraIdp.groups(config())).toBeInstanceOf(EntraGroups);
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL) => {
      urls.push(String(input));
      return String(input).includes('login.microsoftonline.com')
        ? Response.json({ access_token: 'at', expires_in: 3600 })
        : Response.json({ value: [{ id: 'g1', displayName: 'Sales' }] });
    });
    const groups = await entraIdp.groups(config())!.groupsOf('o-1');
    expect(groups).toEqual(['g1', 'Sales']); // a mapping may name either
    expect(urls.some((u) => u.includes('/users/o-1/transitiveMemberOf'))).toBe(true);
  });
});
