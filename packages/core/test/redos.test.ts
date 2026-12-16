import { describe, expect, it } from 'vitest';
import { firstHeading, parseCategories, scrub } from '../src/index.ts';

/** Runs `fn` and fails if it takes longer than `ms`: a quadratic regex needs seconds on these inputs. */
function fast<T>(fn: () => T, ms = 250): T {
  const start = performance.now();
  const out = fn();
  expect(performance.now() - start).toBeLessThan(ms);
  return out;
}

const N = 100_000;

describe('firstHeading', () => {
  it('finds the first # heading', () => {
    expect(firstHeading('intro\n# Title  \ntext')).toBe('Title');
    expect(firstHeading('#\nnot a heading')).toBeUndefined();
    expect(firstHeading('## Sub\n# Main')).toBe('Main');
  });

  it('stays linear on long runs of blanks', () => {
    expect(fast(() => firstHeading(`# ${' '.repeat(N)}\n`))).toBeUndefined();
    expect(fast(() => firstHeading(`#${'\t'.repeat(N)}x`))).toBe('x');
    // The former push heading regex /^#\s+(.+?)\s*$/m needed seconds for this.
    expect(fast(() => firstHeading(`# a${' '.repeat(N)}b`))).toBe(`a${' '.repeat(N)}b`);
  });
});

describe('parseCategories', () => {
  it('stays linear on long runs of blanks', () => {
    expect(fast(() => parseCategories(`9)${' '.repeat(N)}\n1: Personal`, ['Personal'], 1, 'Sonstiges'))).toEqual([
      'Personal',
    ]);
    expect(fast(() => parseCategories(`9)a${' '.repeat(N)}b`, ['Personal'], 1, 'Sonstiges'))).toHaveLength(1);
  });
});

describe('scrub', () => {
  it('masks e-mail addresses, keys and bearer tokens', () => {
    expect(scrub('mail to a.b@example.org, done')).toBe('mail to <address>, done');
    expect(scrub('"x@sub.example.com"')).toBe('"<address>"');
    expect(scrub('mailto:a@example.org')).toBe('mailto:<address>');
    expect(scrub('key kb_sk_abc123 used')).toBe('key kb_sk_… used');
    expect(scrub('Authorization: Bearer abc.def')).toBe('Authorization: Bearer …');
    expect(scrub('no address here@all')).toBe('no address here@all');
    expect(scrub('a@b.de,c@d.de;e@f.de')).toBe('<address>,<address>;<address>');
    expect(scrub('to=a@b.de&cc=c@d.de')).toBe('to=<address>&cc=<address>');
    expect(scrub('mailto:a@b.de?cc=c@d.de')).toBe('mailto:<address>?cc=<address>');
    expect(scrub('failed for a@b.de:c@d.de')).toBe('failed for <address>:<address>');
    expect(scrub('https://u@example.org/p?mail=c@d.de')).toContain('mail=<address>');
  });

  it('stays linear on long words without an address', () => {
    expect(fast(() => scrub('!'.repeat(N)))).toHaveLength(N);
    expect(fast(() => scrub(`a@${'b.'.repeat(N / 2)}1`))).toContain('a@');
  });
});
