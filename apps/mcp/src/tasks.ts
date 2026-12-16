import { randomUUID } from 'node:crypto';
import { TASKS_EXTENSION_ID_V2, hasTaskClientCapabilityV2 } from '@modelcontextprotocol/ext-tasks/core/v2';
import { z } from 'zod';
import type { Principal } from '@yacrag/auth';
import { log } from '@yacrag/core';
import { QUEUES, type TaskJob, type TaskRow } from '@yacrag/db-rag';
import {
  ServiceError,
  confirmAdminTask,
  declineAdminTask,
  enforceRateLimit,
  planAdminTask,
  searchableWorkspaces,
  startAdminTask,
  type AdminTaskKind,
  type Runtime,
} from '@yacrag/services';
import { CONFIRM_KEY, confirmRequest, paramsAllowElicitation, readConfirmation } from './elicit.ts';

/**
 * Tasks extension `io.modelcontextprotocol/tasks` (SEP-2663, spec 2026-07-28; FR-MCP-08/09). The MCP SDK v2 does
 * not implement it yet, so this layer sits in front of the SDK and answers
 *  - `tools/call` of a task tool, when the request declares the extension, with a `CreateTaskResult`;
 *  - `tasks/get` (the finished `CallToolResult` inline, or the open `inputRequests`), `tasks/update` (answers to them)
 *    and `tasks/cancel`.
 * Everything else goes to the SDK. Tasks are rows in `mcp_tasks` (Postgres) and jobs in pg-boss, so any instance
 * answers for any task; a task belongs to its caller, a foreign `taskId` is "not found".
 */

export { TASKS_EXTENSION_ID_V2 as TASKS_EXTENSION_ID };

/** Admin runs as tools (FR-MCP-08/09) and the task kind each one starts. */
export const ADMIN_TOOLS: Record<string, AdminTaskKind> = { reindex: 'reindex', retag: 'retag', sync_source: 'sync' };

/** Tools that run as a task when the client supports it. */
export const TASK_TOOLS = new Set(['research', ...Object.keys(ADMIN_TOOLS)]);

const TTL_MS = 24 * 3600_000;
/**
 * How often clients should poll `tasks/get` (no notifications):
 * research finishes in seconds to a minute, admin runs take minutes to hours.
 */
const POLL_INTERVAL_MS: Record<string, number> = { research: 3000 };
const ADMIN_POLL_INTERVAL_MS = 10_000;
export const pollIntervalOf = (kind: string) => POLL_INTERVAL_MS[kind] ?? ADMIN_POLL_INTERVAL_MS;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

type JsonRpcId = string | number;
interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

const isRequest = (b: unknown): b is JsonRpcRequest =>
  !!b &&
  typeof b === 'object' &&
  !Array.isArray(b) &&
  (b as JsonRpcRequest).jsonrpc === '2.0' &&
  'id' in b &&
  typeof (b as JsonRpcRequest).method === 'string';

/** Whether this request declares the tasks extension in its per-request client capabilities. */
export function declaresTasks(params: Record<string, unknown> | undefined): boolean {
  // The helper reads `params._meta[CLIENT_CAPABILITIES_META_KEY_V2].extensions`.
  return hasTaskClientCapabilityV2(params);
}

const json = (
  id: JsonRpcId,
  body: { result: unknown } | { error: { code: number; message: string; data?: unknown } },
) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id, ...body }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

/** A tool result as text, like the other tools return it. */
export const toolText = (data: unknown) => ({
  content: [{ type: 'text' as const, text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
});

/** The task as the spec describes it (`Task` + status-specific fields of `DetailedTask`). */
function taskView(t: TaskRow) {
  const base = {
    taskId: t.id,
    status: t.status,
    ...(t.statusMessage ? { statusMessage: t.statusMessage } : {}),
    createdAt: t.createdAt,
    lastUpdatedAt: t.updatedAt,
    ttlMs: t.ttlMs,
    pollIntervalMs: pollIntervalOf(t.kind),
  };
  // A task waiting for its confirmation shows the question again on every poll (the client answers with tasks/update).
  if (t.status === 'input_required')
    return { ...base, inputRequests: { [CONFIRM_KEY]: confirmRequest(String(t.input.message ?? 'Ausführen?')) } };
  if (t.status === 'completed') return { ...base, result: toolText(t.result ?? {}) };
  if (t.status === 'failed')
    return { ...base, error: { code: INTERNAL_ERROR, message: t.error ?? 'Aufgabe fehlgeschlagen' } };
  return base;
}

const ResearchArgs = z.object({ query: z.string().min(1).max(2000) });
/** Same shape as the tools' input schemas in server.ts; anything else goes to the SDK, which answers its tool error. */
export const AdminArgs = z.object({ connectorId: z.uuid().optional(), confirm: z.boolean().optional() });
const TaskIdParams = z.object({ taskId: z.string().min(1).max(100) });
const UpdateParams = TaskIdParams.extend({ inputResponses: z.record(z.string(), z.unknown()) });

/** Creates the task durably, then queues the job (the spec: no CreateTaskResult before tasks/get resolves). */
export async function startResearch(rt: Runtime, p: Principal, query: string) {
  // Counted here, not in the worker that runs the task later.
  enforceRateLimit(rt, p, 'chat');
  const id = randomUUID();
  const input = { query, workspaceIds: searchableWorkspaces(p) };
  await rt.tasks.create({ id, owner: p.id, kind: 'research', input, ttlMs: TTL_MS });
  const jobId = await rt.jobs.send(QUEUES.task, { taskId: id, kind: 'research', input } satisfies TaskJob);
  if (jobId) await rt.tasks.update(id, { jobId });
  return (await rt.tasks.get(id, p.id))!;
}

/**
 * Answers a request of the tasks extension, or returns null to hand it to the SDK. `body` is the parsed JSON-RPC
 * body of a POST to the MCP endpoint.
 */
export async function handleTaskRequest(rt: Runtime, p: Principal, body: unknown): Promise<Response | null> {
  if (!isRequest(body)) return null;
  const { id, method, params } = body;
  const fail = (code: number, message: string) => json(id, { error: { code, message } });
  try {
    if (method === 'tools/call') {
      const name = String(params?.name);
      if (!TASK_TOOLS.has(name) || !declaresTasks(params)) return null;
      if (ADMIN_TOOLS[name]) return adminTask(rt, p, id, ADMIN_TOOLS[name], params);
      const args = ResearchArgs.safeParse(params?.arguments ?? {});
      // Invalid arguments: the SDK answers with its usual tool error.
      if (!args.success) return null;
      const t = await startResearch(rt, p, args.data.query);
      log('info', 'mcp.task_created', { kind: 'research', taskId: t.id });
      return json(id, { result: { resultType: 'task', ...taskView(t) } });
    }
    if (method === 'tasks/get') {
      const q = TaskIdParams.safeParse(params ?? {});
      if (!q.success) return fail(INVALID_PARAMS, 'taskId fehlt');
      const t = await rt.tasks.get(q.data.taskId, p.id);
      if (!t) return fail(INVALID_PARAMS, 'Aufgabe nicht gefunden');
      return json(id, { result: { resultType: 'complete', ...taskView(t) } });
    }
    if (method === 'tasks/update') {
      const q = UpdateParams.safeParse(params ?? {});
      if (!q.success) return fail(INVALID_PARAMS, 'taskId oder inputResponses fehlen');
      const t = await rt.tasks.get(q.data.taskId, p.id);
      if (!t) return fail(INVALID_PARAMS, 'Aufgabe nicht gefunden');
      // Only admin runs ask (their confirmation); responses for unknown keys or a task not waiting are ignored (spec).
      if (t.status === 'input_required' && Object.values(ADMIN_TOOLS).includes(t.kind as AdminTaskKind)) {
        const answer = readConfirmation(q.data.inputResponses);
        if (answer === 'confirmed' && (await confirmAdminTask(rt, p, t)))
          log('info', 'mcp.task_confirmed', { kind: t.kind, taskId: t.id });
        if (answer === 'declined') await declineAdminTask(rt, p, t);
      }
      return json(id, { result: { resultType: 'complete' } });
    }
    if (method === 'tasks/cancel') {
      const q = TaskIdParams.safeParse(params ?? {});
      if (!q.success) return fail(INVALID_PARAMS, 'taskId fehlt');
      // Cooperative and eventually consistent: a finished task stays as it is.
      if (!(await rt.tasks.get(q.data.taskId, p.id))) return fail(INVALID_PARAMS, 'Aufgabe nicht gefunden');
      await rt.tasks.cancel(q.data.taskId, p.id);
      return json(id, { result: { resultType: 'complete' } });
    }
    return null;
  } catch (e) {
    if (e instanceof ServiceError)
      return fail(e.status === 403 ? INVALID_PARAMS : INTERNAL_ERROR, `${e.code}: ${e.message}`);
    log('error', 'mcp.task_failed', { method, error: e as Error });
    return fail(INTERNAL_ERROR, 'Interner Fehler');
  }
}

/**
 * `tools/call` of an admin run from a client with the tasks extension. With elicitation the task starts in
 * `input_required` and asks its user (tasks/get shows the question, tasks/update answers); without it the argument
 * `confirm: true` starts it at once. Everything else (no confirmation yet, no rights, bad arguments) goes to the
 * tool handler in server.ts, which answers with the question or the error as a tool result.
 */
async function adminTask(
  rt: Runtime,
  p: Principal,
  id: JsonRpcId,
  kind: AdminTaskKind,
  params: Record<string, unknown> | undefined,
): Promise<Response | null> {
  const args = AdminArgs.safeParse(params?.arguments ?? {});
  if (!args.success) return null;
  const ask = paramsAllowElicitation(params);
  if (!ask && args.data.confirm !== true) return null;
  let plan;
  try {
    // `retag` has no connectorId in its tool schema (the SDK would drop it), so it is dropped here too.
    const connectorId = kind === 'retag' ? undefined : args.data.connectorId;
    plan = await planAdminTask(rt, p, { kind, ...(connectorId ? { connectorId } : {}) });
  } catch (e) {
    if (e instanceof ServiceError) return null;
    throw e;
  }
  const t = await startAdminTask(rt, p, plan, { awaitConfirm: ask });
  log('info', 'mcp.task_created', { kind, taskId: t.id, status: t.status });
  return json(id, { result: { resultType: 'task', ...taskView(t) } });
}
