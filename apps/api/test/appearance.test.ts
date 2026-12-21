import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.ts';

/** The look of the instance: primary and link colours per theme, font and corners; tenant admins change it. */
let h: Harness;
let member: string;

beforeAll(async () => {
  h = await startHarness();
  const ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Aussehen' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'look-members', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
  member = await h.person('Lea', ['look-members']);
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('appearance', () => {
  it('is the built-in look by default and readable by everyone', async () => {
    expect((await h.json('GET', '/api/admin/settings', { as: member })).appearance).toEqual({
      accentLight: null,
      accentDark: null,
      linkLight: null,
      linkDark: null,
      font: 'standard',
      corners: 'rounded',
    });
  });

  it('tenant admins set colours, font and corners; missing fields fall back to the built-in values', async () => {
    const next = await h.json('PUT', '/api/admin/settings', {
      body: {
        appearance: {
          accentLight: '#4b5e68',
          accentDark: '#80ba24',
          linkLight: '#9a132e',
          font: 'open-sans',
          corners: 'square',
        },
      },
    });
    expect(next.appearance).toEqual({
      accentLight: '#4b5e68',
      accentDark: '#80ba24',
      linkLight: '#9a132e',
      linkDark: null,
      font: 'open-sans',
      corners: 'square',
    });
    expect((await h.json('GET', '/api/admin/settings', { as: member })).appearance.corners).toBe('square');
  });

  it('refuses other values and other people', async () => {
    expect((await h.call('PUT', '/api/admin/settings', { body: { appearance: { font: 'Comic Sans' } } })).status).toBe(
      422,
    );
    expect((await h.call('PUT', '/api/admin/settings', { body: { appearance: { accentLight: 'red' } } })).status).toBe(
      422,
    );
    expect(
      (await h.call('PUT', '/api/admin/settings', { as: member, body: { appearance: { corners: 'rounded' } } })).status,
    ).toBe(403);
  });
});
