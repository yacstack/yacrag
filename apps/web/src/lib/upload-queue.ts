/** One file of an upload run and how far it got. */
export interface UploadItem {
  name: string;
  size: number;
  loaded: number;
  state: 'waiting' | 'running' | 'done' | 'failed' | 'skipped';
  error?: string;
}

export interface UploadSummary {
  files: number;
  done: number;
  failed: number;
  skipped: number;
  /** Bytes sent of all files that are sent at all (failed and skipped ones count as finished). */
  loaded: number;
  bytes: number;
  /** 0–100. */
  percent: number;
  running: string[];
}

export function summarize(items: UploadItem[]): UploadSummary {
  let loaded = 0;
  let bytes = 0;
  for (const i of items) {
    bytes += i.size;
    loaded += i.state === 'done' || i.state === 'failed' || i.state === 'skipped' ? i.size : Math.min(i.loaded, i.size);
  }
  const count = (s: UploadItem['state']) => items.filter((i) => i.state === s).length;
  return {
    files: items.length,
    done: count('done'),
    failed: count('failed'),
    skipped: count('skipped'),
    loaded,
    bytes,
    percent: bytes ? Math.round((loaded / bytes) * 100) : items.length ? 100 : 0,
    running: items.filter((i) => i.state === 'running').map((i) => i.name),
  };
}

/** Runs `work` for every index with at most `concurrency` at a time; stops taking new ones once `signal` aborts. */
export async function runQueue(
  count: number,
  concurrency: number,
  work: (i: number) => Promise<void>,
  signal?: AbortSignal,
) {
  let next = 0;
  const worker = async () => {
    while (next < count && !signal?.aborted) {
      const i = next++;
      await work(i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, count) }, worker));
}

/** One uploaded file whose indexing the upload bar follows (ingest job of the source „Uploads“). */
export interface IndexItem {
  jobId: string;
  workspaceId: string;
  name: string;
  state: 'waiting' | 'running' | 'done' | 'failed' | 'unknown';
  /** Error of the last attempt; on `waiting` the job is retried. */
  message: string | null;
}

export const indexOpen = (i: Pick<IndexItem, 'state'>) => i.state === 'waiting' || i.state === 'running';

export interface IndexSummary {
  files: number;
  /** Indexed, or no longer known (counts as finished). */
  done: number;
  failed: number;
  /** Waiting again after a failed attempt. */
  retrying: number;
  percent: number;
  running: string[];
}

export function summarizeIndexing(items: IndexItem[]): IndexSummary {
  const done = items.filter((i) => i.state === 'done' || i.state === 'unknown').length;
  const failed = items.filter((i) => i.state === 'failed').length;
  return {
    files: items.length,
    done,
    failed,
    retrying: items.filter((i) => i.state === 'waiting' && i.message).length,
    percent: items.length ? Math.round(((done + failed) / items.length) * 100) : 0,
    running: items.filter((i) => i.state === 'running').map((i) => i.name),
  };
}

/** Takes over the states the API returned; `finished` counts the files that are no longer open since. */
export function mergeIndexStates(
  items: IndexItem[],
  states: { jobId: string; state: IndexItem['state']; message: string | null }[],
): { items: IndexItem[]; finished: number } {
  const by = new Map(states.map((s) => [s.jobId, s]));
  let finished = 0;
  const next = items.map((i) => {
    const s = by.get(i.jobId);
    if (!s || (s.state === i.state && s.message === i.message)) return i;
    if (indexOpen(i) && !indexOpen(s)) finished++;
    return { ...i, state: s.state, message: s.message };
  });
  return { items: next, finished };
}
