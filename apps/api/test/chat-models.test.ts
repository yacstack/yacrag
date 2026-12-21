import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatTurn, LlmProvider, SearchTool } from '@yacrag/core';
import { form, startHarness, type Harness } from './harness.ts';
import { readUIStream } from './ui-stream.ts';

/**
 * Choosing the language model in the chat: the admin releases models and sets the default, a chat remembers the
 * model it was last asked with, every answer records the model that wrote it.
 */
let h: Harness;
let ws: string;
let member: string;

/** A stand-in model: searches with the question, then answers with its own name, without citing. */
const fake = (model: string): LlmProvider => ({
  model,
  available: true,
  generate: async ({ prompt }) => prompt,
  async *answer({ messages, search }: { messages: ChatTurn[]; search: SearchTool }) {
    const query = messages.at(-1)!.content;
    await search.run(query);
    yield { type: 'searched' as const, query };
    yield { type: 'text' as const, text: `Antwort von ${model}` };
  },
});

/** A stand-in model that runs the given searches in turn and then writes `text`. */
const scripted = (queries: string[], text: string): LlmProvider => ({
  model: 'scripted',
  available: true,
  generate: async ({ prompt }) => prompt,
  async *answer({ search }: { search: SearchTool }) {
    for (const query of queries) {
      await search.run(query);
      yield { type: 'searched' as const, query };
    }
    yield { type: 'text' as const, text };
  },
});

async function ask(body: Record<string, unknown>, status = 200) {
  const res = await h.call('POST', '/api/chat', { as: member, body: { workspaceId: ws, ...body } });
  expect(res.status).toBe(status);
  const text = await res.text();
  if (status !== 200) return { error: JSON.parse(text).error as string };
  expect(res.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1');
  const s = readUIStream(text);
  expect(s.terminated).toBe(true);
  return { chatId: s.chatId, answer: s.text, metas: s.citations.map((citations) => ({ citations })), stream: s };
}

beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Modelle' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'mo-members', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
  member = await h.person('Mia', ['mo-members']);
  const name = 'urlaub.txt';
  await h.call('PUT', `/api/uploads/${ws}/${name}`, {
    raw: {
      data: form(
        name,
        Buffer.from('Urlaubsantrag: Den Urlaub beantragst du im Personalportal unter Abwesenheiten.'),
        'text/plain',
      ),
    },
  });
  await h.jobs.ingest({ connectorId: `upload-${ws}`, externalId: name, op: 'upsert' });
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('chat models', () => {
  it('offers no model without a language model', async () => {
    expect(await h.json('GET', '/api/chat/models', { as: member })).toEqual({
      available: false,
      default: null,
      models: [],
    });
    expect(await h.json('GET', '/api/admin/llm-models')).toMatchObject({ provider: 'none', models: [] });
    expect((await h.call('GET', '/api/admin/llm-models', { as: member })).status).toBe(403);
  });

  it('uses the default, the chosen model, then the chat’s model; refuses models not released', async () => {
    const { llm, llmFor } = h.rt;
    Object.assign(h.rt, { llm: fake(h.rt.c.LLM_MODEL), llmFor: (m: string) => fake(m) });
    try {
      expect(await h.json('GET', '/api/chat/models', { as: member })).toEqual({
        available: true,
        default: h.rt.c.LLM_MODEL,
        models: [h.rt.c.LLM_MODEL],
      });
      // Only tenant admins release models.
      expect((await h.call('PUT', '/api/admin/settings', { as: member, body: { chatModels: ['m-b'] } })).status).toBe(
        403,
      );
      await h.json('PUT', '/api/admin/settings', { body: { chatModels: ['m-b'], defaultChatModel: 'm-a' } });
      expect((await h.json('GET', '/api/chat/models', { as: member })).models).toEqual(['m-a', 'm-b']);

      const first = await ask({ message: 'Wie beantrage ich Urlaub?' });
      expect(first.answer).toContain('Antwort von m-a');
      const second = await ask({ chatId: first.chatId, message: 'Wo beantrage ich den Urlaub?', model: 'm-b' });
      expect(second.answer).toContain('Antwort von m-b');
      // Without a model the chat keeps the one it was last asked with.
      const third = await ask({ chatId: first.chatId, message: 'Urlaub im Personalportal?' });
      expect(third.answer).toContain('Antwort von m-b');

      const chat = await h.json('GET', `/api/chats/${first.chatId}`, { as: member });
      expect(chat.model).toBe('m-b');
      expect(
        chat.messages.filter((m: { role: string }) => m.role === 'assistant').map((m: { model: string }) => m.model),
      ).toEqual(['m-a', 'm-b', 'm-b']);

      expect(await ask({ message: 'Urlaub?', model: 'nicht-freigegeben' }, 422)).toEqual({
        error: 'model_unavailable',
      });

      // null = every chat model of the provider again (here none besides the default: LLM_PROVIDER=none in tests).
      await h.json('PUT', '/api/admin/settings', { body: { chatModels: null } });
      expect((await h.json('GET', '/api/admin/settings')).chatModels).toBeNull();
      expect((await h.json('GET', '/api/chat/models', { as: member })).models).toEqual(['m-a']);
    } finally {
      Object.assign(h.rt, { llm, llmFor });
    }
  });

  it('keeps every hit of the search tool as a source, also when the answer cites none', async () => {
    const { llm, llmFor } = h.rt;
    Object.assign(h.rt, { llm: scripted(['Urlaub Personalportal'], 'Im Personalportal.'), llmFor: () => h.rt.llm });
    try {
      const r = await ask({ message: 'Wo beantrage ich Urlaub?' });
      expect(r.answer).toContain('Im Personalportal.');
      // `start` carries the chat; the sources start empty and grow after the search, which comes as a tool call.
      expect(r.metas[0]!.citations).toEqual([]);
      expect(r.metas.at(-1)!.citations.length).toBeGreaterThan(0);
      expect(r.stream.searches).toEqual(['Urlaub Personalportal']);
      const types = r.stream.chunks.map((c) => c.type);
      expect(types[0]).toBe('start');
      expect(types.slice(-3)).toEqual(['text-delta', 'text-end', 'finish']);
      expect(types.indexOf('tool-output-available')).toBeGreaterThan(types.indexOf('tool-input-available'));
      expect(r.stream.messageId).toMatch(/^[0-9a-f-]{36}$/);
      const chat = await h.json('GET', `/api/chats/${r.chatId}`, { as: member });
      const answer = chat.messages.at(-1);
      expect(answer.content).toBe('Im Personalportal.');
      expect(answer.citations[0]).toMatchObject({ n: 1, title: expect.any(String) });
    } finally {
      Object.assign(h.rt, { llm, llmFor });
    }
  });

  it('numbers the sources across searches, so a retry after an empty search works', async () => {
    const { llm, llmFor } = h.rt;
    Object.assign(h.rt, {
      llm: scripted(['Qwxzv', 'Urlaub Personalportal', 'Urlaub Personalportal'], 'Siehe [1].'),
      llmFor: () => h.rt.llm,
    });
    try {
      const r = await ask({ message: 'Urlab?' });
      const chat = await h.json('GET', `/api/chats/${r.chatId}`, { as: member });
      const cites = chat.messages.at(-1).citations as { n: number; documentId: string }[];
      expect(cites.length).toBeGreaterThan(0);
      // The same chunk found twice keeps its number.
      expect(cites.map((c) => c.n)).toEqual(cites.map((_, i) => i + 1));
    } finally {
      Object.assign(h.rt, { llm, llmFor });
    }
  });

  it('answers with the fixed text when no search finds anything, whatever the model wrote', async () => {
    const { llm, llmFor } = h.rt;
    Object.assign(h.rt, { llm: scripted(['Qwxzv'], 'Erfunden.'), llmFor: () => h.rt.llm });
    try {
      const r = await ask({ message: 'Qwxzv?' });
      expect(r.answer).not.toContain('Erfunden.');
      const chat = await h.json('GET', `/api/chats/${r.chatId}`, { as: member });
      expect(chat.messages.at(-1)).toMatchObject({
        content: expect.stringContaining('nichts gefunden'),
        citations: [],
      });
    } finally {
      Object.assign(h.rt, { llm, llmFor });
    }
  });

  it('keeps source numbers for the whole chat and gives later questions the earlier searches as tool results', async () => {
    const { llm, llmFor } = h.rt;
    const seen: ChatTurn[][] = [];
    const recording = (queries: string[], text: string): LlmProvider => ({
      ...scripted(queries, text),
      async *answer(o: { messages: ChatTurn[]; search: SearchTool }) {
        seen.push(o.messages);
        yield* scripted(queries, text).answer(o as never);
      },
    });
    try {
      Object.assign(h.rt, { llm: recording(['Urlaub Personalportal'], 'Im Portal [1].'), llmFor: () => h.rt.llm });
      const first = await ask({ message: 'Wo beantrage ich Urlaub?' });
      Object.assign(h.rt, {
        llm: recording(['Urlaub Personalportal', 'Qwxzv'], 'Wie gesagt [1].'),
        llmFor: () => h.rt.llm,
      });
      await ask({ chatId: first.chatId, message: 'Und nochmal?' });
      const chat = await h.json('GET', `/api/chats/${first.chatId}`, { as: member });
      const [a1, a2] = chat.messages.filter((m: { role: string }) => m.role === 'assistant');
      // The same chunk keeps its number in the second answer.
      expect(a2.citations[0].n).toBe(a1.citations[0].n);
      expect(a1.citations[0].chunkId).toEqual(expect.any(String));
      expect(a2.searches.map((x: { query: string }) => x.query)).toEqual(['Urlaub Personalportal', 'Qwxzv']);
      expect(a2.searches[1].hits).toEqual([]);
      // The second question saw the first search as tool call and result.
      const replay = seen[1]!.find((t) => t.role === 'assistant')!;
      expect(replay.searches![0]).toMatchObject({
        query: 'Urlaub Personalportal',
        result: expect.stringContaining('[1]'),
      });
    } finally {
      Object.assign(h.rt, { llm, llmFor });
    }
  });
});
