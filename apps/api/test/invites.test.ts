import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.ts';

let h: Harness;
let ws: string;
beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Team' } })).id;
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('invitations', () => {
  let inviteId: string;

  it('store the address; without Keycloak provisioning no account is created', async () => {
    const r = await h.json('POST', `/api/admin/workspaces/${ws}/invites`, {
      body: { email: 'Neu@Example.org', role: 'member' },
    });
    expect(r).toMatchObject({ account: 'unmanaged', mailSent: false, invite: { email: 'neu@example.org' } });
    inviteId = r.invite.id;
  });

  it('can be sent again while nobody signed in with them', async () => {
    const r = await h.json('POST', `/api/admin/workspaces/${ws}/invites/${inviteId}/resend`);
    expect(r).toMatchObject({ account: 'unmanaged', mailSent: false });
  });

  it('resend: unknown invitation 404, other workspace 404, non-admins 403', async () => {
    const other = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Anderes' } })).id;
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await h.call('POST', `/api/admin/workspaces/${ws}/invites/${unknown}/resend`)).status).toBe(404);
    expect((await h.call('POST', `/api/admin/workspaces/${other}/invites/${inviteId}/resend`)).status).toBe(404);
    await h.json('POST', '/api/admin/mappings', {
      body: { idpGroup: 'team', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
    });
    const member = await h.person('Member', ['team']);
    expect(
      (await h.call('POST', `/api/admin/workspaces/${ws}/invites/${inviteId}/resend`, { as: member })).status,
    ).toBe(403);
  });

  it('grants access once the person signs in with the verified address; then no resend', async () => {
    const invitee = await h.person('Neu', [], 'neu@example.org');
    expect((await h.json('GET', '/api/me', { as: invitee })).workspaces.map((w: { id: string }) => w.id)).toEqual([ws]);
    expect((await h.call('POST', `/api/admin/workspaces/${ws}/invites/${inviteId}/resend`)).status).toBe(400);
  });

  it('a revoked invitation removes the access it gave', async () => {
    expect((await h.call('DELETE', `/api/admin/workspaces/${ws}/invites/${inviteId}`)).status).toBe(204);
    const invitee = await h.person('Neu', [], 'neu@example.org');
    expect((await h.json('GET', '/api/me', { as: invitee })).workspaces).toEqual([]);
  });
});
