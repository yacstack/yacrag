/** Structured JSON logs (NFR-10). Never log passwords, tokens or addresses. */
type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
let min: Level = (process.env.LOG_LEVEL as Level) ?? 'info';

export function setLogLevel(l: Level) {
  min = l;
}

/** Removes e-mail addresses and bearer tokens from free text before it reaches a log. */
export const scrub = (s: string) =>
  s
    // Starts only at a word boundary and keeps the dots out of the domain labels: without that, a long word without `@`
    // is rescanned from every character (quadratic, ReDoS).
    // Every match starts at a separator and parts exclude separators, so matching stays linear.
    .replace(
      /(?<![^\s"'<>@,;&?=|/()[\]{}:])[^\s"'<>@,;&?=|/()[\]{}:]+@[^\s"'<>@,;&?=|/()[\]{}:.]+(?:\.[^\s"'<>@,;&?=|/()[\]{}:.]+)*\.[a-z]{2,}/gi,
      '<address>',
    )
    .replace(/(kb_sk_)[A-Za-z0-9_-]+/g, '$1…')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/g, 'Bearer …');

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}) {
  if (ORDER[level] < ORDER[min]) return;
  const out: Record<string, unknown> = { t: new Date().toISOString(), level, msg };
  for (const [k, v] of Object.entries(fields))
    out[k] = typeof v === 'string' ? scrub(v) : v instanceof Error ? scrub(v.message) : v;
  (level === 'error' ? console.error : console.log)(JSON.stringify(out));
}
