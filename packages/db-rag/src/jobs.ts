import { PgBoss } from 'pg-boss';
import { parseRagUrl } from './client.ts';

/**
 * Job queues of the platform, in the RAG database, independent of the app database (D3). Code outside db-rag only
 * sees `JobQueue`; the Postgres implementation runs on pg-boss, another backend brings its own (yacRag Local).
 */
export const QUEUES = {
  /** Checks every minute which connectors are due and sends `sync` jobs (FR-CON-10). */
  syncTick: 'sync-tick',
  /** One sync run of a connector. Lock: one run per connector (FR-CON-14). */
  sync: 'sync',
  /** Ingest of a single document right away: wiki page, push item, agent upload (FR-WIK-06, FR-CON-16). */
  ingest: 'ingest',
  /** Group sync with the IdP (FR-IAM-06). */
  groupSync: 'group-sync',
  /** Clean-up between the two databases: workspace or connector removed, workspace mapping changed. */
  cleanup: 'cleanup',
  /** Deletes expired drafts and chat uploads (FR-DOC-05, FR-CHT-10). */
  retention: 'retention',
  /** Long MCP tasks and admin runs: research, reindex, retag, sync (FR-MCP-08). */
  task: 'task',
  /** Creates, renews and removes change-notification subscriptions of sources (SharePoint over Graph). */
  push: 'push',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface SyncJob {
  connectorId: string;
  /** `webhook`: a source webhook or a change notification; a busy source queues the run again. */
  trigger: 'schedule' | 'manual' | 'task' | 'webhook';
  full?: boolean;
  /** Re-chunk and re-embed every document, also unchanged versions ("Apply and reindex" after a chunking change). */
  reindex?: boolean;
  taskId?: string;
}
/** One source, or every source with push when empty. */
export interface PushJob {
  connectorId?: string;
}
export interface IngestJob {
  connectorId: string;
  externalId: string;
  op: 'upsert' | 'delete';
  /** Set when the push API caused the job: its external ID, whose status in `push_items` the worker updates. */
  pushId?: string;
}
export type CleanupJob =
  | { kind: 'connector-deleted'; connectorId: string }
  /** `keepCopy` switched off: the copies of the source's originals go. */
  | { kind: 'connector-copies'; connectorId: string }
  | { kind: 'workspace-deleted'; workspaceId: string }
  | { kind: 'connector-workspaces'; connectorId: string; workspaceIds: string[] };
export interface TaskJob {
  taskId: string;
  /** `sync`: a full run of one source that skips unchanged documents (bulk import); `reindex`/`retag` force them. */
  kind: 'reindex' | 'retag' | 'sync' | 'research';
  input: Record<string, unknown>;
}

/** Two hours, then a hanging sync run is aborted and the lock released (FR-CON-15). */
export const SYNC_TIMEOUT_SECONDS = 2 * 60 * 60;

/** Retry and expiry rules of a queue (FR-ING-06: retries, dead letter), independent of the queue backend. */
export interface QueueRule {
  /** At most one active job of the queue at a time. */
  singleton?: boolean;
  /** An active job running longer than this fails (and is retried if retries are left). */
  expireInSeconds: number;
  retryLimit: number;
  /** Seconds before the first retry. */
  retryDelay?: number;
  /** Doubles the delay with every retry. */
  retryBackoff?: boolean;
  /** Jobs that used up their retries move to the dead-letter queue. */
  deadLetter?: boolean;
}

/** How long jobs stay in the dead-letter queue. */
export const DEAD_LETTER_RETENTION_SECONDS = 30 * 24 * 3600;

export const QUEUE_RULES: Record<QueueName, QueueRule> = {
  [QUEUES.syncTick]: { singleton: true, expireInSeconds: 60, retryLimit: 0 },
  [QUEUES.sync]: {
    expireInSeconds: SYNC_TIMEOUT_SECONDS,
    retryLimit: 2,
    retryDelay: 60,
    retryBackoff: true,
    deadLetter: true,
  },
  [QUEUES.ingest]: { expireInSeconds: 30 * 60, retryLimit: 5, retryDelay: 10, retryBackoff: true, deadLetter: true },
  [QUEUES.groupSync]: { singleton: true, expireInSeconds: 15 * 60, retryLimit: 1 },
  [QUEUES.cleanup]: { expireInSeconds: 60 * 60, retryLimit: 10, retryDelay: 30, retryBackoff: true, deadLetter: true },
  [QUEUES.retention]: { singleton: true, expireInSeconds: 30 * 60, retryLimit: 1 },
  [QUEUES.task]: { expireInSeconds: SYNC_TIMEOUT_SECONDS, retryLimit: 0, deadLetter: true },
  [QUEUES.push]: { expireInSeconds: 15 * 60, retryLimit: 2, retryDelay: 60, retryBackoff: true },
};

/** Recurring jobs (cron, server time zone). */
export function scheduleRules(groupSyncMinutes = 15): [QueueName, string][] {
  return [
    [QUEUES.syncTick, '* * * * *'],
    [QUEUES.groupSync, `*/${Math.max(1, Math.min(59, groupSyncMinutes))} * * * *`],
    [QUEUES.retention, '17 3 * * *'],
    // Graph subscriptions of drive items last at most ~29 days; renewed when less than 3 days are left.
    [QUEUES.push, '41 */6 * * *'],
  ];
}

export interface SendOptions {
  /** At most one queued job with this key per queue: a second send is dropped and returns null. */
  singletonKey?: string;
  /** Delay in seconds before the job may run. */
  startAfter?: number;
}

/** One job handed to a worker. */
export interface Job<T> {
  id: string;
  data: T;
  /** Aborted when the job expires or the queue stops. */
  signal: AbortSignal;
}

export type JobState = 'created' | 'retry' | 'active' | 'completed' | 'cancelled' | 'failed';

/** A job as stored: its state and, after a failure, the error output. */
export interface JobInfo<T> {
  id: string;
  state: JobState;
  data: T;
  output: unknown;
}

/** The job queue the services and apps use. Handlers must be idempotent: a job may be delivered again after a crash. */
export interface JobQueue {
  /** Queues a job; returns its ID, or null if a job with the same singleton key is already queued. */
  send<T extends object>(queue: QueueName, data: T, opts?: SendOptions): Promise<string | null>;
  /** Starts consuming a queue; `concurrency` jobs of it run at the same time in this process. */
  work<T>(queue: QueueName, opts: { concurrency?: number }, handler: (job: Job<T>) => Promise<unknown>): Promise<void>;
  /** A job of a queue by ID, or null. */
  findJob<T>(queue: QueueName, id: string): Promise<JobInfo<T> | null>;
  /** Runs `queue` on a cron schedule. Idempotent: one schedule per queue. */
  schedule(queue: QueueName, cron: string): Promise<void>;
  /** Stops the workers, waits up to 10 s for running jobs. */
  stop(): Promise<void>;
}

const DEAD_LETTER = 'dead-letter';

/** pg-boss options of a queue rule. */
function pgBossQueueOptions(rule: QueueRule): Parameters<PgBoss['createQueue']>[1] {
  return {
    ...(rule.singleton ? { policy: 'singleton' as const } : {}),
    expireInSeconds: rule.expireInSeconds,
    retryLimit: rule.retryLimit,
    ...(rule.retryDelay !== undefined ? { retryDelay: rule.retryDelay } : {}),
    ...(rule.retryBackoff ? { retryBackoff: true } : {}),
    ...(rule.deadLetter ? { deadLetter: DEAD_LETTER } : {}),
  };
}

/** `JobQueue` on pg-boss. Every queue lives in the schema `<tenant>_boss`, so tenants sharing a server stay apart. */
export class PgBossJobQueue implements JobQueue {
  constructor(readonly boss: PgBoss) {}

  async send<T extends object>(queue: QueueName, data: T, opts: SendOptions = {}): Promise<string | null> {
    const options = {
      ...(opts.singletonKey !== undefined ? { singletonKey: opts.singletonKey } : {}),
      ...(opts.startAfter !== undefined ? { startAfter: opts.startAfter } : {}),
    };
    return this.boss.send(queue, data, Object.keys(options).length ? options : undefined);
  }

  async work<T>(
    queue: QueueName,
    opts: { concurrency?: number },
    handler: (job: Job<T>) => Promise<unknown>,
  ): Promise<void> {
    const options = opts.concurrency ? { localConcurrency: opts.concurrency } : {};
    await this.boss.work<T>(queue, options, async (jobs) => {
      for (const job of jobs) await handler({ id: job.id, data: job.data, signal: job.signal });
    });
  }

  async findJob<T>(queue: QueueName, id: string): Promise<JobInfo<T> | null> {
    const [job] = await this.boss.findJobs<T>(queue, { id, limit: 1 });
    return job ? { id: job.id, state: job.state, data: job.data, output: job.output } : null;
  }

  async schedule(queue: QueueName, cron: string): Promise<void> {
    await this.boss.schedule(queue, cron);
  }

  async stop(): Promise<void> {
    await this.boss.stop({ graceful: true, timeout: 10_000 });
  }
}

/** Creates the queues with their rules (FR-ING-06: retries, dead letter). */
export async function ensureQueues(boss: PgBoss) {
  if (!(await boss.getQueue(DEAD_LETTER)))
    await boss.createQueue(DEAD_LETTER, { retentionSeconds: DEAD_LETTER_RETENTION_SECONDS });
  for (const [name, rule] of Object.entries(QUEUE_RULES) as [QueueName, QueueRule][]) {
    if (!(await boss.getQueue(name))) await boss.createQueue(name, pgBossQueueOptions(rule));
  }
}

/** Starts the job queue on Postgres. `supervise` (maintenance) and `schedule` (cron) only in the worker. */
export async function createPgJobQueue(
  url: string,
  opts: { supervise?: boolean; schedule?: boolean } = {},
): Promise<PgBossJobQueue> {
  const { connectionString, schema } = parseRagUrl(url);
  const boss = new PgBoss({
    connectionString,
    schema: `${schema}_boss`,
    supervise: opts.supervise ?? true,
    schedule: opts.schedule ?? true,
  });
  boss.on('error', (e) => console.error(JSON.stringify({ level: 'error', msg: 'boss.error', error: String(e) })));
  await boss.start();
  await ensureQueues(boss);
  return new PgBossJobQueue(boss);
}

/** Schedules the recurring jobs. Idempotent. */
export async function ensureSchedules(jobs: JobQueue, groupSyncMinutes = 15) {
  for (const [queue, cron] of scheduleRules(groupSyncMinutes)) await jobs.schedule(queue, cron);
}
