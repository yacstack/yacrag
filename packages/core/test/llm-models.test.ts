import { describe, expect, it } from 'vitest';
import { isChatModel } from '@yacrag/shared';
import { listLlmModels, testConfig } from '../src/index.ts';

describe('listLlmModels', () => {
  const c = testConfig({
    LLM_PROVIDER: 'openai-compatible',
    LLM_BASE_URL: 'http://llm.test/v1/',
    LLM_API_KEY: 'k',
    LLM_MODEL: 'base',
  });

  it('reads the provider list with the key, sorted, always with LLM_MODEL', async () => {
    let seen: { url: string; auth: string | null } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      seen = { url, auth: new Headers(init.headers).get('authorization') };
      return Response.json({ data: [{ id: 'gpt-x' }, { id: 'claude-y' }, { id: 'text-embedding-3-small' }] });
    }) as unknown as typeof fetch;
    expect(await listLlmModels(c, fetcher)).toEqual(['base', 'claude-y', 'gpt-x', 'text-embedding-3-small']);
    expect(seen).toEqual({ url: 'http://llm.test/v1/models', auth: 'Bearer k' });
  });

  it('falls back to LLM_MODEL when the provider fails, and is empty without a provider', async () => {
    const failing = (async () => new Response('no', { status: 500 })) as unknown as typeof fetch;
    expect(await listLlmModels(c, failing)).toEqual(['base']);
    expect(await listLlmModels(testConfig(), failing)).toEqual([]);
  });
});

describe('isChatModel', () => {
  it('leaves out embedding, rerank, speech and image models', () => {
    expect(['gpt-4.1-mini', 'claude-sonnet', 'llama3.1:8b', 'mistral-large'].every(isChatModel)).toBe(true);
    expect(
      [
        'text-embedding-3-small',
        'nomic-embed-text',
        'bge-m3',
        'rerank-v3',
        'whisper-1',
        'tts-1',
        'dall-e-3',
        'gpt-image-1',
      ].some(isChatModel),
    ).toBe(false);
  });
});
