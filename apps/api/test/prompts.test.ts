import { PROMPT_DEFAULTS } from '@yacrag/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.ts';

/** Prompts of the instance (Einstellungen → Prompts): pre-filled with the defaults, edited by tenant admins. */
let h: Harness;

beforeAll(async () => {
  h = await startHarness();
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('prompts', () => {
  it('start with the defaults', async () => {
    expect((await h.json('GET', '/api/admin/settings')).prompts).toEqual(PROMPT_DEFAULTS);
  });

  it('keep the other prompts on a partial change; empty means the default again', async () => {
    const next = await h.json('PUT', '/api/admin/settings', { body: { prompts: { summary: 'Ein Satz.' } } });
    expect(next.prompts).toEqual({ ...PROMPT_DEFAULTS, summary: 'Ein Satz.' });
    await h.json('PUT', '/api/admin/settings', { body: { prompts: { research: 'Kurz.' } } });
    expect((await h.json('GET', '/api/admin/settings')).prompts).toEqual({
      ...PROMPT_DEFAULTS,
      summary: 'Ein Satz.',
      research: 'Kurz.',
    });
    await h.json('PUT', '/api/admin/settings', {
      body: { prompts: { summary: '  ', research: PROMPT_DEFAULTS.research } },
    });
    expect((await h.json('GET', '/api/admin/settings')).prompts).toEqual(PROMPT_DEFAULTS);
  });

  it('refuses unknown prompts', async () => {
    expect((await h.call('PUT', '/api/admin/settings', { body: { prompts: { summary: 1 } } })).status).toBe(422);
  });
});
