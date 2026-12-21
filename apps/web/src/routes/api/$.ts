import { createFileRoute } from '@tanstack/react-router';
import { getRequestIP } from '@tanstack/react-start/server';
import { localizeError, preferredLocale } from '@yacrag/shared';

/**
 * Forwards every `/api/*` request to the API (`API_INTERNAL_URL`), in dev and in production, so the browser only
 * ever talks to the web origin and the session cookie stays first-party.
 *
 * - Request and response bodies are streamed (chat SSE, uploads up to 26 MB), nothing is buffered.
 * - Redirects are passed back untouched (`redirect: 'manual'`): the OIDC round trip must happen in the browser.
 * - Repeated `Set-Cookie` headers stay separate.
 * - The client IP is appended to `X-Forwarded-For` (the login throttle keys on it).
 */
const API_URL = process.env.API_INTERNAL_URL || 'http://localhost:3011';

/** Hop-by-hop headers (RFC 9110 7.6.1) are not forwarded in either direction. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
  // curl and other clients send `Expect: 100-continue` for large uploads; Node's fetch refuses that header.
  'expect',
]);

function clientIp(): string | undefined {
  try {
    return getRequestIP() ?? undefined;
  } catch {
    return undefined;
  }
}

async function proxy(request: Request): Promise<Response> {
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, API_URL);

  const headers = new Headers();
  request.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key)) headers.append(key, value);
  });
  // Node's fetch would decompress silently and leave `content-encoding` behind; ask for plain bytes instead.
  headers.set('accept-encoding', 'identity');
  const ip = clientIp();
  if (ip) {
    const prior = request.headers.get('x-forwarded-for');
    headers.set('x-forwarded-for', prior ? `${prior}, ${ip}` : ip);
  }
  if (!headers.has('x-forwarded-proto')) headers.set('x-forwarded-proto', incoming.protocol.replace(':', ''));
  if (!headers.has('x-forwarded-host')) headers.set('x-forwarded-host', incoming.host);

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: hasBody ? request.body : undefined,
      redirect: 'manual',
      signal: request.signal,
      // Required by Node's fetch when the body is a stream.
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
  } catch (e) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    const err = e as Error & { cause?: { message?: string; code?: string } };
    console.error(
      'api proxy: upstream failed',
      target.origin,
      err.message,
      err.cause?.code ?? '',
      err.cause?.message ?? '',
    );
    // Same language rule as the API's own errors: German unless the caller asks for English.
    const locale = preferredLocale(request.headers.get('accept-language'));
    return Response.json(
      { error: 'upstream_unreachable', message: localizeError('API nicht erreichbar', locale) },
      { status: 502, headers: { 'content-language': locale, vary: 'Accept-Language' } },
    );
  }

  const out = new Headers();
  upstream.headers.forEach((value, key) => {
    if (key !== 'set-cookie' && (!HOP_BY_HOP.has(key) || key === 'content-length')) out.append(key, value);
  });
  // Each cookie as its own header line; joining them with commas would break expiry dates.
  for (const cookie of upstream.headers.getSetCookie()) out.append('set-cookie', cookie);
  if (upstream.headers.get('content-type')?.startsWith('text/event-stream')) {
    out.set('cache-control', 'no-cache, no-transform');
    out.set('x-accel-buffering', 'no');
  }
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}

const handler = ({ request }: { request: Request }) => proxy(request);

export const Route = createFileRoute('/api/$')({
  server: {
    handlers: {
      GET: handler,
      HEAD: handler,
      POST: handler,
      PUT: handler,
      PATCH: handler,
      DELETE: handler,
      OPTIONS: handler,
    },
  },
});
