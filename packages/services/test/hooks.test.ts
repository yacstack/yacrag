import { describe, expect, it } from 'vitest';
import { sha256 } from '@yacrag/core';
import { HookService, newWebhookToken, sourceHookUrl } from '../src/hooks.ts';
import type { Runtime } from '../src/runtime.ts';

/** Just enough runtime for the hook service: connectors, push state and a queue that records jobs. */
function fakeRuntime(connectors: Record<string, unknown>[], push: Record<string, unknown> = {}) {
  const sent: { name: string; data: unknown; opts: unknown }[] = [];
  const rt = {
    app: { connectors: { get: async (id: string) => connectors.find((c) => c.id === id) ?? null } },
    state: { pushState: async (id: string) => push[id] ?? null },
    jobs: {
      send: async (name: string, data: unknown, opts: unknown) => {
        sent.push({ name, data, opts });
        return 'job';
      },
    },
  } as unknown as Runtime;
  return { rt, sent };
}

describe('source webhooks', () => {
  const { token, hash } = newWebhookToken();
  const src = { id: 's3-1', type: 's3', config: {}, paused: false, webhookHash: hash };

  it('makes a long random token and keeps only its SHA-256', () => {
    expect(token).toMatch(/^kbwh_[A-Za-z0-9_-]{43}$/);
    expect(hash).toBe(sha256(token));
    expect(sourceHookUrl('https://kb.example.de/', 's3-1')).toBe('https://kb.example.de/api/hooks/sources/s3-1');
  });

  it('queues one sync per source for a valid token', async () => {
    const { rt, sent } = fakeRuntime([src]);
    expect(await new HookService(rt).source('s3-1', token)).toEqual({ queued: true });
    expect(sent).toEqual([
      { name: 'sync', data: { connectorId: 's3-1', trigger: 'webhook' }, opts: { singletonKey: 's3-1' } },
    ]);
  });

  it('refuses a wrong token, an unknown source and a source without webhook alike', async () => {
    const { rt, sent } = fakeRuntime([src, { ...src, id: 'plain', webhookHash: null }]);
    const hooks = new HookService(rt);
    for (const [id, t] of [
      ['s3-1', 'kbwh_wrong'],
      ['nope', token],
      ['plain', token],
      ['s3-1', null],
    ] as const) {
      await expect(hooks.source(id, t)).rejects.toMatchObject({ status: 401 });
    }
    expect(sent).toEqual([]);
  });

  it('does not sync a paused source', async () => {
    const { rt, sent } = fakeRuntime([{ ...src, paused: true }]);
    expect(await new HookService(rt).source('s3-1', token)).toEqual({ queued: false });
    expect(sent).toEqual([]);
  });
});

describe('Graph change notifications', () => {
  const sp = { id: 'sp1', type: 'sharepoint', config: { push: true }, paused: false, webhookHash: null };
  const push = {
    sp1: {
      subscriptions: [
        { id: 'sub1', resource: '/drives/d1/root', clientState: 'cs-secret', expiresAt: '2027-01-01T00:00:00Z' },
      ],
    },
  };

  it('syncs once for valid notifications and drops forged ones', async () => {
    const { rt, sent } = fakeRuntime([sp], push);
    const n = await new HookService(rt).graph('sp1', [
      { subscriptionId: 'sub1', clientState: 'cs-secret' },
      { subscriptionId: 'sub1', clientState: 'guess' },
      { subscriptionId: 'other', clientState: 'cs-secret' },
    ]);
    expect(n).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it('queues nothing when no notification is valid', async () => {
    const { rt, sent } = fakeRuntime([sp], push);
    expect(await new HookService(rt).graph('sp1', [{ subscriptionId: 'sub1', clientState: 'nope' }])).toBe(0);
    expect(sent).toEqual([]);
  });

  it('answers only for SharePoint sources with push', async () => {
    const { rt } = fakeRuntime([sp, { ...sp, id: 'sp2', config: {} }]);
    const hooks = new HookService(rt);
    expect(await hooks.graphEnabled('sp1')).toBe(true);
    expect(await hooks.graphEnabled('sp2')).toBe(false);
    await expect(hooks.graph('sp2', [])).rejects.toMatchObject({ status: 404 });
  });
});
