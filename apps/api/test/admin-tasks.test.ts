import { createServer, type Server } from 'node:http';
import type { Principal } from '@yacrag/auth';
import { confirmAdminTask, planAdminTask, startAdminTask } from '@yacrag/services';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.ts';

/**
 * Admin runs as tasks (FR-MCP-08/09) end to end against the real database and the worker's task handler: a task
 * waiting for its confirmation never runs, `sync` imports a source, `reindex` processes every document again.
 */
const pages = new Map<string, string>([
  ['/', '<html><head><title>Start</title></head><body><main>Willkommen</main></body></html>'],
  ['/a', '<html><head><title>A</title></head><body><main>Seite A</main></body></html>'],
]);
let server: Server;
let h: Harness;
let ws: string;
let source: string;

const admin = (): Principal => ({
  kind: 'local_admin',
  id: 'local:admin',
  name: 'Admin',
  tenantRoles: ['superadmin'],
  workspaces: [{ id: ws, name: 'Web', role: 'admin' }],
  scopes: null,
  actorType: 'mcp_client',
});
const member = (): Principal => ({
  ...admin(),
  kind: 'user',
  id: 'u-member',
  tenantRoles: [],
  workspaces: [{ id: ws, name: 'Web', role: 'member' }],
});

beforeAll(async () => {
  server = createServer((req, res) => {
    const host = `http://${req.headers.host}`;
    if (req.url === '/sitemap.xml')
      return res
        .writeHead(200, { 'content-type': 'application/xml' })
        .end(`<urlset>${[...pages.keys()].map((p) => `<url><loc>${host}${p}</loc></url>`).join('')}</urlset>`);
    const html = pages.get(req.url ?? '');
    if (!html) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const a = server.address();
  const site = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
  h = await startHarness();
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Web' } })).id;
  source = (
    await h.json('POST', '/api/admin/connectors', {
      body: {
        name: 'Handbuch',
        type: 'web',
        workspaceIds: [ws],
        config: { startUrl: `${site}/sitemap.xml`, mode: 'sitemap', delayMs: 0 },
        confirmReadableByAll: true,
        scheduleMinutes: 1440,
      },
    })
  ).id;
}, 120_000);
afterAll(async () => {
  await h?.close();
  await new Promise<void>((r) => server.close(() => r()));
}, 60_000);

type Run = { added?: number; updated?: number };
const runsOf = async (id: string) => ((await h.rt.tasks.getAny(id))!.result as { runs: Run[] }).runs;

describe('admin tasks', () => {
  it('only admins plan a run; a member gets 403', async () => {
    await expect(planAdminTask(h.rt, member(), { kind: 'sync', connectorId: source })).rejects.toMatchObject({
      status: 403,
    });
    await expect(planAdminTask(h.rt, member(), { kind: 'retag' })).rejects.toMatchObject({ status: 403 });
  });

  it('a waiting task does not run; once confirmed, sync imports the pages', async () => {
    const p = admin();
    const plan = await planAdminTask(h.rt, p, { kind: 'sync', connectorId: source });
    expect(plan.message).toContain('Handbuch');
    const t = await startAdminTask(h.rt, p, plan, { awaitConfirm: true });
    expect(t.status).toBe('input_required');
    const job = { taskId: t.id, kind: 'sync' as const, input: { connectorId: source } };
    expect(await h.jobs.task(job)).toEqual({ skipped: true });

    expect(await confirmAdminTask(h.rt, p, t)).toBe(true);
    // The answer counts once.
    expect(await confirmAdminTask(h.rt, p, (await h.rt.tasks.getAny(t.id))!)).toBe(false);
    await h.jobs.task(job);
    expect((await h.rt.tasks.getAny(t.id))!.status).toBe('completed');
    expect((await runsOf(t.id))[0]).toMatchObject({ added: 2 });
  });

  it('a second sync adds nothing new; reindex processes every page again', async () => {
    const p = admin();
    const sync = await startAdminTask(h.rt, p, await planAdminTask(h.rt, p, { kind: 'sync', connectorId: source }));
    await h.jobs.task({ taskId: sync.id, kind: 'sync', input: { connectorId: source } });
    // Pages without a version of their own (no lastmod) are read again either way; nothing is new.
    expect((await runsOf(sync.id))[0]).toMatchObject({ added: 0 });

    const re = await startAdminTask(h.rt, p, await planAdminTask(h.rt, p, { kind: 'reindex', connectorId: source }));
    await h.jobs.task({ taskId: re.id, kind: 'reindex', input: { connectorId: source } });
    const run = (await runsOf(re.id))[0]!;
    expect((run.added ?? 0) + (run.updated ?? 0)).toBe(2);
  });
});
