import { createRagDb, migrateRag, type RagDb } from './client.ts';
import { PgDocumentStore } from './documents.ts';
import { createPgJobQueue, type JobQueue } from './jobs.ts';
import { PgRetriever } from './retriever.ts';
import { PgPushStore, PgSyncStateStore, PgTaskStore } from './state.ts';
import type { PublicOf } from './types.ts';

/*
 * The RAG backend: stores, retriever and job queue behind interfaces. Today only Postgres (pgvector, pg_textsearch,
 * pg-boss); the contracts are the public members of the Postgres classes, so a second backend (SQLite for yacRag
 * Local) implements exactly these. Code outside db-rag uses only these types, never a driver type.
 */

export type DocumentStore = PublicOf<PgDocumentStore>;
export type Retriever = PublicOf<PgRetriever>;
export type SyncStateStore = PublicOf<PgSyncStateStore>;
export type PushStore = PublicOf<PgPushStore>;
export type TaskStore = PublicOf<PgTaskStore>;

/** Kinds of RAG backends, picked by the scheme of RAG_DATABASE_URL. */
export type RagBackendKind = 'postgres';

export interface RagBackend {
  readonly kind: RagBackendKind;
  readonly docs: DocumentStore;
  readonly retriever: Retriever;
  readonly state: SyncStateStore;
  readonly push: PushStore;
  readonly tasks: TaskStore;
  /**
   * Applies pending migrations. Fails if the embedding dimension differs from the one the store was created with:
   * a model change needs a re-embed, not a silent mismatch.
   */
  migrate(dims: number, log?: (msg: string) => void): Promise<void>;
  /** Starts the job queue on the same database. `supervise` and `schedule` only in the worker. */
  createJobQueue(opts?: { supervise?: boolean; schedule?: boolean }): Promise<JobQueue>;
  /** Throws if the database does not answer (health check, worker heartbeat). */
  ping(): Promise<void>;
  close(): Promise<void>;
}

/** The backend kind of a RAG_DATABASE_URL; throws for an unknown scheme. */
export function ragBackendKind(url: string): RagBackendKind {
  if (/^postgres(ql)?:\/\//i.test(url)) return 'postgres';
  throw new Error('RAG_DATABASE_URL: unsupported scheme (expected postgres://)');
}

/** RAG backend on Postgres. `db` is exposed for tests and tools that need SQL of their own. */
export class PgRagBackend implements RagBackend {
  readonly kind = 'postgres' as const;
  readonly docs: PgDocumentStore;
  readonly retriever: PgRetriever;
  readonly state: PgSyncStateStore;
  readonly push: PgPushStore;
  readonly tasks: PgTaskStore;

  constructor(
    readonly db: RagDb,
    private readonly url: string,
  ) {
    this.docs = new PgDocumentStore(db);
    this.retriever = new PgRetriever(db);
    this.state = new PgSyncStateStore(db);
    this.push = new PgPushStore(db);
    this.tasks = new PgTaskStore(db);
  }

  migrate(dims: number, log?: (msg: string) => void) {
    return migrateRag(this.db, dims, log);
  }

  createJobQueue(opts: { supervise?: boolean; schedule?: boolean } = {}) {
    return createPgJobQueue(this.url, opts);
  }

  async ping() {
    await this.db.pool.query('SELECT 1');
  }

  close() {
    return this.db.close();
  }
}

/** Opens the RAG backend named by the URL scheme. `max`: connection pool size where the backend has one. */
export function createRagBackend(url: string, opts: { max?: number } = {}): RagBackend {
  switch (ragBackendKind(url)) {
    case 'postgres':
      return new PgRagBackend(createRagDb(url, opts), url);
  }
}
