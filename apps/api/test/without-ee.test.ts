import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testConfig } from '@yacrag/core';
import { NO_EXTENSIONS, createRuntime, loadExtensions } from '@yacrag/services';
import { startHarness, type Harness } from './harness.ts';

/** The core alone, without the `ee/` folder: SharePoint cannot be created or synced, existing sources stay. */
let h: Harness;
let ws: string;
const source = {
  name: 'SharePoint',
  type: 'sharepoint' as const,
  config: { tenantId: 't1', site: 'contoso.sharepoint.com:/sites/hr', auth: 'application', drives: [], push: true },
  secrets: { clientId: 'c', clientSecret: 's' },
  confirmReadableByAll: true as const,
  scheduleMinutes: 5,
};

beforeAll(async () => {
  h = await startHarness({ ext: NO_EXTENSIONS });
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Core' } })).id;
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('a build without ee/', () => {
  it('names SharePoint as missing and refuses to create or test it', async () => {
    expect((await h.json('GET', '/api/admin/settings')).sourceTypesMissing).toEqual(['sharepoint']);
    const body = { ...source, workspaceIds: [ws] };
    const res = await h.call('POST', '/api/admin/connectors', { body });
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain('ee_required');
  });

  it('keeps an existing SharePoint source and its documents, but never syncs it', async () => {
    const { confirmReadableByAll: _c, secrets: _s, ...rest } = source;
    const c = await h.rt.app.connectors.create(
      { ...rest, workspaceIds: [ws], scheduleCron: null, paused: false } as never,
      null,
    );
    await h.jobs.syncTick();
    expect(await h.jobs.sync({ connectorId: c.id, trigger: 'schedule', full: true })).toEqual({
      skipped: 'type not available',
    });
    expect((await h.rt.state.lastStarts()).has(c.id)).toBe(false);
    expect(await h.jobs.push({})).toEqual({ sources: 0 });
    expect((await h.call('POST', `/api/admin/connectors/${c.id}/sync`, { body: {} })).status).toBe(422);
    expect((await h.call('GET', `/api/admin/connectors/${c.id}`)).status).toBe(200);
    expect((await h.call('DELETE', `/api/admin/connectors/${c.id}`)).status).toBe(202);
  });

  it('does not start with AUTH_PROVIDER=entra', async () => {
    const c = testConfig({
      AUTH_PROVIDER: 'entra',
      AUTH_TENANT_ID: 't',
      AUTH_CLIENT_ID: 'c',
      AUTH_CLIENT_SECRET: 's',
    });
    await expect(createRuntime(c)).rejects.toThrow('AUTH_PROVIDER=entra is not available in this build');
  });

  it('takes only a missing folder for a build without ee/, not a broken one', async () => {
    const fail = (message: string) => () =>
      Promise.reject(Object.assign(new Error(message), { code: 'ERR_MODULE_NOT_FOUND' }));
    expect(
      await loadExtensions(fail("Cannot find module '/app/ee/src/index.ts' imported from /app/apps/api/src/ee.ts")),
    ).toBe(NO_EXTENSIONS);
    await expect(
      loadExtensions(fail("Cannot find module '/app/ee/src/entra.ts' imported from /app/ee/src/index.ts")),
    ).rejects.toThrow('entra.ts');
    await expect(
      loadExtensions(fail("Cannot find package 'better-auth' imported from /app/ee/src/index.ts")),
    ).rejects.toThrow('better-auth');
  });
});
