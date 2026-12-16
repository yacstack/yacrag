import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DOCUMENT_TYPE_LABELS,
  DocumentTypeLabels,
  ERROR_MESSAGES_EN,
  documentTypeLabel,
  englishErrorMessage,
  localizeError,
  preferredLocale,
  requestedLocale,
} from '../src/index.ts';

describe('Accept-Language', () => {
  it('picks German or English by q-value, else none', () => {
    expect(requestedLocale(undefined)).toBeNull();
    expect(requestedLocale('')).toBeNull();
    expect(requestedLocale('fr-FR, it;q=0.8, *;q=0.1')).toBeNull();
    expect(requestedLocale('en')).toBe('en');
    expect(requestedLocale('de-AT')).toBe('de');
    expect(requestedLocale('en-US,en;q=0.9,de;q=0.8')).toBe('en');
    expect(requestedLocale('fr, de;q=0.5, en;q=0.7')).toBe('en');
    expect(requestedLocale('en;q=0, de;q=0.3')).toBe('de');
    // Ties keep the order of the header.
    expect(requestedLocale('de, en')).toBe('de');
    expect(requestedLocale('EN-gb ; q=1')).toBe('en');
  });

  it('defaults to German', () => {
    expect(preferredLocale(null)).toBe('de');
    expect(preferredLocale('fr')).toBe('de');
    expect(preferredLocale('en-GB')).toBe('en');
  });
});

describe('error messages', () => {
  it('translates exact texts and texts with placeholders', () => {
    expect(localizeError('Seite nicht gefunden', 'en')).toBe('Page not found');
    expect(localizeError('Unter „handbuch/vpn“ gibt es schon eine Seite', 'en')).toBe(
      'There is already a page at “handbuch/vpn”',
    );
    expect(localizeError('Zu viele Anfragen, bitte in 12 s erneut versuchen', 'en')).toBe(
      'Too many requests, please try again in 12 s',
    );
    expect(localizeError('Antwort fehlgeschlagen: timeout', 'en')).toBe('Answer failed: timeout');
    expect(localizeError('Antwort fehlgeschlagen', 'en')).toBe('Answer failed');
  });

  it('keeps German, and unknown texts, as they are', () => {
    expect(localizeError('Seite nicht gefunden', 'de')).toBe('Seite nicht gefunden');
    expect(localizeError('Something the catalog does not know', 'en')).toBe('Something the catalog does not know');
    expect(englishErrorMessage('Seite nicht gefunden.')).toBeNull();
  });

  it('has unique German texts and the same placeholders on both sides', () => {
    const de = ERROR_MESSAGES_EN.map(([x]) => x);
    expect(new Set(de).size).toBe(de.length);
    const slots = (s: string) =>
      [...s.matchAll(/\{\d+\}/g)]
        .map((m) => m[0])
        .sort()
        .join();
    for (const [g, e] of ERROR_MESSAGES_EN) expect(slots(e), g).toBe(slots(g));
  });
});

describe('document type labels', () => {
  it('shows the label of the language, else the stored name', () => {
    expect(documentTypeLabel('Richtlinie', 'en', DEFAULT_DOCUMENT_TYPE_LABELS)).toBe('Policy');
    expect(documentTypeLabel('Richtlinie', 'de', DEFAULT_DOCUMENT_TYPE_LABELS)).toBe('Richtlinie');
    expect(documentTypeLabel('Handbuch', 'en', DEFAULT_DOCUMENT_TYPE_LABELS)).toBe('Handbuch');
    expect(documentTypeLabel('Manual', 'de', { Manual: { de: 'Handbuch', en: ' ' } })).toBe('Handbuch');
    expect(documentTypeLabel('Manual', 'en', { Manual: { de: 'Handbuch', en: ' ' } })).toBe('Manual');
    expect(documentTypeLabel('Manual', 'en', null)).toBe('Manual');
  });

  it('validates the setting', () => {
    expect(DocumentTypeLabels.safeParse({ Vertrag: { en: 'Contract' } }).success).toBe(true);
    expect(DocumentTypeLabels.safeParse({ Vertrag: { en: 'x'.repeat(101) } }).success).toBe(false);
    expect(DocumentTypeLabels.safeParse({ Vertrag: 'Contract' }).success).toBe(false);
  });
});
