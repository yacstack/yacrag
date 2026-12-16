import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.ts';

/** The name of the instance: `INSTANCE_NAME` (default "Rag"), overridden by the super admin in the settings. */
let h: Harness;
let tenantAdmin: string;

beforeAll(async () => {
  h = await startHarness();
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'name-tenant-admins', workspaceId: null, workspaceRole: null, tenantRole: 'tenant_admin' },
  });
  tenantAdmin = await h.person('Nora', ['name-tenant-admins']);
}, 120_000);
afterAll(() => h?.close(), 60_000);

const shown = async () => (await h.json('GET', '/api/auth/config', { as: null })).instanceName;

describe('instance name', () => {
  it('is "Rag" by default', async () => {
    expect((await h.json('GET', '/api/admin/settings')).instanceName).toBeNull();
    expect(await shown()).toBe('Rag');
  });

  it('only the super admin changes it', async () => {
    const put = (as: string | undefined, instanceName: string | null) =>
      h.call('PUT', '/api/admin/settings', { ...(as ? { as } : {}), body: { instanceName } });
    expect((await put(tenantAdmin, 'Fremd')).status).toBe(403);
    expect(await shown()).toBe('Rag');

    expect((await put(undefined, '  Muster GmbH Wissen ')).status).toBe(200);
    expect(await shown()).toBe('Muster GmbH Wissen');
  });

  it('refuses empty and overlong names; null goes back to the default', async () => {
    expect((await h.call('PUT', '/api/admin/settings', { body: { instanceName: '' } })).status).toBe(422);
    expect((await h.call('PUT', '/api/admin/settings', { body: { instanceName: 'x'.repeat(101) } })).status).toBe(422);
    await h.json('PUT', '/api/admin/settings', { body: { instanceName: null } });
    expect(await shown()).toBe('Rag');
  });
});
