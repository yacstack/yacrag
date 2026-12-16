import { createMiddleware, createStart } from '@tanstack/react-start';
import { THEME_BOOT } from '@/lib/theme';

/** Base64 of the SHA-256 of `text` (Web Crypto, so this module needs no Node import). */
async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

let themeBootHash: Promise<string> | undefined;

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

/**
 * Content-Security-Policy of the HTML shell.
 * - Scripts: own origin, TanStack's inline hydration scripts by per-request nonce, the inline theme script by hash.
 * - Styles: `'unsafe-inline'`, because React writes `style` attributes into the server-rendered shell and the
 *   citation badges in sanitized Markdown carry a colour `style`.
 * - Images only from the own origin, `data:` and `blob:`: Markdown cannot make the browser fetch foreign URLs.
 * - `form-action 'self'`: every form in the app is handled in JS; OIDC login is a plain link to `/api/auth/login`.
 */
function contentSecurityPolicy(nonce: string, themeHash: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'sha256-${themeHash}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

/**
 * Security headers for everything the web server answers itself. `/api/*` is skipped: the proxy passes the
 * API's own headers (`secureHeaders`) through unchanged.
 * In dev (Vite HMR, inline React refresh preamble) there is no CSP; the other headers apply always.
 */
const securityHeaders = createMiddleware().server(async ({ next, pathname }) => {
  if (pathname === '/api' || pathname.startsWith('/api/')) return next();

  const csp = import.meta.env.DEV ? undefined : randomNonce();
  const result = await next(csp ? { context: { nonce: csp } } : undefined);

  const headers: Record<string, string> = {
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
  if (csp)
    headers['Content-Security-Policy'] = contentSecurityPolicy(csp, await (themeBootHash ??= sha256(THEME_BOOT)));

  try {
    for (const [k, v] of Object.entries(headers)) result.response.headers.set(k, v);
    return result;
  } catch {
    // Immutable headers (e.g. `Response.redirect`): copy the response.
    const response = new Response(result.response.body, result.response);
    for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
    return response;
  }
});

/**
 * The app is a client-rendered single-page app: the server only renders the HTML shell and forwards `/api/*`.
 * All data comes from the API with the user's cookie, so server rendering would add nothing but a second
 * code path for authentication.
 */
export const startInstance = createStart(() => ({ defaultSsr: false, requestMiddleware: [securityHeaders] }));
