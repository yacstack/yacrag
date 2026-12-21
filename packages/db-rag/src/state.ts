import type { PoolClient } from 'pg';
import type { SyncRun, SyncStatus, TaskStatus } from '@yacrag/shared';
import type { RagDb } from './client.ts';
import type { SyncLock } from './types.ts';

/** One change-notification subscription; `clientState` is the secret the notifications must carry. */
export interface PushSubscription {
  id: string;
  resource: string;
  clientState: string;
  expiresAt: string;
}

export interface PushState {
  subscriptions: PushSubscription[];
  /** Last time a subscription was created or renewed, and the last error doing so. */
  checkedAt: string;
  error: string | null;
}

/** Stable 64-bit key of a connector for `pg_try_advisory_lock`. */
const lockKey = (connectorId: string) => `kb_sync_${connectorId}`;

/** Session advisory lock held on a dedicated connection for the run. */
class PgSyncLock implements SyncLock {
  constructor(
    readonly client: PoolClient,
    private readonly key: string,
  ) {}

  async release(): Promise<void> {
    try {
      await this.client.query('SELECT pg_advisory_unlock(hashtext($1))', [this.key]);
    } finally {
      this.client.release();
    }
  }
}

function pgLock(lock: SyncLock): PgSyncLock {
  if (!(lock instanceof PgSyncLock)) throw new Error('Lock of another RAG backend');
  return lock;
}

/**
 * Sync state per connector: cursor, status, statistics (FR-CON-11, FR-ADM-02) and the lock that keeps one run per
 * connector (FR-CON-14). Postgres implementation; contract: `SyncStateStore` in backend.ts.
 */
export class PgSyncStateStore {
  constructor(private readonly db: RagDb) {}

  /** Tries to take the lock; returns it, or null if a run is active. */
  async tryLock(connectorId: string): Promise<SyncLock | null> {
    const client = await this.db.pool.connect();
    const key = lockKey(connectorId);
    const res = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [key]);
    if (res.rows[0]?.ok) return new PgSyncLock(client, key);
    client.release();
    return null;
  }

  /**
   * Runs left as `running` by a worker that died or restarted: their lock is free, so no run is active.
   * Marked as `error` while holding the lock, so a new run cannot start in between. Returns the connector ids.
   */
  async recoverStale(): Promise<string[]> {
    const res = await this.db.pool.query<{ connector_id: string }>(
      "SELECT connector_id FROM sync_state WHERE status = 'running'",
    );
    const recovered: string[] = [];
    for (const { connector_id: id } of res.rows) {
      const lock = await this.tryLock(id);
      if (!lock) continue; // a run is active
      try {
        const { client } = pgLock(lock);
        const msg = 'Lauf abgebrochen (Worker beendet oder neu gestartet)';
        const upd = await client.query(
          `UPDATE sync_state SET status = 'error', finished_at = now(), message = $2 WHERE connector_id = $1 AND status = 'running'`,
          [id, msg],
        );
        await client.query(
          `UPDATE sync_runs SET status = 'error', finished_at = now(), message = $2 WHERE connector_id = $1 AND status = 'running'`,
          [id, msg],
        );
        if (upd.rowCount) recovered.push(id);
      } finally {
        await lock.release();
      }
    }
    return recovered;
  }

  async get(connectorId: string) {
    const res = await this.db.pool.query('SELECT * FROM sync_state WHERE connector_id = $1', [connectorId]);
    return res.rows[0] ?? null;
  }

  async cursor(connectorId: string): Promise<string | null> {
    return (await this.get(connectorId))?.cursor ?? null;
  }

  /** Stores the cursor on the run's lock connection, after the documents it covers. */
  async setCursor(lock: SyncLock, connectorId: string, cursor: string | null) {
    await pgLock(lock).client.query(
      `INSERT INTO sync_state (connector_id, cursor) VALUES ($1, $2)
       ON CONFLICT (connector_id) DO UPDATE SET cursor = EXCLUDED.cursor`,
      [connectorId, cursor],
    );
  }

  /** Change-notification state of a source (subscriptions, last error); null if it never had push. */
  async pushState<T = PushState>(connectorId: string): Promise<T | null> {
    const res = await this.db.pool.query<{ push: T | null }>('SELECT push FROM sync_state WHERE connector_id = $1', [
      connectorId,
    ]);
    return res.rows[0]?.push ?? null;
  }

  async setPushState(connectorId: string, push: PushState | null) {
    await this.db.pool.query(
      `INSERT INTO sync_state (connector_id, push) VALUES ($1, $2)
       ON CONFLICT (connector_id) DO UPDATE SET push = EXCLUDED.push`,
      [connectorId, push === null ? null : JSON.stringify(push)],
    );
  }

  async markSkipped(connectorId: string) {
    await this.db.pool.query(
      `INSERT INTO sync_state (connector_id, skipped_runs, message) VALUES ($1, 1, 'übersprungen, Lauf aktiv')
       ON CONFLICT (connector_id) DO UPDATE SET skipped_runs = sync_state.skipped_runs + 1, message = EXCLUDED.message`,
      [connectorId],
    );
  }

  async start(connectorId: string): Promise<number> {
    await this.db.pool.query(
      `INSERT INTO sync_state (connector_id, status, started_at, finished_at, added, updated, deleted, failed, message, checked, expected)
       VALUES ($1, 'running', now(), null, 0, 0, 0, 0, null, 0, null)
       ON CONFLICT (connector_id) DO UPDATE SET status = 'running', started_at = now(), finished_at = null,
         added = 0, updated = 0, deleted = 0, failed = 0, message = null, checked = 0, expected = null, skipped_runs = 0,
         cancel_requested = false`,
      [connectorId],
    );
    const res = await this.db.pool.query<{ id: string }>(
      `INSERT INTO sync_runs (connector_id, started_at, status) VALUES ($1, now(), 'running') RETURNING id`,
      [connectorId],
    );
    return Number(res.rows[0]!.id);
  }

  /**
   * Counters of the running sync, written while it runs so the dashboard can show progress.
   * `expected`: documents before a full run (estimate of its size), null for incremental runs.
   */
  /** Writes the counters of the running sync; true when an admin asked to cancel it. */
  async progress(
    connectorId: string,
    p: { added: number; updated: number; deleted: number; failed: number; checked: number; expected: number | null },
  ): Promise<boolean> {
    const res = await this.db.pool.query<{ cancel_requested: boolean }>(
      `UPDATE sync_state SET added = $2, updated = $3, deleted = $4, failed = $5, checked = $6, expected = $7
       WHERE connector_id = $1 AND status = 'running' RETURNING cancel_requested`,
      [connectorId, p.added, p.updated, p.deleted, p.failed, p.checked, p.expected],
    );
    return Boolean(res.rows[0]?.cancel_requested);
  }

  /** Asks the running sync to stop; false when no run is active. */
  async requestCancel(connectorId: string): Promise<boolean> {
    const res = await this.db.pool.query(
      `UPDATE sync_state SET cancel_requested = true WHERE connector_id = $1 AND status = 'running'`,
      [connectorId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async finish(
    connectorId: string,
    runId: number,
    status: SyncStatus,
    stats: { added: number; updated: number; deleted: number; failed: number },
    message: string | null,
  ) {
    await this.db.pool.query(
      `UPDATE sync_state SET status = $2, finished_at = now(), added = $3, updated = $4, deleted = $5, failed = $6,
         message = $7 WHERE connector_id = $1`,
      [connectorId, status, stats.added, stats.updated, stats.deleted, stats.failed, message],
    );
    await this.db.pool.query(
      `UPDATE sync_runs SET status = $2, finished_at = now(), added = $3, updated = $4, deleted = $5, failed = $6,
         message = $7 WHERE id = $1`,
      [runId, status, stats.added, stats.updated, stats.deleted, stats.failed, message],
    );
  }

  /** Last start per connector, for the scheduler. */
  async lastStarts(): Promise<Map<string, Date | null>> {
    const res = await this.db.pool.query<{ connector_id: string; started_at: Date | null }>(
      'SELECT connector_id, started_at FROM sync_state',
    );
    return new Map(res.rows.map((r) => [r.connector_id, r.started_at]));
  }

  /** Dashboard rows (FR-ADM-02). */
  async overview(connectorIds: string[]): Promise<SyncRun[]> {
    const res = await this.db.pool.query(
      `SELECT s.*, (SELECT count(*) FROM documents d WHERE d.connector_id = s.connector_id) AS documents
       FROM sync_state s WHERE s.connector_id = ANY($1::text[])`,
      [connectorIds],
    );
    const byId = new Map(res.rows.map((r) => [r.connector_id, r]));
    return connectorIds.map((id) => {
      const r = byId.get(id);
      return {
        connectorId: id,
        status: (r?.status ?? 'idle') as SyncStatus,
        startedAt: r?.started_at ? new Date(r.started_at).toISOString() : null,
        finishedAt: r?.finished_at ? new Date(r.finished_at).toISOString() : null,
        added: r?.added ?? 0,
        updated: r?.updated ?? 0,
        deleted: r?.deleted ?? 0,
        failed: r?.failed ?? 0,
        skippedRuns: r?.skipped_runs ?? 0,
        checked: r?.checked ?? 0,
        expected: r?.expected ?? null,
        message: r?.message ?? null,
        documents: Number(r?.documents ?? 0),
      };
    });
  }

  async runs(connectorId: string, limit = 20) {
    const res = await this.db.pool.query(
      'SELECT * FROM sync_runs WHERE connector_id = $1 ORDER BY started_at DESC LIMIT $2',
      [connectorId, limit],
    );
    return res.rows;
  }

  /**
   * One run (`latest` = the newest) with what happened in it: documents indexed during the run and the processing
   * log of its time window (errors, skips, removed pages). Lists are capped at `limit`.
   */
  async run(connectorId: string, runId: string, limit = 500) {
    const run = (
      await this.db.pool.query(
        runId === 'latest'
          ? 'SELECT * FROM sync_runs WHERE connector_id = $1 ORDER BY started_at DESC LIMIT 1'
          : 'SELECT * FROM sync_runs WHERE connector_id = $1 AND id = $2',
        runId === 'latest' ? [connectorId] : [connectorId, runId],
      )
    ).rows[0];
    if (!run) return null;
    const window = [connectorId, run.started_at, run.finished_at ?? new Date(), limit];
    const [docs, log] = await Promise.all([
      this.db.pool.query(
        `SELECT id, title, source->>'uri' AS uri, external_id, indexed_at FROM documents
          WHERE connector_id = $1 AND indexed_at >= $2 AND indexed_at <= $3 ORDER BY indexed_at LIMIT $4`,
        window,
      ),
      this.db.pool.query(
        `SELECT at, external_id, level, message FROM processing_log
          WHERE connector_id = $1 AND at >= $2 AND at <= $3 ORDER BY at LIMIT $4`,
        window,
      ),
    ]);
    return { run, documents: docs.rows, log: log.rows };
  }

  async log(connectorId: string, limit = 100) {
    const res = await this.db.pool.query(
      'SELECT at, external_id, level, message FROM processing_log WHERE connector_id = $1 ORDER BY at DESC LIMIT $2',
      [connectorId, limit],
    );
    return res.rows;
  }
}

/**
 * Push items (FR-CON-16): status of documents sent through the push API before and after ingest.
 * Contract: `PushStore` in backend.ts.
 */
export class PgPushStore {
  constructor(private readonly db: RagDb) {}

  async get(workspaceId: string, externalId: string) {
    const res = await this.db.pool.query('SELECT * FROM push_items WHERE workspace_id = $1 AND external_id = $2', [
      workspaceId,
      externalId,
    ]);
    return res.rows[0] ?? null;
  }

  async set(
    workspaceId: string,
    externalId: string,
    patch: {
      status: string;
      contentHash?: string | null;
      jobId?: string | null;
      documentId?: string | null;
      message?: string | null;
      /** `dokumente`, `medien`, `wiki` or `api`; kept when not given. */
      target?: string | null;
      /** The wiki page of a `wiki` item; kept when not given. */
      ref?: string | null;
    },
  ) {
    await this.db.pool.query(
      `INSERT INTO push_items (workspace_id, external_id, status, content_hash, job_id, document_id, message, target, ref, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, COALESCE($8, 'api'), $9, now())
       ON CONFLICT (workspace_id, external_id) DO UPDATE SET status = EXCLUDED.status,
         content_hash = COALESCE(EXCLUDED.content_hash, push_items.content_hash),
         job_id = COALESCE(EXCLUDED.job_id, push_items.job_id),
         document_id = COALESCE(EXCLUDED.document_id, push_items.document_id),
         target = COALESCE($8, push_items.target),
         ref = COALESCE($9, push_items.ref),
         message = EXCLUDED.message, updated_at = now()`,
      [
        workspaceId,
        externalId,
        patch.status,
        patch.contentHash ?? null,
        patch.jobId ?? null,
        patch.documentId ?? null,
        patch.message ?? null,
        patch.target ?? null,
        patch.ref ?? null,
      ],
    );
  }

  async remove(workspaceId: string, externalId: string) {
    await this.db.pool.query('DELETE FROM push_items WHERE workspace_id = $1 AND external_id = $2', [
      workspaceId,
      externalId,
    ]);
  }
}

export interface TaskRow {
  id: string;
  owner: string;
  kind: string;
  status: TaskStatus;
  statusMessage: string | null;
  input: Record<string, unknown>;
  result: unknown;
  error: string | null;
  cancelRequested: boolean;
  ttlMs: number;
  createdAt: string;
  updatedAt: string;
}

/** MCP tasks (FR-MCP-08/09): stored before the answer, bound to their owner. Contract: `TaskStore` in backend.ts. */
export class PgTaskStore {
  constructor(private readonly db: RagDb) {}

  private map(r: Record<string, unknown>): TaskRow {
    return {
      id: r.id as string,
      owner: r.owner as string,
      kind: r.kind as string,
      status: r.status as TaskStatus,
      statusMessage: (r.status_message as string) ?? null,
      input: r.input as Record<string, unknown>,
      result: r.result ?? null,
      error: (r.error as string) ?? null,
      cancelRequested: r.cancel_requested as boolean,
      ttlMs: r.ttl_ms as number,
      createdAt: new Date(r.created_at as string).toISOString(),
      updatedAt: new Date(r.updated_at as string).toISOString(),
    };
  }

  /** `status: 'input_required'`: the task waits for an answer of its client (elicitation) before a job is queued. */
  async create(t: {
    id: string;
    owner: string;
    kind: string;
    input: Record<string, unknown>;
    ttlMs: number;
    status?: 'working' | 'input_required';
    statusMessage?: string | null;
  }) {
    await this.db.pool.query(
      `INSERT INTO mcp_tasks (id, owner, kind, status, status_message, input, ttl_ms) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [t.id, t.owner, t.kind, t.status ?? 'working', t.statusMessage ?? null, JSON.stringify(t.input), t.ttlMs],
    );
  }

  /**
   * A task of this owner that waits for input goes on (`input_required` → `working`). True only for the one call that
   * switched it, so two concurrent answers queue one job.
   */
  async resume(id: string, owner: string): Promise<boolean> {
    const res = await this.db.pool.query(
      `UPDATE mcp_tasks SET status = 'working', status_message = NULL, updated_at = now()
       WHERE id = $1 AND owner = $2 AND status = 'input_required' AND NOT cancel_requested`,
      [id, owner],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** A task of this owner, or null; someone else's task id answers "not found" (FR-MCP-09). */
  async get(id: string, owner: string): Promise<TaskRow | null> {
    const res = await this.db.pool.query('SELECT * FROM mcp_tasks WHERE id = $1 AND owner = $2', [id, owner]);
    return res.rows[0] ? this.map(res.rows[0]) : null;
  }

  async getAny(id: string): Promise<TaskRow | null> {
    const res = await this.db.pool.query('SELECT * FROM mcp_tasks WHERE id = $1', [id]);
    return res.rows[0] ? this.map(res.rows[0]) : null;
  }

  async list(owner: string, limit = 50): Promise<TaskRow[]> {
    const res = await this.db.pool.query('SELECT * FROM mcp_tasks WHERE owner = $1 ORDER BY created_at DESC LIMIT $2', [
      owner,
      limit,
    ]);
    return res.rows.map((r) => this.map(r));
  }

  /** A finished task (completed, failed, cancelled) stays as it is: a cancel during the last step wins. */
  async update(
    id: string,
    patch: {
      status?: TaskStatus;
      statusMessage?: string | null;
      result?: unknown;
      error?: string | null;
      jobId?: string;
    },
  ) {
    await this.db.pool.query(
      `UPDATE mcp_tasks SET status = COALESCE($2, status), status_message = COALESCE($3, status_message),
         result = COALESCE($4, result), error = COALESCE($5, error), job_id = COALESCE($6, job_id), updated_at = now()
       WHERE id = $1 AND status NOT IN ('completed','failed','cancelled')`,
      [
        id,
        patch.status ?? null,
        patch.statusMessage ?? null,
        patch.result === undefined ? null : JSON.stringify(patch.result),
        patch.error ?? null,
        patch.jobId ?? null,
      ],
    );
  }

  async requestCancel(id: string, owner: string): Promise<boolean> {
    const res = await this.db.pool.query(
      `UPDATE mcp_tasks SET cancel_requested = true, updated_at = now()
       WHERE id = $1 AND owner = $2 AND status IN ('working','input_required')`,
      [id, owner],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Cancels an open task of this owner at once (tasks/cancel, cancel_task): the worker checks the flag and drops
   * its result. Returns false for unknown, foreign or already finished tasks.
   */
  async cancel(id: string, owner: string): Promise<boolean> {
    const res = await this.db.pool.query(
      `UPDATE mcp_tasks SET cancel_requested = true, status = 'cancelled', updated_at = now()
       WHERE id = $1 AND owner = $2 AND status IN ('working','input_required')`,
      [id, owner],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** Cancels every open task of a user who lost access (FR-IAM-08). */
  async cancelAllOf(owner: string): Promise<number> {
    const res = await this.db.pool.query(
      `UPDATE mcp_tasks SET cancel_requested = true, status = 'cancelled', status_message = 'Zugriff entzogen', updated_at = now()
       WHERE owner = $1 AND status IN ('working','input_required')`,
      [owner],
    );
    return res.rowCount ?? 0;
  }

  async isCancelled(id: string): Promise<boolean> {
    const res = await this.db.pool.query<{ c: boolean }>('SELECT cancel_requested AS c FROM mcp_tasks WHERE id = $1', [
      id,
    ]);
    return res.rows[0]?.c ?? false;
  }
}
