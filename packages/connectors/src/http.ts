import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  DocumentTooLargeError,
  SourceUnreachableError,
  collectLimited,
} from '@yacrag/core';
import { publicFetch, type DomainRules } from './net-guard.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * fetch with throttling rules of the sources (FR-CON-12): honours `Retry-After` on 429/503, exponential backoff
 * on network errors; network failure ends as "unreachable", never as a deletion.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  opts: {
    retries?: number;
    label?: string;
    /** Only public addresses (sources of workspace admins). */
    publicOnly?: boolean;
    /** Domain lists for `publicOnly`. */
    domains?: () => Promise<DomainRules>;
  } = {},
): Promise<Response> {
  const retries = opts.retries ?? 5;
  let delay = 1000;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      const req = { ...init, signal: init.signal ?? AbortSignal.timeout(60_000) };
      res = opts.publicOnly ? await publicFetch(url, req, await opts.domains?.()) : await fetch(url, req);
    } catch (e) {
      // A blocked or invalid address does not get better by waiting.
      if (e instanceof SourceUnreachableError) throw e;
      if (attempt >= retries)
        throw new SourceUnreachableError(`${opts.label ?? 'Quelle'} nicht erreichbar: ${(e as Error).message}`);
      await sleep(delay);
      delay = Math.min(delay * 2, 60_000);
      continue;
    }
    if ((res.status === 429 || res.status === 503 || res.status === 502) && attempt < retries) {
      await res.body?.cancel().catch(() => undefined);
      const ra = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 120_000) : delay);
      delay = Math.min(delay * 2, 60_000);
      continue;
    }
    return res;
  }
}

/**
 * Reads a response body up to `max` bytes. Refuses early on `Content-Length`, and stops (cancelling the stream)
 * as soon as more arrives, since the header may be missing or lie. Counts decoded bytes, so gzip bombs stop too.
 * With `truncate` the first `max` bytes are returned instead of an error (robots.txt).
 */
export async function readBodyLimited(
  res: Response,
  max: number,
  label: string,
  opts: { truncate?: boolean } = {},
): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length'));
  if (!opts.truncate && Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new DocumentTooLargeError(label, declared, max);
  }
  if (!res.body) return Buffer.alloc(0);
  if (!opts.truncate) return collectLimited(res.body, max, label);
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of res.body) {
    const take = Math.min(c.byteLength, max - n);
    parts.push(Buffer.from(c.buffer, c.byteOffset, take));
    n += take;
    if (n >= max) break; // leaving the loop cancels the stream
  }
  return Buffer.concat(parts, n);
}

/** JSON of a response, at most `max` bytes (API pages of BookStack and Graph carry document content). */
export async function readJsonLimited<T>(res: Response, label: string, max = DEFAULT_MAX_DOCUMENT_BYTES): Promise<T> {
  return JSON.parse((await readBodyLimited(res, max, label)).toString('utf8')) as T;
}

/** Throws "unreachable" (with re-auth flag on 401/403) for a failed response. */
export async function ensureOk(res: Response, label: string): Promise<Response> {
  if (res.ok) return res;
  const body = (await readBodyLimited(res, 4096, label, { truncate: true }).catch(() => Buffer.alloc(0)))
    .toString('utf8')
    .slice(0, 300);
  throw new SourceUnreachableError(`${label}: HTTP ${res.status} ${body}`, res.status === 401 || res.status === 403);
}
