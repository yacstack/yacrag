import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { englishErrorMessage } from '@yacrag/shared';

/**
 * Every literal error message the services and the API write has an English text in the catalog
 * (`packages/shared/src/error-messages.ts`). Messages built at run time from other errors (Zod, connectors) are out of
 * scope; they pass through unchanged.
 */
const ROOT = join(import.meta.dirname, '..', '..', '..');
const DIRS = ['packages/services/src', 'apps/api/src'];

const LITERAL = String.raw`(?:'([^'\n]*)'|\x60([^\x60]*)\x60)`;
const CALLS = [
  new RegExp(String.raw`notFound\(\s*${LITERAL}\s*\)`, 'g'),
  new RegExp(String.raw`badRequest\(\s*${LITERAL}`, 'g'),
  new RegExp(String.raw`forbidden\(\s*'[^']*'\s*,\s*${LITERAL}`, 'g'),
  new RegExp(String.raw`ServiceError\(\s*\d+\s*,\s*'[^']*'\s*,\s*${LITERAL}`, 'g'),
  new RegExp(String.raw`errorJson\(\s*\w+\s*,\s*'[^']*'\s*,\s*${LITERAL}`, 'g'),
  new RegExp(String.raw`localizeError\(\s*${LITERAL}`, 'g'),
  // Defaults of the helpers in errors.ts.
  new RegExp(String.raw`(?:what|message)\s*=\s*${LITERAL}\)\s*=>\s*new ServiceError`, 'g'),
];

/** The literal messages of one source text; `${…}` becomes a sample value, so templates are checked as written. */
function literalMessages(src: string): string[] {
  const out: string[] = [];
  for (const re of CALLS)
    for (const m of src.matchAll(re)) out.push((m[1] ?? m[2] ?? '').replace(/\$\{[^}]*\}/g, 'X1'));
  return out;
}

function sourceMessages(): Map<string, string> {
  const found = new Map<string, string>();
  for (const dir of DIRS)
    for (const file of readdirSync(join(ROOT, dir))) {
      if (!file.endsWith('.ts')) continue;
      for (const message of literalMessages(readFileSync(join(ROOT, dir, file), 'utf8')))
        found.set(message, `${dir}/${file}`);
    }
  return found;
}

describe('error message catalog', () => {
  it('finds the messages it should check', () => {
    const all = sourceMessages();
    expect(all.size).toBeGreaterThan(60);
    expect(all.has('Seite nicht gefunden')).toBe(true);
    expect(all.has('Nicht gefunden')).toBe(true);
    expect(all.has('Zu viele Anfragen, bitte in X1 s erneut versuchen')).toBe(true);
  });

  it('has an English text for every literal message of the services and the API', () => {
    const missing = [...sourceMessages()]
      .filter(([m]) => m.trim() && englishErrorMessage(m) === null)
      .map(([m, f]) => `${f}: ${m}`);
    expect(missing).toEqual([]);
  });
});
