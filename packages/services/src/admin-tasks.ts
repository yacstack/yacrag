import { randomUUID } from 'node:crypto';
import { isTenantAdmin, isWorkspaceAdmin, type Principal } from '@yacrag/auth';
import { QUEUES, type TaskJob, type TaskRow } from '@yacrag/db-rag';
import { AdminService } from './admin.ts';
import { badRequest, forbidden, notFound } from './errors.ts';
import type { Runtime } from './runtime.ts';

/**
 * Admin runs as tasks (FR-MCP-08/09): re-index (one source or all), re-tag (all documents) and a full sync of one
 * source (bulk import, unchanged documents skipped). Rights: tenant admins for runs over everything, workspace
 * admins for sources of their workspaces; never service keys. The worker runs the job (`task` queue).
 */
export type AdminTaskKind = 'reindex' | 'retag' | 'sync';

export interface AdminTaskRequest {
  kind: AdminTaskKind;
  /** One source; required for `sync`, not allowed for `retag`, `reindex` without it covers every source. */
  connectorId?: string;
}

export interface AdminTaskPlan extends AdminTaskRequest {
  sources: { id: string; name: string }[];
  /** Documents of these sources today. */
  documents: number;
  /** Rough duration in minutes (documents × 2 s), for the confirmation. */
  minutes: number;
  /** What will happen, for the confirmation question (German, like the other tool texts). */
  message: string;
}

/** Rough cost per document: extract, chunk, embed, tag. Only for the estimate in the confirmation. */
const SECONDS_PER_DOCUMENT = 2;
/** Admin runs stay queryable for a week, like the re-tagging started in the web app. */
const TTL_MS = 7 * 86400_000;

/** Whether the caller may start some admin run at all (the MCP server lists the tools only then). */
export function mayRunAdminTasks(p: Principal): boolean {
  return p.kind !== 'service_key' && (isTenantAdmin(p) || p.workspaces.some((w) => isWorkspaceAdmin(p, w.id)));
}

/** Checks the rights and computes what the run covers. Throws `ServiceError` (403, 404, 400). */
export async function planAdminTask(rt: Runtime, p: Principal, req: AdminTaskRequest): Promise<AdminTaskPlan> {
  if (p.kind === 'service_key') throw forbidden('user_required', 'Nur für angemeldete Personen');
  const admin = new AdminService(rt);
  let sources: { id: string; name: string }[];
  if (req.connectorId) {
    if (req.kind === 'retag') throw badRequest('Neu-Verschlagwortung gilt immer für alle Dokumente');
    // Workspace admins of every workspace of the source, or tenant admins (same check as a sync in the web app).
    const c = await admin.connector(p, req.connectorId);
    await admin.assertTypeEnabled(c.type);
    sources = [{ id: c.id, name: c.name }];
  } else {
    if (req.kind === 'sync') throw badRequest('connectorId fehlt');
    if (!isTenantAdmin(p)) throw forbidden('forbidden', 'Läufe über alle Quellen nur für Mandanten-Admins');
    sources = (await rt.app.connectors.list()).map((c) => ({ id: c.id, name: c.name }));
  }
  if (!sources.length) throw notFound('Keine Quelle');
  const documents = (await rt.state.overview(sources.map((s) => s.id))).reduce((n, s) => n + s.documents, 0);
  const minutes = Math.max(1, Math.ceil((documents * SECONDS_PER_DOCUMENT) / 60));
  const one = sources.length === 1 ? `Quelle „${sources[0]!.name}“` : `alle ${sources.length} Quellen`;
  const message =
    req.kind === 'sync'
      ? `${one} vollständig synchronisieren (Massen-Import): ${documents} Dokumente bekannt, neue und geänderte werden importiert, unveränderte übersprungen. Starten?`
      : req.kind === 'retag'
        ? `Alle Dokumente neu verschlagworten: ${documents} Dokumente in ${sources.length} Quellen, geschätzt ${minutes} Min. Starten?`
        : `${one.charAt(0).toUpperCase()}${one.slice(1)} neu indexieren: ${documents} Dokumente werden neu gelesen, zerlegt, eingebettet und verschlagwortet, geschätzt ${minutes} Min. Starten?`;
  return { ...req, sources, documents, minutes, message };
}

/**
 * Creates the task of a planned run. `awaitConfirm`: the task starts in `input_required` and gets its job only when
 * the client confirms (`confirmAdminTask`); otherwise the job is queued at once.
 */
export async function startAdminTask(
  rt: Runtime,
  p: Principal,
  plan: AdminTaskPlan,
  opts: { awaitConfirm?: boolean } = {},
): Promise<TaskRow> {
  const id = randomUUID();
  const input = {
    ...(plan.connectorId ? { connectorId: plan.connectorId } : {}),
    documents: plan.documents,
    minutes: plan.minutes,
    message: plan.message,
  };
  await rt.tasks.create({
    id,
    owner: p.id,
    kind: plan.kind,
    input,
    ttlMs: TTL_MS,
    ...(opts.awaitConfirm ? { status: 'input_required' as const, statusMessage: 'Wartet auf Bestätigung' } : {}),
  });
  await rt.app.audit.add({
    actor: p.id,
    actorType: p.actorType,
    action: `task.${plan.kind}`,
    target: plan.connectorId ?? null,
    details: { taskId: id, documents: plan.documents, confirmed: !opts.awaitConfirm },
  });
  if (!opts.awaitConfirm) await queue(rt, { id, kind: plan.kind, input });
  return (await rt.tasks.get(id, p.id))!;
}

async function queue(rt: Runtime, t: Pick<TaskRow, 'id' | 'kind' | 'input'>) {
  const connectorId = t.input.connectorId;
  const job: TaskJob = {
    taskId: t.id,
    kind: t.kind as AdminTaskKind,
    input: typeof connectorId === 'string' ? { connectorId } : {},
  };
  const jobId = await rt.jobs.send(QUEUES.task, job);
  if (jobId) await rt.tasks.update(t.id, { jobId });
}

/**
 * The client confirmed a task in `input_required`: rights are checked again, the task goes on and its job is queued.
 * Returns false when the task does not wait for input (already confirmed, cancelled, finished, foreign).
 */
export async function confirmAdminTask(rt: Runtime, p: Principal, t: TaskRow): Promise<boolean> {
  if (t.status !== 'input_required') return false;
  await planAdminTask(rt, p, {
    kind: t.kind as AdminTaskKind,
    ...(t.input.connectorId ? { connectorId: String(t.input.connectorId) } : {}),
  });
  if (!(await rt.tasks.resume(t.id, p.id))) return false;
  await queue(rt, t);
  return true;
}

/** The client declined: the waiting task is cancelled. */
export async function declineAdminTask(rt: Runtime, p: Principal, t: TaskRow): Promise<void> {
  if (t.status !== 'input_required') return;
  // The message first: a cancelled task does not change any more.
  await rt.tasks.update(t.id, { statusMessage: 'Abgelehnt' });
  await rt.tasks.cancel(t.id, p.id);
}
