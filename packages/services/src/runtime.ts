import { resolveIdp, type IdpProvider } from '@yacrag/auth';
import { createAppDb, type AppDb } from '@yacrag/db-app';
import { configureNetGuard } from '@yacrag/connectors';
import {
  createRagBackend,
  ensureSchedules,
  type DocumentStore,
  type JobQueue,
  type PushStore,
  type RagBackend,
  type Retriever,
  type SyncStateStore,
  type TaskStore,
} from '@yacrag/db-rag';
import {
  createEmbedder,
  createLlm,
  createMailer,
  createOcr,
  createReranker,
  createStorage,
  createTranscriber,
  log,
  setLogLevel,
  type Config,
  type Embedder,
  type LlmProvider,
  type Mailer,
  type OcrEngine,
  type Reranker,
  type Storage,
  type Transcriber,
} from '@yacrag/core';
import { NO_EXTENSIONS, type Extensions } from './extensions.ts';
import { ensureDefaultKbs } from './knowledge-bases.ts';
import { seedDefaults, syncSuperadmins } from './seed.ts';

/**
 * Everything a process (API, worker, MCP) needs, built once from the configuration. Only backend-neutral types:
 * the RAG backend, job queue and storage are picked by the configuration (yacRag Local plugs in here).
 */
export interface Runtime {
  c: Config;
  app: AppDb;
  rag: RagBackend;
  /** Shortcuts to the stores of `rag`. */
  docs: DocumentStore;
  retriever: Retriever;
  state: SyncStateStore;
  push: PushStore;
  tasks: TaskStore;
  storage: Storage;
  embedder: Embedder;
  /** Cross-encoder after the hybrid search; `available: false` = keep the fused order. */
  reranker: Reranker;
  /** The instance's language model (`LLM_MODEL`): tagging, summaries, analytics, query rewriting. */
  llm: LlmProvider;
  /** Another model of the same provider, e.g. the one chosen in the chat; cached per name. */
  llmFor(model: string): LlmProvider;
  ocr: OcrEngine;
  /** Speech to text for audio and video (`TRANSCRIPTION_*`); `available: false` = media without text. */
  transcriber: Transcriber;
  jobs: JobQueue;
  /** Outgoing mail (`SMTP_*`); `available: false` = no server set up. */
  mailer: Mailer;
  /** Source types and identity providers from outside the core. */
  ext: Extensions;
  /** The identity provider of `AUTH_PROVIDER`; null = none. */
  idp: IdpProvider | null;
  close(): Promise<void>;
}

export interface RuntimeOptions {
  /** Run migrations (RAG first, then app) and the first-start seed. The API does it at start; the worker and MCP wait for it. */
  migrate?: boolean;
  /** Job queue maintenance and cron; only the worker. */
  supervise?: boolean;
  schedule?: boolean;
  poolSize?: number;
  /** Source types and identity providers from outside the core (`loadExtensions`). */
  ext?: Extensions;
}

export async function createRuntime(c: Config, opts: RuntimeOptions = {}): Promise<Runtime> {
  setLogLevel(c.LOG_LEVEL);
  const ext = opts.ext ?? NO_EXTENSIONS;
  const idp = resolveIdp(c, ext.idps);
  configureNetGuard({
    hosts: [c.PUBLIC_URL, c.API_PUBLIC_URL, c.MCP_PUBLIC_URL].map((u) => new URL(u).hostname.replace(/^\[|\]$/g, '')),
    addresses: (c.SOURCE_OWN_ADDRESSES ?? '').split(/[\s,]+/).filter(Boolean),
  });
  const rag = createRagBackend(c.RAG_DATABASE_URL, { max: opts.poolSize ?? 10 });
  const app = createAppDb(c.APP_DATABASE_URL);
  if (opts.migrate) {
    await rag.migrate(c.EMBEDDING_DIMENSIONS, (m) => log('info', 'migrate.rag', { m }));
    await app.migrate();
    log('info', 'migrate.done', { dialect: app.sql.dialect });
    await seedDefaults(c, app);
    await ensureDefaultKbs(app);
    await syncSuperadmins(c, app);
  }
  const storage = createStorage(c);
  if (c.APP_STAGE === 'dev' || c.APP_STAGE === 'test' || c.S3_CREATE_BUCKET) {
    // S3 in the same stack may start a moment later than this process: try for about 30 s.
    for (let attempt = 1; ; attempt++) {
      try {
        await storage.prepare();
        break;
      } catch (e) {
        if (attempt >= 10) {
          log('warn', 'storage.bucket', { error: e as Error });
          break;
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }
  const llm = createLlm(c);
  const llms = new Map<string, LlmProvider>([[llm.model, llm]]);
  const jobs = await rag.createJobQueue({ supervise: opts.supervise ?? false, schedule: opts.schedule ?? false });
  if (opts.schedule) await ensureSchedules(jobs, c.GROUP_SYNC_MINUTES);
  return {
    c,
    app,
    rag,
    docs: rag.docs,
    retriever: rag.retriever,
    state: rag.state,
    push: rag.push,
    tasks: rag.tasks,
    storage,
    embedder: createEmbedder(c),
    reranker: createReranker(c),
    llm,
    llmFor(model: string) {
      let m = llms.get(model);
      if (!m) llms.set(model, (m = createLlm(c, model)));
      return m;
    },
    ocr: createOcr(c),
    transcriber: createTranscriber(c),
    jobs,
    mailer: createMailer(c),
    ext,
    idp,
    async close() {
      await jobs.stop().catch(() => undefined);
      await Promise.allSettled([rag.close(), app.close()]);
    },
  };
}
