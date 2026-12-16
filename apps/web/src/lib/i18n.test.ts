import { describe, expect, it } from 'vitest';
import { fmtDate, fmtDuration, fmtNumber, positionLabel, sourceLabel, statusLabel } from './format';
import { defineMessages, detectLocale, getLocale, msg, setLocale } from './i18n';

describe('detectLocale', () => {
  it('prefers the stored choice', () => {
    expect(detectLocale('en', ['de-DE'])).toBe('en');
    expect(detectLocale('de', ['en-US'])).toBe('de');
  });

  it('falls back to the first supported browser language, then English', () => {
    expect(detectLocale(null, ['de-AT', 'en'])).toBe('de');
    expect(detectLocale('fr', ['fr-FR', 'en-GB'])).toBe('en');
    expect(detectLocale(null, ['fr-FR', 'it'])).toBe('en');
    expect(detectLocale(null, [])).toBe('en');
  });
});

describe('messages and formatters follow the language', () => {
  const M = defineMessages({
    de: { hello: 'Hallo', hits: (n: number) => `${n} Treffer` },
    en: { hello: 'Hello', hits: (n: number) => `${n} results` },
  });

  it('switches texts, labels and formats', () => {
    const before = getLocale();
    try {
      setLocale('de');
      expect(msg(M).hello).toBe('Hallo');
      expect(msg(M).hits(3)).toBe('3 Treffer');
      expect(sourceLabel('web')).toBe('Webseite');
      expect(statusLabel('archived')).toBe('archiviert');
      expect(positionLabel({ page: 4 })).toBe('S. 4');
      expect(fmtDuration('2026-01-01T00:00:00Z', null)).toBe('läuft');
      expect(fmtNumber(1234.5)).toBe('1.234,5');
      expect(fmtDate('2026-03-09T12:00:00Z')).toBe('09.03.2026');

      setLocale('en');
      expect(msg(M).hello).toBe('Hello');
      expect(msg(M).hits(3)).toBe('3 results');
      expect(sourceLabel('web')).toBe('Website');
      expect(statusLabel('archived')).toBe('archived');
      expect(positionLabel({ page: 4 })).toBe('p. 4');
      expect(fmtDuration('2026-01-01T00:00:00Z', null)).toBe('running');
      expect(fmtNumber(1234.5)).toBe('1,234.5');
      expect(fmtDate('2026-03-09T12:00:00Z')).toBe('09/03/2026');

      expect(sourceLabel('unknown-type')).toBe('unknown-type');
    } finally {
      setLocale(before);
    }
  });
});
