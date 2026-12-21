import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { describe, expect, it } from 'vitest';
import type { Principal } from '@yacrag/auth';
import type { TaskRow, TaskStatus } from '@yacrag/db-rag';
import { NO_EXTENSIONS, type Runtime } from '@yacrag/services';
import { STANDARD_SKILL_NAMES, type TenantSkill } from '@yacrag/shared';
import { SEARCH_APP_URI } from '../src/search-app.ts';
import { createMcpApp } from '../src/server.ts';
import { standardSkillNames } from '../src/skills.ts';

/**
 * MCP server against spec 2026-07-28 (FR-MCP-13): discovery, legacy initialize, tools, skills and the tasks
 * extension. Runs the real Hono app and SDK; the runtime is a fake, no database needed.
 */

const TOKEN = 'test-token';
const user = (id: string, role: 'member' | 'admin' = 'member', tenantAdmin = false): Principal => ({
  kind: 'user',
  id,
  name: id,
  tenantRoles: tenantAdmin ? ['tenant_admin'] : [],
  workspaces: [{ id: 'w1', name: 'W1', role }],
  scopes: null,
  actorType: 'mcp_client',
});
const serviceKey: Principal = {
  kind: 'service_key',
  id: 'key:k1',
  name: 'k1',
  tenantRoles: [],
  workspaces: [{ id: 'w1', name: 'W1', role: 'member' }],
  scopes: ['mcp'],
  actorType: 'service_key',
};
/** A source in w1 and one in w2 (the workspace admin of w1 may not touch it). */
const SOURCE = '11111111-2222-4333-8444-555555555555';
const FOREIGN = '66666666-7777-4888-8999-000000000000';

function fakeRuntime() {
  const rows = new Map<string, TaskRow>();
  const jobs: unknown[] = [];
  const now = () => new Date().toISOString();
  const tasks = {
    async create(t: {
      id: string;
      owner: string;
      kind: string;
      input: Record<string, unknown>;
      ttlMs: number;
      status?: TaskStatus;
      statusMessage?: string | null;
    }) {
      rows.set(t.id, {
        ...t,
        status: t.status ?? 'working',
        statusMessage: t.statusMessage ?? null,
        result: null,
        error: null,
        cancelRequested: false,
        createdAt: now(),
        updatedAt: now(),
      });
    },
    async get(id: string, owner: string) {
      const r = rows.get(id);
      return r && r.owner === owner ? r : null;
    },
    async update(
      id: string,
      patch: { status?: TaskStatus; statusMessage?: string | null; result?: unknown; error?: string | null },
    ) {
      const r = rows.get(id);
      if (r && !['completed', 'failed', 'cancelled'].includes(r.status))
        rows.set(id, { ...r, ...patch, updatedAt: now() });
    },
    async resume(id: string, owner: string) {
      const r = rows.get(id);
      if (!r || r.owner !== owner || r.status !== 'input_required') return false;
      rows.set(id, { ...r, status: 'working', statusMessage: null });
      return true;
    },
    async cancel(id: string, owner: string) {
      const r = rows.get(id);
      if (!r || r.owner !== owner || (r.status !== 'working' && r.status !== 'input_required')) return false;
      rows.set(id, { ...r, status: 'cancelled', cancelRequested: true });
      return true;
    },
  };
  const queue = {
    async send(_queue: string, data: unknown) {
      jobs.push(data);
      return `job-${jobs.length}`;
    },
  };
  // Enough of the search path for the `search` tool: one hit in w1.
  const chunk = {
    chunkId: 'c1',
    documentId: '0b7e3c2a-1f4d-4c5e-9a6b-7c8d9e0f1a2b',
    content: 'Den Urlaub beantragst du im Personalportal.',
    context: null,
    position: { headingPath: ['Personal', 'Urlaub'] },
    score: 0.03,
    title: 'Urlaub',
    source: { type: 'upload', id: 's1', externalId: 'u', uri: 'urlaub.txt' },
    workspaceIds: ['w1'],
    filetype: 'txt',
    documentType: 'Anleitung',
    language: 'de',
    timestamp: '2026-11-02T10:00:00.000Z',
    tags: ['Urlaub'],
    scoring: { rrf: 0.03, rrfK: 60, vectorWeight: 1, keywordWeight: 1, vector: null, bm25: null },
  };
  const settings: Record<string, unknown> = {};
  const connectors = [
    { id: SOURCE, name: 'Handbuch', type: 'web', workspaceIds: ['w1'] },
    { id: FOREIGN, name: 'Fremd', type: 'web', workspaceIds: ['w2'] },
  ];
  const rt = {
    c: { INSTANCE_NAME: 'Testplattform', PUBLIC_URL: 'https://kb.example' },
    ext: NO_EXTENSIONS,
    app: {
      settings: { get: async (k: string, d: unknown) => settings[k] ?? d },
      connectors: {
        list: async () => connectors,
        get: async (id: string) => connectors.find((c) => c.id === id) ?? null,
      },
      audit: { add: async () => undefined },
      wiki: { getSpace: async (id: string) => ({ id, workspaceId: 'w1', name: 'Team' }) },
    },
    state: { overview: async (ids: string[]) => ids.map((connectorId) => ({ connectorId, documents: 30 })) },
    embedder: { embed: async () => [[0.1]] },
    retriever: { retrieve: async () => [chunk] },
    reranker: { available: false },
    tasks,
    jobs: queue,
  } as unknown as Runtime;
  return { rt, rows, jobs, tasks, settings };
}

function setup() {
  const fake = fakeRuntime();
  const principals: Record<string, Principal> = {
    [TOKEN]: user('u1'),
    other: user('u2'),
    tenantAdmin: user('ta', 'member', true),
    wsAdmin: user('wa', 'admin'),
    key: serviceKey,
  };
  const app = createMcpApp(fake.rt, { principalOf: async (t) => principals[t] ?? null });
  const fetch = (url: string | URL | Request, init?: RequestInit) =>
    app.request(url instanceof Request ? url : String(url), init);
  return { ...fake, app, fetch };
}

const URL_ = new URL('http://mcp.test/mcp');
const TASKS = 'io.modelcontextprotocol/tasks';
const envelope = (tasks: boolean, elicitation = false) => ({
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {
    ...(tasks ? { extensions: { [TASKS]: {} } } : {}),
    ...(elicitation ? { elicitation: {} } : {}),
  },
});

async function connect(s: ReturnType<typeof setup>, modern: boolean, token = TOKEN) {
  const c = new Client({ name: 'test', version: '1' }, modern ? { versionNegotiation: { mode: 'auto' } } : {});
  await c.connect(
    new StreamableHTTPClientTransport(URL_, {
      fetch: s.fetch,
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return c;
}

let seq = 0;
async function rpc(s: ReturnType<typeof setup>, method: string, params: Record<string, unknown>, token = TOKEN) {
  const r = await s.app.request(URL_.href, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
  });
  return (await r.json()) as { result?: Record<string, unknown>; error?: { code: number; message: string } };
}

describe('auth', () => {
  it('answers 401 without OAuth discovery', async () => {
    const s = setup();
    const r = await s.app.request(URL_.href, { method: 'POST', body: '{}' });
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toBe('Bearer realm="mcp"');
    expect((await s.app.request(`${URL_.href}/not-a-key`, { method: 'POST', body: '{}' })).status).toBe(401);
  });
});

describe('discovery and tools', () => {
  it('a 2026-07-28 client discovers the tasks and skills extensions', async () => {
    const c = await connect(setup(), true);
    expect(c.getProtocolEra()).toBe('modern');
    const ext = c.getServerCapabilities()?.extensions ?? {};
    expect(Object.keys(ext)).toEqual(expect.arrayContaining([TASKS, 'io.modelcontextprotocol/skills']));
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['search', 'get_document', 'research', 'start_research', 'get_task', 'cancel_task']),
    );
    await c.close();
  });

  it('search returns Markdown for the model and the hits as structuredContent', async () => {
    const c = await connect(setup(), true);
    const r = await c.callTool({ name: 'search', arguments: { query: 'Urlaub' } });
    expect(r.isError).toBeFalsy();
    expect((r.content as { text: string }[])[0]!.text).toContain('## [1] [Urlaub](https://kb.example/document/');
    expect(r.structuredContent).toMatchObject({
      query: 'Urlaub',
      hits: [
        {
          n: 1,
          title: 'Urlaub',
          link: 'https://kb.example/document/0b7e3c2a-1f4d-4c5e-9a6b-7c8d9e0f1a2b',
          where: 'Personal › Urlaub',
          tags: ['Urlaub'],
        },
      ],
    });
    const tool = (await c.listTools()).tools.find((t) => t.name === 'search')!;
    expect(tool.outputSchema).toMatchObject({ type: 'object' });
    await c.close();
  });

  it('links search to its MCP App and serves the page', async () => {
    const c = await connect(setup(), true);
    const tool = (await c.listTools()).tools.find((t) => t.name === 'search')!;
    expect(tool._meta).toMatchObject({ ui: { resourceUri: SEARCH_APP_URI }, 'ui/resourceUri': SEARCH_APP_URI });
    const { contents } = await c.readResource({ uri: SEARCH_APP_URI });
    expect(contents[0]).toMatchObject({ uri: SEARCH_APP_URI, mimeType: 'text/html;profile=mcp-app' });
    const html = (contents[0] as { text: string }).text;
    expect(html).toContain('ui/initialize');
    expect(html).toContain('ui/notifications/tool-result');
    // The inline script must survive the template literal it lives in.
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    expect(() => new Function(script)).not.toThrow();
    expect(script).not.toMatch(/innerHTML/);
    await c.close();
  });

  it('a 2025 client still initializes and lists tools', async () => {
    const c = await connect(setup(), false);
    expect(c.getProtocolEra()).toBe('legacy');
    expect((await c.listTools()).tools.length).toBeGreaterThan(5);
    await c.close();
  });

  it('serves the standard skills, verified', async () => {
    const c = await connect(setup(), true);
    const skills = new SkillsClient(c);
    const { skills: list } = await skills.list();
    expect(list.map((s) => s.frontmatter.name).sort()).toEqual(['schlagworte-nutzen', 'wissensbasis-recherche']);
    const file = await skills.read(list.find((s) => s.frontmatter.name === 'wissensbasis-recherche')!);
    expect(file.verified).toBe(true);
    expect(file.body).toContain('search');
    await c.close();
  });
});

describe('tasks extension', () => {
  const start = (s: ReturnType<typeof setup>) =>
    rpc(s, 'tools/call', { name: 'research', arguments: { query: 'Frage' }, _meta: envelope(true) });

  it('runs research as a task when the client declares the extension', async () => {
    const s = setup();
    const created = await start(s);
    expect(created.result).toMatchObject({
      resultType: 'task',
      status: 'working',
      ttlMs: 86_400_000,
      pollIntervalMs: 3000,
    });
    const taskId = created.result!.taskId as string;
    expect(s.jobs).toEqual([{ taskId, kind: 'research', input: { query: 'Frage', workspaceIds: ['w1'] } }]);

    expect((await rpc(s, 'tasks/get', { taskId })).result).toMatchObject({
      resultType: 'complete',
      taskId,
      status: 'working',
    });
    await s.tasks.update(taskId, { status: 'completed', result: { answer: 'A' } });
    const done = (await rpc(s, 'tasks/get', { taskId })).result!;
    expect(done.status).toBe('completed');
    expect(JSON.parse((done.result as { content: { text: string }[] }).content[0]!.text)).toEqual({ answer: 'A' });
  });

  it('reports a failed task with an error', async () => {
    const s = setup();
    const taskId = (await start(s)).result!.taskId as string;
    await s.tasks.update(taskId, { status: 'failed', error: 'kaputt' });
    expect((await rpc(s, 'tasks/get', { taskId })).result).toMatchObject({
      status: 'failed',
      error: { code: -32603, message: 'kaputt' },
    });
  });

  it('cancels, and hides foreign and unknown tasks', async () => {
    const s = setup();
    const taskId = (await start(s)).result!.taskId as string;
    expect((await rpc(s, 'tasks/get', { taskId }, 'other')).error?.code).toBe(-32602);
    expect((await rpc(s, 'tasks/cancel', { taskId }, 'other')).error?.code).toBe(-32602);
    expect((await rpc(s, 'tasks/get', { taskId: 'nope' })).error?.code).toBe(-32602);
    expect((await rpc(s, 'tasks/cancel', { taskId })).result).toEqual({ resultType: 'complete' });
    expect((await rpc(s, 'tasks/get', { taskId })).result!.status).toBe('cancelled');
    expect((await rpc(s, 'tasks/update', { taskId, inputResponses: {} })).result).toEqual({ resultType: 'complete' });
  });

  it('runs research synchronously without the extension', async () => {
    const s = setup();
    const r = await rpc(s, 'tools/call', { name: 'research', arguments: { query: 'Frage' }, _meta: envelope(false) });
    // The fake runtime has no search index: the synchronous tool fails as a tool error, not as a task.
    expect(r.error).toBeUndefined();
    expect(r.result).toMatchObject({ isError: true });
    expect(r.result?.resultType).not.toBe('task');
    expect(s.jobs).toHaveLength(0);
  });
});

/** Text result of a tool as JSON. */
const textOf = (r: Record<string, unknown> | undefined) =>
  JSON.parse((r!.content as { text: string }[])[0]!.text) as Record<string, unknown>;
const accept = { confirm: { action: 'accept', content: { confirm: true } } };
const decline = { confirm: { action: 'decline' } };

describe('admin runs (FR-MCP-08/09)', () => {
  const call = (
    s: ReturnType<typeof setup>,
    name: string,
    args: Record<string, unknown>,
    opts: { token?: string; tasks?: boolean; elicitation?: boolean; inputResponses?: Record<string, unknown> } = {},
  ) =>
    rpc(
      s,
      'tools/call',
      {
        name,
        arguments: args,
        _meta: envelope(opts.tasks ?? false, opts.elicitation ?? false),
        ...(opts.inputResponses ? { inputResponses: opts.inputResponses } : {}),
      },
      opts.token ?? 'tenantAdmin',
    );

  it('lists the admin tools only for people who may run them', async () => {
    const s = setup();
    const names = async (token: string) => {
      const c = await connect(s, true, token);
      const list = (await c.listTools()).tools.map((t) => t.name);
      await c.close();
      return list;
    };
    expect(await names('tenantAdmin')).toEqual(expect.arrayContaining(['reindex', 'retag', 'sync_source']));
    expect(await names('wsAdmin')).toEqual(expect.arrayContaining(['reindex', 'sync_source']));
    for (const token of [TOKEN, 'key']) {
      const list = await names(token);
      expect(list).not.toContain('reindex');
      expect(list).not.toContain('retag');
      expect(list).not.toContain('sync_source');
    }
  });

  it('a member cannot start one, not even through the tasks layer', async () => {
    const s = setup();
    const r = await call(s, 'retag', { confirm: true }, { token: TOKEN, tasks: true });
    expect(r.result?.resultType).not.toBe('task');
    expect(r.error ?? r.result?.isError).toBeTruthy();
    expect(s.jobs).toHaveLength(0);
    expect(s.rows.size).toBe(0);
  });

  it('checks the rights per source: a workspace admin only for sources of their workspaces', async () => {
    const s = setup();
    const all = await call(s, 'reindex', { confirm: true }, { token: 'wsAdmin' });
    expect(all.result?.isError).toBe(true);
    const foreign = await call(
      s,
      'sync_source',
      { connectorId: FOREIGN, confirm: true },
      { token: 'wsAdmin', tasks: true },
    );
    expect(foreign.result?.isError).toBe(true);
    expect(s.jobs).toHaveLength(0);
    const own = await call(s, 'sync_source', { connectorId: SOURCE, confirm: true }, { token: 'wsAdmin' });
    expect(textOf(own.result)).toMatchObject({ started: true, status: 'working' });
    expect(s.jobs).toEqual([{ taskId: textOf(own.result).taskId, kind: 'sync', input: { connectorId: SOURCE } }]);
  });

  it('without elicitation: asks in text first, starts with confirm: true', async () => {
    const s = setup();
    const asked = textOf((await call(s, 'reindex', { connectorId: SOURCE })).result);
    expect(asked).toMatchObject({ started: false, confirmationRequired: true, documents: 30, estimatedMinutes: 1 });
    expect(String(asked.message)).toContain('Handbuch');
    expect(s.jobs).toHaveLength(0);
    const started = textOf((await call(s, 'reindex', { connectorId: SOURCE, confirm: true })).result);
    expect(started).toMatchObject({ started: true });
    expect(s.jobs).toEqual([{ taskId: started.taskId, kind: 'reindex', input: { connectorId: SOURCE } }]);
  });

  it('with elicitation: returns inputRequired, the accepted retry starts the task, a decline does not', async () => {
    const s = setup();
    const first = await call(s, 'retag', {}, { elicitation: true });
    expect(first.result).toMatchObject({
      resultType: 'input_required',
      inputRequests: { confirm: { method: 'elicitation/create', params: { mode: 'form' } } },
    });
    expect(s.jobs).toHaveLength(0);
    // confirm: true from the model does not skip the person's answer.
    expect((await call(s, 'retag', { confirm: true }, { elicitation: true })).result?.resultType).toBe(
      'input_required',
    );
    const declined = await call(s, 'retag', {}, { elicitation: true, inputResponses: decline });
    expect(textOf(declined.result)).toMatchObject({ started: false });
    expect(s.jobs).toHaveLength(0);
    const ok = await call(s, 'retag', {}, { elicitation: true, inputResponses: accept });
    expect(textOf(ok.result)).toMatchObject({ started: true });
    expect(s.jobs).toEqual([{ taskId: textOf(ok.result).taskId, kind: 'retag', input: {} }]);
  });

  it('with tasks and elicitation: the task waits in input_required until tasks/update confirms it', async () => {
    const s = setup();
    const created = await call(s, 'sync_source', { connectorId: SOURCE }, { tasks: true, elicitation: true });
    expect(created.result).toMatchObject({
      resultType: 'task',
      status: 'input_required',
      pollIntervalMs: 10_000,
      inputRequests: { confirm: { method: 'elicitation/create' } },
    });
    const taskId = created.result!.taskId as string;
    expect(s.jobs).toHaveLength(0);
    const waiting = (await rpc(s, 'tasks/get', { taskId }, 'tenantAdmin')).result!;
    expect(waiting).toMatchObject({
      status: 'input_required',
      inputRequests: { confirm: { params: { mode: 'form' } } },
    });
    expect(
      String((waiting.inputRequests as { confirm: { params: { message: string } } }).confirm.params.message),
    ).toContain('Handbuch');

    // Someone else cannot answer it.
    expect((await rpc(s, 'tasks/update', { taskId, inputResponses: accept }, 'wsAdmin')).error?.code).toBe(-32602);
    expect((await rpc(s, 'tasks/update', { taskId, inputResponses: accept }, 'tenantAdmin')).result).toEqual({
      resultType: 'complete',
    });
    expect((await rpc(s, 'tasks/get', { taskId }, 'tenantAdmin')).result).toMatchObject({ status: 'working' });
    expect(s.jobs).toEqual([{ taskId, kind: 'sync', input: { connectorId: SOURCE } }]);
    // A second answer changes nothing.
    await rpc(s, 'tasks/update', { taskId, inputResponses: accept }, 'tenantAdmin');
    expect(s.jobs).toHaveLength(1);
  });

  it('a declined task is cancelled and never queued', async () => {
    const s = setup();
    const taskId = (await call(s, 'reindex', {}, { tasks: true, elicitation: true })).result!.taskId as string;
    await rpc(s, 'tasks/update', { taskId, inputResponses: decline }, 'tenantAdmin');
    expect((await rpc(s, 'tasks/get', { taskId }, 'tenantAdmin')).result).toMatchObject({ status: 'cancelled' });
    await rpc(s, 'tasks/update', { taskId, inputResponses: accept }, 'tenantAdmin');
    expect(s.jobs).toHaveLength(0);
  });

  it('with tasks but no elicitation: confirm: true creates a working task, without it the tool asks in text', async () => {
    const s = setup();
    const created = await call(s, 'retag', { confirm: true }, { tasks: true });
    expect(created.result).toMatchObject({ resultType: 'task', status: 'working', pollIntervalMs: 10_000 });
    expect(s.jobs).toHaveLength(1);
    const asked = await call(s, 'retag', {}, { tasks: true });
    expect(textOf(asked.result)).toMatchObject({ confirmationRequired: true });
    expect(s.jobs).toHaveLength(1);
  });

  it('a 2025 client starts a run with confirm: true', async () => {
    const s = setup();
    const c = await connect(s, false, 'tenantAdmin');
    const r = await c.callTool({ name: 'reindex', arguments: { connectorId: SOURCE, confirm: true } });
    expect(JSON.parse((r.content as { text: string }[])[0]!.text)).toMatchObject({ started: true });
    expect(s.jobs).toHaveLength(1);
    await c.close();
  });
});

describe('wiki_save_page confirmation (FR-WIK-11)', () => {
  const save = (s: ReturnType<typeof setup>, elicitation: boolean, inputResponses?: Record<string, unknown>) =>
    rpc(s, 'tools/call', {
      name: 'wiki_save_page',
      arguments: { spaceId: SOURCE, path: 'a', title: 'Seite A', content: 'Text' },
      _meta: envelope(false, elicitation),
      ...(inputResponses ? { inputResponses } : {}),
    });

  it('asks a client that can elicit, and does not save on decline', async () => {
    const s = setup();
    const asked = await save(s, true);
    expect(asked.result).toMatchObject({ resultType: 'input_required' });
    expect(JSON.stringify(asked.result)).toContain('Seite A');
    expect(textOf((await save(s, true, decline)).result)).toMatchObject({ saved: false });
  });

  it('saves without asking when the client cannot elicit', async () => {
    const s = setup();
    // The fake runtime cannot store pages: reaching the save is enough (a tool error, not a question).
    const r = await save(s, false);
    expect(r.result?.resultType).not.toBe('input_required');
    expect(r.result?.isError).toBe(true);
  });
});

describe('tenant skills (FR-MCP-07)', () => {
  const skill = (name: string, body = 'Tickets immer mit Ticketnummer suchen.'): TenantSkill => ({
    name,
    description: 'Support-Tickets: wie suchen: mit Nummer',
    body,
    updatedAt: '2026-12-15T10:00:00.000Z',
    updatedBy: 'ta',
  });

  it('the standard skill names match the reserved names', () => {
    expect(standardSkillNames().sort()).toEqual([...STANDARD_SKILL_NAMES].sort());
  });

  it('serves the tenant skills next to the standard skills, verified', async () => {
    const s = setup();
    s.settings.mcpSkills = { skills: [skill('support-tickets')] };
    const c = await connect(s, true);
    const skills = new SkillsClient(c);
    const { skills: list } = await skills.list();
    expect(list.map((x) => x.frontmatter.name).sort()).toEqual([
      'schlagworte-nutzen',
      'support-tickets',
      'wissensbasis-recherche',
    ]);
    const mine = list.find((x) => x.frontmatter.name === 'support-tickets')!;
    expect(mine.frontmatter.description).toBe('Support-Tickets: wie suchen: mit Nummer');
    const file = await skills.read(mine);
    expect(file.verified).toBe(true);
    expect(file.body).toContain('Ticketnummer');
    await c.close();
  });

  it('a stored skill the catalog refuses falls back to the standard skills', async () => {
    const s = setup();
    s.settings.mcpSkills = { skills: [skill('Not Valid')] };
    const c = await connect(s, true);
    const { skills: list } = await new SkillsClient(c).list();
    expect(list.map((x) => x.frontmatter.name).sort()).toEqual(['schlagworte-nutzen', 'wissensbasis-recherche']);
    await c.close();
  });
});
