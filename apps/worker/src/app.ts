import { ExtractPool, loadConfig, log, startTracing, type Config } from '@yacrag/core';
import {
  QUEUES,
  SYNC_TIMEOUT_SECONDS,
  type CleanupJob,
  type IngestJob,
  type PushJob,
  type SyncJob,
  type TaskJob,
} from '@yacrag/db-rag';
import { resolveIdp } from '@yacrag/auth';
import { createRuntime, type Runtime } from '@yacrag/services';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extensions } from './ee.ts';
import { createHandlers } from './jobs.ts';

/**
 * Touched every 30 s while the database answers; the container health check reads its age (docker-compose.yml,
 * `/tmp/yacrag-worker-heartbeat` on Linux). Through tmpdir() so it also works on Windows.
 */
export const HEARTBEAT_FILE = join(tmpdir(), 'yacrag-worker-heartbeat');

export interface WorkerOptions {
  /** This bundle, started again as the extraction threads (see main.ts). */
  self: URL;
  threadFlag: Record<string, unknown>;
}

/**
 * Starts the job consumers for every queue on a runtime created with `supervise` and `schedule`. Returns `stop()`,
 * which ends the heartbeat and the extraction threads; the caller closes the runtime. A process that hosts API,
 * worker and MCP together (yacRag Local) calls this with its one runtime.
 */
export async function startWorker(rt: Runtime, opts: WorkerOptions): Promise<{ stop(): Promise<void> }> {
  const config = rt.c;
  // Text extraction off the event loop, with heap and time limits per document (EXTRACT_WORKERS=0: in-process).
  const pool =
    config.EXTRACT_WORKERS > 0
      ? new ExtractPool({
          entry: opts.self,
          workerData: opts.threadFlag,
          size: config.EXTRACT_WORKERS,
          timeoutMs: config.EXTRACT_TIMEOUT_SECONDS * 1000,
          maxMemoryMb: config.EXTRACT_MEMORY_MB,
        })
      : null;
  const h = createHandlers(rt, {
    extract: pool?.extract,
    validate: pool?.validate,
    maxDocumentBytes: config.MAX_DOCUMENT_MB * 1024 * 1024,
  });

  await rt.jobs.work(QUEUES.syncTick, {}, () => h.syncTick());
  await rt.jobs.work<SyncJob>(QUEUES.sync, { concurrency: 3 }, async (job) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), (SYNC_TIMEOUT_SECONDS - 60) * 1000);
    try {
      await h.sync(job.data, ac.signal);
    } finally {
      clearTimeout(timer);
    }
  });
  await rt.jobs.work<IngestJob>(QUEUES.ingest, { concurrency: 4 }, (job) => h.ingest(job.data));
  await rt.jobs.work<PushJob>(QUEUES.push, {}, (job) => h.push(job.data));
  await rt.jobs.work(QUEUES.groupSync, {}, () => h.groupSync());
  await rt.jobs.work<CleanupJob>(QUEUES.cleanup, {}, (job) => h.cleanup(job.data));
  await rt.jobs.work(QUEUES.retention, {}, () => h.retention());
  await rt.jobs.work<TaskJob>(QUEUES.task, { concurrency: 2 }, (job) => h.task(job.data));

  const beat = () =>
    rt.rag
      .ping()
      .then(() => writeFile(HEARTBEAT_FILE, new Date().toISOString()))
      .catch((e: Error) => log('warn', 'worker.heartbeat', { error: e }));
  await beat();
  const heartbeat = setInterval(beat, 30_000);
  log('info', 'worker.started', { queues: Object.values(QUEUES), extractThreads: config.EXTRACT_WORKERS });

  return {
    async stop() {
      clearInterval(heartbeat);
      await pool?.close();
    },
  };
}

/** Creates the runtime; the worker waits until the API has migrated the schema (it retries the start). */
async function createWorkerRuntime(config: Config): Promise<Runtime> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await createRuntime(config, { supervise: true, schedule: true, poolSize: 10, ext: extensions });
    } catch (e) {
      if (attempt >= 30) throw e;
      log('warn', 'worker.waiting', { attempt, error: e as Error });
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

/** Worker process: job consumers for every queue, plus the cron schedules. Migrations are the API's job. */
export async function runWorker(self: URL, threadFlag: Record<string, unknown>) {
  const config = loadConfig();
  startTracing(config, 'worker');
  resolveIdp(config, extensions.idps); // a provider this build lacks ends the start here, not after the retries
  const rt = await createWorkerRuntime(config);
  const worker = await startWorker(rt, { self, threadFlag });

  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      log('info', 'worker.stopping', { sig });
      void Promise.all([worker.stop(), rt.close()]).then(() => process.exit(0));
    });
  }
}
