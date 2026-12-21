import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { Principal } from '@yacrag/auth';
import { ServiceError } from '@yacrag/services';
import { localizeError, preferredLocale, type ApiLocale } from '@yacrag/shared';

export type Env = { Variables: { principal: Principal | null; via: 'cookie' | 'bearer' | 'none' } };

/** The caller, or 401. */
export function who(c: Context<Env>): Principal {
  const p = c.get('principal');
  if (!p) throw new ServiceError(401, 'unauthorized', 'Nicht angemeldet');
  return p;
}

/**
 * For changes without a session: only the web app sends this header. A foreign site cannot, so it cannot sign a
 * visitor in to another account or act for them.
 */
export function fromApp(c: Context) {
  if (!c.req.header('x-kb-request')) throw new ServiceError(403, 'csrf', 'Header X-KB-Request fehlt');
}

/** Parses and validates a JSON body; 422 with readable messages otherwise. */
export async function body<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  const raw = await c.req.json().catch(() => undefined);
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError(422, 'invalid', z.prettifyError(r.error));
  return r.data;
}

export function query<S extends z.ZodType>(c: Context, schema: S): z.infer<S> {
  const r = schema.safeParse(c.req.query());
  if (!r.success) throw new ServiceError(422, 'invalid', z.prettifyError(r.error));
  return r.data;
}

export const uuid = (v: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))
    throw new ServiceError(404, 'not_found', 'Nicht gefunden');
  return v;
};

/** Language of the caller's messages: `Accept-Language` German or English, else German (the default before). */
export const localeOf = (c: Context): ApiLocale => preferredLocale(c.req.header('accept-language'));

/** An error answer `{ error, message }` with the message in the caller's language (`Content-Language`). */
export function errorJson(c: Context, error: string, message: string, status: ContentfulStatusCode) {
  const locale = localeOf(c);
  c.header('content-language', locale);
  c.header('vary', 'Accept-Language', { append: true });
  return c.json({ error, message: localizeError(message, locale) }, status);
}
