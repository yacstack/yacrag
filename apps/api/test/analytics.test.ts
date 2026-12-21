import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { form, startHarness, type Harness } from './harness.ts';
import { readUIStream } from './ui-stream.ts';

/**
 * Ratings of answers and the analytics of questions and answers: off by default, switched on for the instance and
 * per workspace or knowledge base, anonymous, with AI categories.
 */
let h: Harness;
let ws: string;
let other: string;
let member: string;
let wsAdmin: string;

/** Asks through `POST /api/chat` (UI message stream) and returns chat and answer IDs from `start` and `finish`. */
async function ask(message: string, as: string, workspaceId = ws) {
  const res = await h.call('POST', '/api/chat', { as, body: { message, workspaceId } });
  expect(res.status).toBe(200);
  const text = await res.text();
  const s = readUIStream(text);
  return { chatId: s.chatId, messageId: s.messageId };
}

beforeAll(async () => {
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Analyse' } })).id;
  other = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Andere' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'an-members', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'an-admins', workspaceId: ws, workspaceRole: 'admin', tenantRole: null },
  });
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'other-members', workspaceId: other, workspaceRole: 'member', tenantRole: null },
  });
  member = await h.person('Mara', ['an-members', 'other-members'], 'mara@example.org');
  wsAdmin = await h.person('Anton', ['an-admins']);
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

describe('switched off by default', () => {
  it('records nothing and refuses the analytics until it is switched on', async () => {
    await ask('Eine Frage vor dem Einschalten?', member);
    expect((await h.call('GET', '/api/admin/analytics')).status).toBe(409);
    await h.json('PUT', '/api/admin/settings', { body: { analyticsEnabled: true } });
    // On for the instance, but neither workspace nor knowledge base: still nothing counts.
    await ask('Noch eine Frage ohne Workspace-Schalter?', member);
    expect((await h.json('GET', '/api/admin/analytics')).total).toBe(0);
    // Only the workspace admins switch their workspace on.
    expect(
      (await h.call('PUT', `/api/admin/workspaces/${ws}`, { as: member, body: { name: 'Analyse', analytics: true } }))
        .status,
    ).toBe(403);
    await h.call('PUT', `/api/admin/workspaces/${ws}`, { as: wsAdmin, body: { name: 'Analyse', analytics: true } });
    expect((await h.json('GET', '/api/admin/workspaces')).find((w: { id: string }) => w.id === ws).analytics).toBe(
      true,
    );
  });
});
afterAll(() => h?.close(), 60_000);

describe('rating an answer', () => {
  let chat: { chatId: string; messageId: string };

  it('the person who asked rates it up or down, with a comment, and can take it back', async () => {
    chat = await ask('Wie beantrage ich Urlaub?', member);
    const url = `/api/chats/${chat.chatId}/messages/${chat.messageId}/feedback`;
    expect((await h.call('PUT', url, { as: member, body: { rating: 'down', comment: 'Link fehlt' } })).status).toBe(
      204,
    );
    const detail = await h.json('GET', `/api/chats/${chat.chatId}`, { as: member });
    expect(detail.messages.at(-1).feedback).toEqual({ rating: 'down', comment: 'Link fehlt' });
    expect((await h.call('PUT', url, { as: member, body: { rating: null } })).status).toBe(204);
    expect((await h.json('GET', `/api/chats/${chat.chatId}`, { as: member })).messages.at(-1).feedback).toBeNull();
    expect((await h.call('PUT', url, { as: member, body: { rating: 'up' } })).status).toBe(204);
  });

  it('nobody else, and only answers', async () => {
    const url = `/api/chats/${chat.chatId}/messages/${chat.messageId}/feedback`;
    expect((await h.call('PUT', url, { as: wsAdmin, body: { rating: 'down' } })).status).toBe(404);
    const detail = await h.json('GET', `/api/chats/${chat.chatId}`, { as: member });
    const question = detail.messages.find((m: { role: string }) => m.role === 'user').id;
    expect(
      (
        await h.call('PUT', `/api/chats/${chat.chatId}/messages/${question}/feedback`, {
          as: member,
          body: { rating: 'up' },
        })
      ).status,
    ).toBe(404);
    expect((await h.call('PUT', url, { as: member, body: { rating: 'meh' } })).status).toBe(422);
  });
});

describe('analytics', () => {
  beforeAll(async () => {
    await ask('Wer kocht heute in der Kantine?', member);
    // The other workspace counts only through its knowledge base, and only when it is chosen in the chat.
    const kb = await h.json('POST', '/api/admin/kbs', {
      body: { workspaceId: other, name: 'Parken', sourceIds: [`upload-${other}`], analytics: true },
    });
    await ask('Gibt es Parkplätze?', member, other);
    const res = await h.call('POST', '/api/chat', {
      as: member,
      body: { message: 'Wo parke ich?', workspaceId: other, filters: { kbIds: [kb.id] } },
    });
    await res.text();
  });

  it('shows questions and answers without who asked', async () => {
    const r = await h.json('GET', `/api/admin/analytics?workspaceId=${ws}`, { as: wsAdmin });
    expect(r.items.map((a: { question: string }) => a.question)).toEqual([
      'Wer kocht heute in der Kantine?',
      'Wie beantrage ich Urlaub?',
    ]);
    expect(r.summary).toMatchObject({ answers: 2, up: 1, down: 0, notFound: 1, uncategorized: 2 });
    const body = JSON.stringify(r);
    for (const who of ['Mara', 'mara@example.org', 'keycloak:mara']) expect(body).not.toContain(who);
  });

  it('workspace admins see their workspaces only, members nothing, tenant admins everything', async () => {
    expect((await h.call('GET', `/api/admin/analytics?workspaceId=${other}`, { as: wsAdmin })).status).toBe(403);
    expect((await h.json('GET', '/api/admin/analytics', { as: wsAdmin })).total).toBe(2);
    expect((await h.call('GET', '/api/admin/analytics', { as: member })).status).toBe(403);
    const all = await h.json('GET', '/api/admin/analytics');
    expect(all.items.map((a: { question: string }) => a.question)).toEqual([
      'Wo parke ich?',
      'Wer kocht heute in der Kantine?',
      'Wie beantrage ich Urlaub?',
    ]);
  });

  it('filters by rating, unanswered questions and text', async () => {
    const get = (q: string) => h.json('GET', `/api/admin/analytics?workspaceId=${ws}&${q}`, { as: wsAdmin });
    expect((await get('rating=up')).items.map((a: { question: string }) => a.question)).toEqual([
      'Wie beantrage ich Urlaub?',
    ]);
    expect((await get('rating=none')).total).toBe(1);
    expect((await get('notFound=true')).items[0]).toMatchObject({
      question: 'Wer kocht heute in der Kantine?',
      notFound: true,
    });
    expect((await get('q=kantine')).total).toBe(1);
  });

  it('without a language model nothing is categorized', async () => {
    expect(await h.json('POST', '/api/admin/analytics/categorize', { as: wsAdmin, body: {} })).toMatchObject({
      available: false,
    });
  });

  it('the language model sorts the questions into the categories of the settings', async () => {
    await h.json('PUT', '/api/admin/settings', { body: { analyticsCategories: ['Personal', 'Kantine', 'Sonstiges'] } });
    const llm = h.rt.llm;
    // A stand-in model: "Urlaub" → Personal, "Kantine" → Kantine, anything else unanswered (→ Sonstiges).
    Object.assign(h.rt, {
      llm: {
        available: true,
        generate: async ({ prompt }: { prompt: string }) =>
          prompt
            .split('\n')
            .map((l) => /^(\d+): (.*)$/.exec(l)!)
            .map(([, n, q]) => (/urlaub/i.test(q!) ? `${n}: Personal` : /kantine/i.test(q!) ? `${n}: Kantine` : ''))
            .join('\n'),
        answer: llm.answer.bind(llm),
      },
    });
    try {
      expect(await h.json('POST', '/api/admin/analytics/categorize', { body: {} })).toMatchObject({
        available: true,
        categorized: 3,
        remaining: 0,
      });
      const r = await h.json('GET', `/api/admin/analytics?workspaceId=${ws}`, { as: wsAdmin });
      expect(r.summary.categories).toEqual([
        { name: 'Kantine', count: 1 },
        { name: 'Personal', count: 1 },
      ]);
      expect(
        (await h.json('GET', `/api/admin/analytics?workspaceId=${ws}&category=Personal`, { as: wsAdmin })).items[0]
          .category,
      ).toBe('Personal');
      expect((await h.json('GET', '/api/admin/analytics?category=Sonstiges')).total).toBe(1);
      expect((await h.json('GET', '/api/admin/analytics?category=Sonstiges')).items[0].question).toBe('Wo parke ich?');
    } finally {
      Object.assign(h.rt, { llm });
    }
  });
});
