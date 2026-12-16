import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from './api';
import { getLocale, setLocale } from './i18n';

describe('api client language', () => {
  const before = getLocale();
  afterEach(() => {
    vi.unstubAllGlobals();
    setLocale(before);
  });

  it('sends the UI language as Accept-Language and keeps the API message', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      seen.push(new Headers(init.headers).get('accept-language') ?? '');
      return new Response(JSON.stringify({ error: 'not_found', message: 'Page not found' }), { status: 404 });
    });
    setLocale('en');
    const err = await api('/api/wiki/pages/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('not_found');
    expect((err as ApiError).message).toBe('Page not found');
    setLocale('de');
    await api('/api/wiki/pages/x').catch(() => undefined);
    expect(seen).toEqual(['en', 'de']);
  });
});
