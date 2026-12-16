import { describe, expect, it } from 'vitest';
import { APP_NAME, formatPageTitle } from './page-title';

describe('formatPageTitle', () => {
  it('puts the most specific part first and the product name last', () => {
    expect(formatPageTitle(['Handbuch', 'Dokument'])).toBe('Handbuch – Dokument – yacRag');
  });

  it('drops empty, blank and repeated parts and collapses whitespace', () => {
    expect(formatPageTitle([null, undefined, false, '  ', 'Wiki', 'Wiki'])).toBe('Wiki – yacRag');
    expect(formatPageTitle(['  Mein\n  Chat ', 'Chat'])).toBe('Mein Chat – Chat – yacRag');
  });

  it('is the product name alone without parts and never repeats it', () => {
    expect(formatPageTitle([])).toBe(APP_NAME);
    expect(formatPageTitle([APP_NAME, 'Suche'])).toBe('Suche – yacRag');
  });
});
