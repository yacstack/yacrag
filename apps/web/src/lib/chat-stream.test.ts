import { describe, expect, it, vi } from 'vitest';

const body = vi.hoisted(() => ({ parts: [] as string[] }));
vi.mock('./api', () => ({
  apiFetch: async () =>
    new Response(
      new ReadableStream({
        start(c) {
          for (const p of body.parts) c.enqueue(new TextEncoder().encode(p));
          c.close();
        },
      }),
    ),
}));

const { streamChat } = await import('./chat-stream');

const sse = (chunk: unknown) => `data: ${JSON.stringify(chunk)}\n\n`;

describe('chat stream (AI SDK UI message stream)', () => {
  it('turns the chunks into chat events, also when a chunk is split across reads', async () => {
    const citation = { n: 1, documentId: 'd', title: 'Urlaub', snippet: '', uri: '', sourceType: 'upload' };
    const text = [
      sse({ type: 'start', messageMetadata: { chatId: 'c1' } }),
      sse({ type: 'data-citations', id: 'citations', data: [] }),
      sse({ type: 'tool-input-available', toolCallId: 'search-1', toolName: 'search', input: { query: 'Urlaub' } }),
      sse({ type: 'tool-output-available', toolCallId: 'search-1', output: { hits: [1] } }),
      sse({ type: 'data-citations', id: 'citations', data: [citation] }),
      sse({ type: 'text-start', id: 'answer' }),
      sse({ type: 'text-delta', id: 'answer', delta: 'Im ' }),
      sse({ type: 'text-delta', id: 'answer', delta: 'Portal [1].' }),
      sse({ type: 'text-end', id: 'answer' }),
      sse({ type: 'finish', finishReason: 'stop', messageMetadata: { chatId: 'c1', messageId: 'm1' } }),
      'data: [DONE]\n\n',
    ].join('');
    body.parts = [text.slice(0, 37), text.slice(37, 300), text.slice(300)];
    const events = [];
    for await (const ev of streamChat({ message: 'Urlaub?' } as never)) events.push(ev);
    expect(events).toEqual([
      { type: 'start', chatId: 'c1' },
      { type: 'citations', citations: [] },
      { type: 'search', query: 'Urlaub' },
      { type: 'citations', citations: [citation] },
      { type: 'delta', text: 'Im ' },
      { type: 'delta', text: 'Portal [1].' },
      { type: 'done', messageId: 'm1' },
    ]);
  });

  it('passes errors on', async () => {
    body.parts = [
      sse({ type: 'start', messageMetadata: { chatId: 'c1' } }),
      sse({ type: 'error', errorText: 'kaputt' }),
      'data: [DONE]\n\n',
    ];
    const events = [];
    for await (const ev of streamChat({ message: 'x' } as never)) events.push(ev);
    expect(events.at(-1)).toEqual({ type: 'error', message: 'kaputt' });
  });
});
