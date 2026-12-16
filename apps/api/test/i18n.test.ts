import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatTurn, LlmProvider, SearchTool } from '@yacrag/core';
import { NOT_FOUND_ANSWERS } from '@yacrag/services';
import { startHarness, type Harness } from './harness.ts';
import { readUIStream } from './ui-stream.ts';

/**
 * Language follow-ups of the UI i18n: error messages by `Accept-Language`, the
 * answer language of the chat from the preferences, labels of document types per language.
 */
let h: Harness;
let ws: string;
let member: string;

/** A stand-in model that records the system prompt, searches once and answers with a fixed text. */
const systems: string[] = [];
const recording: LlmProvider = {
  model: 'rec',
  available: true,
  generate: async ({ prompt }) => prompt,
  async *answer({ system, messages, search }: { system: string; messages: ChatTurn[]; search: SearchTool }) {
    systems.push(system);
    const query = messages.at(-1)!.content;
    await search.run(query);
    yield { type: 'searched' as const, query };
    yield { type: 'text' as const, text: 'Antwort' };
  },
};

async function ask(message: string, headers: Record<string, string> = {}) {
  const res = await h.call('POST', '/api/chat', { as: member, body: { workspaceId: ws, message }, headers });
  expect(res.status).toBe(200);
  return readUIStream(await res.text());
}

beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Sprachen' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'lang-members', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
  member = await h.person('Lena', ['lang-members']);
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('error messages by Accept-Language', () => {
  const missing = '/api/wiki/pages/00000000-0000-4000-8000-000000000000';

  it('stays German without the header, or with German or another language', async () => {
    for (const headers of [{}, { 'accept-language': 'de-DE,de;q=0.9' }, { 'accept-language': 'fr-FR' }]) {
      const res = await h.call('GET', missing, { headers });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'not_found', message: 'Seite nicht gefunden' });
      expect(res.headers.get('content-language')).toBe('de');
    }
  });

  it('answers in English when asked, with the same code', async () => {
    const res = await h.call('GET', missing, { headers: { 'accept-language': 'en-US,en;q=0.9,de;q=0.8' } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found', message: 'Page not found' });
    expect(res.headers.get('content-language')).toBe('en');
    expect(res.headers.get('vary')).toMatch(/accept-language/i);
  });

  it('covers 401, 403, unknown paths and messages with names', async () => {
    const en = { 'accept-language': 'en' };
    expect(await (await h.call('GET', '/api/me', { as: null, headers: en })).json()).toEqual({
      error: 'unauthorized',
      message: 'Not signed in',
    });
    expect(await (await h.call('GET', '/api/nothing-here', { headers: en })).json()).toEqual({
      error: 'not_found',
      message: 'Unknown path',
    });
    const csrf = await h.call('PUT', '/api/me/preferences', { as: member, body: {}, noCsrf: true, headers: en });
    expect(await csrf.json()).toEqual({ error: 'csrf', message: 'Header X-KB-Request missing' });
    // Zod messages pass through unchanged.
    const invalid = await h.call('PUT', '/api/me/preferences', { as: member, body: [], headers: en });
    expect((await invalid.json()).error).toBe('invalid');
  });
});

describe('answer language of the chat', () => {
  it('follows the preference, and the UI language for questions without a language', async () => {
    const { llm, llmFor } = h.rt;
    Object.assign(h.rt, { llm: recording, llmFor: () => recording });
    try {
      systems.length = 0;
      // auto (nothing stored): the question's language, the UI language from Accept-Language as fallback.
      const auto = await ask('VPN?', { 'accept-language': 'en' });
      expect(systems.at(-1)).toContain('in der Sprache der Frage');
      expect(systems.at(-1)).toContain('antworte auf Englisch');
      // Nothing found: the fixed answer in the fallback language.
      expect(auto.text).toBe(NOT_FOUND_ANSWERS.en);

      await h.json('PUT', '/api/me/preferences', { as: member, body: { answerLanguage: 'de', uiLanguage: 'en' } });
      const de = await ask('How do I request my holidays in the staff portal?');
      expect(systems.at(-1)).toContain('Antworte immer auf Deutsch');
      expect(de.text).toBe(NOT_FOUND_ANSWERS.de);

      await h.json('PUT', '/api/me/preferences', { as: member, body: { answerLanguage: 'auto', uiLanguage: 'en' } });
      // Without Accept-Language the stored UI language is the fallback.
      await ask('VPN?');
      expect(systems.at(-1)).toContain('antworte auf Englisch');

      // A message with a name, before the stream starts.
      const model = await h.call('POST', '/api/chat', {
        as: member,
        body: { workspaceId: ws, message: 'x', model: 'nope' },
        headers: { 'accept-language': 'en' },
      });
      expect(model.status).toBe(422);
      expect(await model.json()).toEqual({
        error: 'model_unavailable',
        message: 'The model “nope” is not released for the chat',
      });
    } finally {
      Object.assign(h.rt, { llm, llmFor });
    }
  });
});

describe('chat stream errors', () => {
  it('come in the language of Accept-Language', async () => {
    const failing: LlmProvider = {
      ...recording,
      // eslint-disable-next-line require-yield
      async *answer() {
        throw new Error('boom');
      },
    };
    const { llm, llmFor } = h.rt;
    Object.assign(h.rt, { llm: failing, llmFor: () => failing });
    try {
      expect((await ask('Wie beantrage ich Urlaub?', { 'accept-language': 'en' })).error).toBe('Answer failed: boom');
      expect((await ask('Wie beantrage ich Urlaub?')).error).toBe('Antwort fehlgeschlagen: boom');
    } finally {
      Object.assign(h.rt, { llm, llmFor });
    }
  });
});

describe('document type labels', () => {
  it('come with English defaults and are saved as a whole by tenant admins', async () => {
    const s = await h.json('GET', '/api/admin/settings', { as: member });
    expect(s.documentTypeLabels.Richtlinie).toEqual({ en: 'Policy' });

    const labels = { Richtlinie: { en: 'Guideline' }, Handbuch: { de: 'Handbuch', en: 'Manual' } };
    const saved = await h.json('PUT', '/api/admin/settings', {
      body: { documentTypes: ['Richtlinie', 'Handbuch'], documentTypeLabels: labels },
    });
    expect(saved.documentTypeLabels).toEqual(labels);
    expect((await h.json('GET', '/api/admin/settings', { as: member })).documentTypeLabels).toEqual(labels);

    expect((await h.call('PUT', '/api/admin/settings', { as: member, body: { documentTypeLabels: {} } })).status).toBe(
      403,
    );
    const bad = await h.call('PUT', '/api/admin/settings', { body: { documentTypeLabels: { Vertrag: 'Contract' } } });
    expect(bad.status).toBe(422);
  });
});
