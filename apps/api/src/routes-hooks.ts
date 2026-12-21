import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { LoginThrottle, clientOf } from '@yacrag/auth';
import { HookService, ServiceError, type GraphNotification, type Runtime } from '@yacrag/services';
import { errorJson, type Env } from './http.ts';

/**
 * Incoming webhooks, outside the session and key check of `/api/*` (app.ts skips `/api/hooks/`):
 *
 * - `POST /api/hooks/sources/:id` with the source's webhook token in `Authorization` (`Bearer <token>` or the bare
 *   token, as MinIO sends it) starts a sync. For S3 bucket notifications, CI jobs, n8n and the like.
 * - `POST /api/hooks/graph/:id` receives Microsoft Graph change notifications of a SharePoint source with push,
 *   including the `validationToken` handshake when the worker creates a subscription.
 *
 * Both answer fast and only queue a sync; the request body is never trusted beyond that.
 */
export function hookRoutes(rt: Runtime) {
  const hooks = new HookService(rt);
  const throttle = new LoginThrottle(20, 15 * 60 * 1000);
  const r = new Hono<Env>();
  r.use(
    '/api/hooks/*',
    bodyLimit({ maxSize: 256 * 1024, onError: (c) => errorJson(c, 'too_large', 'Body zu groß', 413) }),
  );

  r.post('/api/hooks/sources/:id', async (c) => {
    const client = clientOf(c.req.header('x-forwarded-for'), rt.c.TRUSTED_PROXY_HOPS);
    if (throttle.blocked(client))
      throw new ServiceError(429, 'throttled', 'Zu viele Fehlversuche, bitte 15 Minuten warten');
    const auth = c.req.header('authorization')?.trim() ?? '';
    const token = auth.replace(/^Bearer\s+/i, '') || null;
    try {
      const res = await hooks.source(c.req.param('id'), token);
      throttle.succeed(client);
      return c.json(res, 202);
    } catch (e) {
      if (e instanceof ServiceError && e.status === 401) throttle.fail(client);
      throw e;
    }
  });

  r.post('/api/hooks/graph/:id', async (c) => {
    const id = c.req.param('id');
    // Subscription handshake: echo the token as plain text within 10 s, only for sources that want push.
    const validationToken = c.req.query('validationToken');
    if (validationToken !== undefined) {
      if (!(await hooks.graphEnabled(id))) return errorJson(c, 'not_found', 'Unbekannter Pfad', 404);
      return c.text(validationToken, 200);
    }
    const payload = (await c.req.json().catch(() => ({}))) as { value?: unknown };
    const items = Array.isArray(payload.value) ? (payload.value as GraphNotification[]).slice(0, 1000) : [];
    await hooks.graph(id, items);
    // Graph wants 2xx within 3 s, also for notifications we drop; anything else makes it retry and throttle.
    return c.body(null, 202);
  });

  return r;
}
