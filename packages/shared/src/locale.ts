/**
 * Languages the API answers in (error messages, fixed chat texts). German is the default: callers that send no
 * `Accept-Language`, or none naming German or English, get German as before.
 */
export const API_LOCALES = ['de', 'en'] as const;
export type ApiLocale = (typeof API_LOCALES)[number];
export const DEFAULT_API_LOCALE: ApiLocale = 'de';

export const isApiLocale = (v: unknown): v is ApiLocale =>
  typeof v === 'string' && (API_LOCALES as readonly string[]).includes(v);

/**
 * The language an `Accept-Language` header asks for, or null if it names neither German nor English (or is missing).
 * Highest q-value wins, ties keep the header's order; `de-AT` counts as `de`, `*` and `q=0` are ignored.
 */
export function requestedLocale(header: string | null | undefined): ApiLocale | null {
  if (!header) return null;
  let best: { locale: ApiLocale; q: number } | null = null;
  for (const part of header.split(',')) {
    const [tag = '', ...params] = part.trim().split(';');
    const base = tag.trim().toLowerCase().split('-')[0];
    if (!isApiLocale(base)) continue;
    const qParam = params.map((x) => x.trim()).find((x) => x.startsWith('q='));
    const q = qParam ? Number(qParam.slice(2)) : 1;
    if (!Number.isFinite(q) || q <= 0) continue;
    if (!best || q > best.q) best = { locale: base, q };
  }
  return best?.locale ?? null;
}

/** The language to answer in: the one the header asks for, else German. */
export function preferredLocale(header: string | null | undefined): ApiLocale {
  return requestedLocale(header) ?? DEFAULT_API_LOCALE;
}
