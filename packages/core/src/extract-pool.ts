import { Worker, parentPort } from 'node:worker_threads';
import type { Filetype } from '@yacrag/shared';
import { extractDocument } from './extract.ts';
import type { Extracted } from './types.ts';
import { validateFile, type Validation } from './validate.ts';

/**
 * Text extraction in worker threads (DoS hardening): a crafted PDF/Office/HTML file can at most use up one
 * thread's heap (`maxMemoryMb`) or time (`timeoutMs`); then that thread is terminated, the document fails, and
 * the next one gets a fresh thread. The event loop of the worker app stays free in any case.
 */
export interface ExtractPoolOptions {
  /** Script the threads run, e.g. the app bundle itself (`new URL(import.meta.url)`), or source with `eval`. */
  entry: URL | string;
  eval?: boolean;
  workerData?: unknown;
  /** Threads at most; more requests wait. */
  size: number;
  timeoutMs: number;
  maxMemoryMb: number;
}

export class ExtractTimeoutError extends Error {
  constructor(ms: number) {
    super(`Textextraktion abgebrochen: länger als ${Math.round(ms / 1000)} s`);
    this.name = 'ExtractTimeoutError';
  }
}

type Request =
  | { id: number; op: 'extract'; body: Uint8Array; filetype: Filetype; name: string }
  | { id: number; op: 'validate'; body: Uint8Array; name: string; declaredMime: string | null };
type Reply =
  | { id: number; ok: true; result: Extracted | Validation }
  | { id: number; ok: false; error: { name: string; message: string } };

export class ExtractPool {
  private readonly idle: Worker[] = [];
  private readonly waiting: (() => void)[] = [];
  private readonly all = new Set<Worker>();
  private running = 0;
  private seq = 0;

  constructor(private readonly opts: ExtractPoolOptions) {}

  /** Same signature as `extractDocument`, for `PipelineContext.extract`. */
  readonly extract = (body: Buffer, filetype: Filetype, name: string): Promise<Extracted> =>
    this.run({ id: ++this.seq, op: 'extract', body, filetype, name }) as Promise<Extracted>;

  /** Same signature as `validateFile`, for `PipelineContext.validate`: a crafted file can only take down a thread. */
  readonly validate = (body: Buffer, name: string, declaredMime?: string | null): Promise<Validation> =>
    this.run({ id: ++this.seq, op: 'validate', body, name, declaredMime: declaredMime ?? null }) as Promise<Validation>;

  private async run(req: Request): Promise<Extracted | Validation> {
    if (this.running >= this.opts.size) await new Promise<void>((r) => this.waiting.push(r));
    else this.running++;
    try {
      return await this.exec(req);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  async close() {
    await Promise.all([...this.all].map((w) => w.terminate()));
    this.all.clear();
    this.idle.length = 0;
  }

  private spawn(): Worker {
    const w = new Worker(this.opts.entry, {
      eval: this.opts.eval,
      workerData: this.opts.workerData,
      resourceLimits: { maxOldGenerationSizeMb: this.opts.maxMemoryMb, stackSizeMb: 4 },
    });
    w.unref();
    this.all.add(w);
    w.once('exit', () => {
      this.all.delete(w);
      const i = this.idle.indexOf(w);
      if (i >= 0) this.idle.splice(i, 1);
    });
    // An idle thread that fails is just dropped (exit above); a busy one rejects its request.
    w.on('error', () => undefined);
    return w;
  }

  private exec(req: Request): Promise<Extracted | Validation> {
    const w = this.idle.pop() ?? this.spawn();
    return new Promise<Extracted | Validation>((resolve, reject) => {
      let done = false;
      const finish = (keep: boolean, settle: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        w.off('message', onMessage);
        w.off('error', onError);
        w.off('exit', onExit);
        if (keep) this.idle.push(w);
        else void w.terminate();
        settle();
      };
      const onMessage = (m: Reply) => {
        if (m?.id !== req.id) return;
        if (m.ok) finish(true, () => resolve(m.result));
        else finish(true, () => reject(Object.assign(new Error(m.error.message), { name: m.error.name })));
      };
      const onError = (e: Error) =>
        finish(false, () =>
          reject(
            new Error(
              (e as { code?: string }).code === 'ERR_WORKER_OUT_OF_MEMORY'
                ? `Textextraktion abgebrochen: Speichergrenze ${this.opts.maxMemoryMb} MB erreicht`
                : `Textextraktion fehlgeschlagen: ${e.message}`,
            ),
          ),
        );
      const onExit = (code: number) =>
        finish(false, () => reject(new Error(`Textextraktion abgebrochen (Thread beendet, Code ${code})`)));
      const timer = setTimeout(
        () => finish(false, () => reject(new ExtractTimeoutError(this.opts.timeoutMs))),
        this.opts.timeoutMs,
      );
      w.on('message', onMessage);
      w.on('error', onError);
      w.on('exit', onExit);
      // A view into a larger buffer would clone all of it; send just the document.
      const body = req.body.byteLength === req.body.buffer.byteLength ? req.body : new Uint8Array(req.body);
      w.postMessage({ ...req, body });
    });
  }
}

/** Thread side of the pool: answers extraction and validation requests until the thread is terminated. */
export function serveExtractWorker(extract = extractDocument, validate = validateFile) {
  if (!parentPort) throw new Error('serveExtractWorker runs in a worker thread only');
  const port = parentPort;
  port.on('message', async (m: Request) => {
    let reply: Reply;
    try {
      const body = Buffer.from(m.body.buffer, m.body.byteOffset, m.body.byteLength);
      const result =
        m.op === 'validate' ? await validate(body, m.name, m.declaredMime) : await extract(body, m.filetype, m.name);
      reply = { id: m.id, ok: true, result };
    } catch (e) {
      reply = {
        id: m.id,
        ok: false,
        error: { name: (e as Error).name ?? 'Error', message: (e as Error).message ?? String(e) },
      };
    }
    try {
      port.postMessage(reply);
    } catch (e) {
      port.postMessage({
        id: m.id,
        ok: false,
        error: { name: 'DataCloneError', message: (e as Error).message },
      } satisfies Reply);
    }
  });
}
