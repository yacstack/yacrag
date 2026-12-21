/**
 * Browser client for the platform API. Every call goes to the web origin (`/api/*`), which the web server forwards
 * to the API. Cookie auth: mutating calls carry `X-KB-Request: 1`, the API's CSRF guard. Every call sends the UI
 * language as `Accept-Language`, so error messages (and the fallback language of chat answers) follow it.
 */

import { defineMessages, getLocale, msg } from './i18n';

const M = defineMessages({
  de: {
    unreachable: 'Server nicht erreichbar. Bitte später erneut versuchen.',
    httpError: (status: number) => `Fehler ${status}`,
    unknown: 'Unbekannter Fehler',
  },
  en: {
    unreachable: 'Server not reachable. Please try again later.',
    httpError: (status: number) => `Error ${status}`,
    unknown: 'Unknown error',
  },
});

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** An error answer of the API (`{ error, message }`) or a network failure. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** JSON body; `FormData` and `Blob` are sent as they are. */
  body?: unknown;
  ifMatch?: string;
  /** Arrays repeat the key (`?a=1&a=2`). */
  query?: Record<string, string | number | boolean | string[] | undefined | null>;
  signal?: AbortSignal;
}

export function apiUrl(path: string, query?: RequestOptions['query']): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    if (Array.isArray(v)) for (const x of v) qs.append(k, x);
    else if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

/** Sends a request and returns the raw response; throws `ApiError` for non-2xx answers. */
export async function apiFetch(path: string, opts: RequestOptions = {}): Promise<Response> {
  const method = opts.method ?? 'GET';
  const headers = new Headers({ accept: 'application/json', 'accept-language': getLocale() });
  if (MUTATING.has(method)) headers.set('x-kb-request', '1');
  if (opts.ifMatch) headers.set('if-match', opts.ifMatch);
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData || opts.body instanceof Blob) body = opts.body;
  else if (opts.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(apiUrl(path, opts.query), {
      method,
      headers,
      body,
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'network', msg(M).unreachable);
  }
  if (!res.ok) throw await errorOf(res);
  return res;
}

export async function errorOf(res: Response): Promise<ApiError> {
  const data = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  const message = data?.message || msg(M).httpError(res.status);
  const err = new ApiError(res.status, data?.error ?? 'http_error', message);
  if (res.status === 401 && typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
    const next = window.location.pathname + window.location.search;
    window.location.assign(`/login?next=${encodeURIComponent(next)}`);
  }
  return err;
}

/** JSON call; `undefined` for 202/204 without body. */
export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await apiFetch(path, opts);
  if (res.status === 204 || res.status === 304) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** JSON call that also returns the ETag (wiki pages). */
export async function apiWithEtag<T>(
  path: string,
  opts: RequestOptions = {},
): Promise<{ data: T; etag: string | null }> {
  const res = await apiFetch(path, opts);
  return { data: (await res.json()) as T, etag: res.headers.get('etag') };
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return msg(M).unknown;
}

/**
 * Upload with progress: `fetch` reports no upload progress, so this one uses XMLHttpRequest with the same headers
 * and errors as `apiFetch`, and returns the JSON answer. `onProgress` gets the bytes sent so far.
 */
export function apiUpload<T = unknown>(
  path: string,
  body: FormData,
  opts: { method?: 'PUT' | 'POST'; onProgress?: (loaded: number) => void; signal?: AbortSignal } = {},
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(opts.method ?? 'PUT', path);
    xhr.withCredentials = true;
    xhr.setRequestHeader('accept', 'application/json');
    xhr.setRequestHeader('accept-language', getLocale());
    xhr.setRequestHeader('x-kb-request', '1');
    xhr.upload.onprogress = (e) => opts.onProgress?.(e.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300)
        return resolve((xhr.responseText ? JSON.parse(xhr.responseText) : undefined) as T);
      void errorOf(new Response(xhr.responseText || null, { status: xhr.status })).then(reject);
    };
    xhr.onerror = () => reject(new ApiError(0, 'network', msg(M).unreachable));
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    if (opts.signal) {
      if (opts.signal.aborted) return xhr.abort();
      opts.signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    xhr.send(body);
  });
}
