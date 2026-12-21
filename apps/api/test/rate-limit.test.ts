import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.ts';

/** Searches and chat answers per person and minute (`RATE_LIMIT_*_PER_MINUTE`, defaults 60 and 20). */
let h: Harness;
let member: string;
let other: string;
let ws: string;

beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Limits' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'limit-members', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
  member = await h.person('Lena', ['limit-members']);
  other = await h.person('Lukas', ['limit-members']);
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('rate limit', () => {
  it('answers 429 with Retry-After after the searches of one minute, for that person only', async () => {
    const limit = h.rt.c.RATE_LIMIT_SEARCH_PER_MINUTE;
    for (let i = 0; i < limit; i++)
      expect((await h.call('POST', '/api/search', { as: member, body: { query: `frage ${i}` } })).status).toBe(200);
    const res = await h.call('POST', '/api/search', { as: member, body: { query: 'eine zu viel' } });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({ error: 'rate_limited' });
    expect((await h.call('POST', '/api/search', { as: other, body: { query: 'andere Person' } })).status).toBe(200);
  });

  it('limits chat answers apart from searches', async () => {
    const limit = h.rt.c.RATE_LIMIT_CHAT_PER_MINUTE;
    const ask = () => h.call('POST', '/api/chat', { as: other, body: { message: 'Hallo', workspaceId: ws } });
    for (let i = 0; i < limit; i++) {
      const r = await ask();
      if (r.status !== 200) throw new Error(await r.text());
    }
    const res = await ask();
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBeTruthy();
  });
});
