import { describe, expect, it } from 'vitest';
import { trimChars, wikiSlug, withoutTrailingSlashes } from '../src/index.ts';

/** Runs `fn` and fails if it takes longer than `ms`: a quadratic regex needs seconds on these inputs. */
function fast<T>(fn: () => T, ms = 250): T {
  const start = performance.now();
  const out = fn();
  expect(performance.now() - start).toBeLessThan(ms);
  return out;
}

describe('trimChars', () => {
  it('trims the given characters from both ends, one end, or not at all', () => {
    expect(trimChars('--a-b--', '-')).toBe('a-b');
    expect(trimChars('/x/', '/', 'start')).toBe('x/');
    expect(trimChars('/x/', '/', 'end')).toBe('/x');
    expect(trimChars('..a.', '.')).toBe('a');
    expect(trimChars('----', '-')).toBe('');
    expect(trimChars('', '-')).toBe('');
    expect(trimChars('abc', '-')).toBe('abc');
  });

  it('withoutTrailingSlashes keeps the rest of the URL', () => {
    expect(withoutTrailingSlashes('https://x.example/api///')).toBe('https://x.example/api');
    expect(withoutTrailingSlashes('https://x.example')).toBe('https://x.example');
  });

  it('stays linear on long runs (no ReDoS)', () => {
    const run = '-'.repeat(100_000);
    expect(fast(() => trimChars(`${run}a${run}b`, '-'))).toBe(`a${run}b`);
    expect(fast(() => withoutTrailingSlashes(`${'/'.repeat(100_000)}a`))).toHaveLength(100_001);
    expect(fast(() => trimChars(`a${run}b`, '-'))).toHaveLength(100_002);
  });
});

describe('wikiSlug', () => {
  it('builds the slug as before', () => {
    expect(wikiSlug('Urlaub & Reisen')).toBe('urlaub-reisen');
    expect(wikiSlug('  -Über uns- ')).toBe('ueber-uns');
    expect(wikiSlug('!!!')).toBe('seite');
  });

  it('stays linear on long runs of separators', () => {
    expect(fast(() => wikiSlug(`${'-'.repeat(100_000)}a`))).toBe('a');
  });
});
