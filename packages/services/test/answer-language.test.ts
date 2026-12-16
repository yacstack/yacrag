import { describe, expect, it } from 'vitest';
import { answerLanguageInstruction, answerLanguageOf, answerLocale, systemPrompt } from '../src/chat.ts';

describe('answer language (FR-CHT-07, FR-CHT-11)', () => {
  it('reads the preference, unknown values count as auto', () => {
    expect(answerLanguageOf('de')).toBe('de');
    expect(answerLanguageOf('en')).toBe('en');
    expect(answerLanguageOf('auto')).toBe('auto');
    expect(answerLanguageOf(undefined)).toBe('auto');
    expect(answerLanguageOf('fr')).toBe('auto');
  });

  it('an explicit choice names the language and wins over the texts above', () => {
    const en = answerLanguageInstruction('en', 'de');
    expect(en).toContain('immer auf Englisch');
    expect(en).toContain('geht allen Angaben oben zur Sprache vor');
    expect(answerLanguageInstruction('de', null)).toContain('immer auf Deutsch');
  });

  it('auto follows the question and falls back to the UI language', () => {
    const withUi = answerLanguageInstruction('auto', 'en');
    expect(withUi).toContain('in der Sprache der Frage');
    expect(withUi).toContain('Sofern oben nichts anderes zur Sprache steht');
    expect(withUi).toContain('antworte auf Englisch');
    expect(answerLanguageInstruction('auto', null)).not.toContain('antworte auf');
  });

  it('fixed texts: the choice, else the language of the question, else the UI language, else German', () => {
    expect(answerLocale('en', 'Wie beantrage ich meinen Urlaub im Personalportal?', 'de')).toBe('en');
    expect(answerLocale('auto', 'How do I request my holidays in the staff portal?', 'de')).toBe('en');
    expect(answerLocale('auto', 'Wo finde ich die Richtlinie für Dienstreisen und wie rechne ich sie ab?', 'en')).toBe(
      'de',
    );
    expect(answerLocale('auto', 'VPN?', 'en')).toBe('en');
    expect(answerLocale('auto', 'VPN?', null)).toBe('de');
  });

  it('puts the language paragraph last, also without other prompts', () => {
    expect(systemPrompt('', '', 'L')).toBe('L');
    expect(systemPrompt('Base', null, 'L')).toBe('Base\n\nL');
    const all = systemPrompt('Base', 'Formal', 'L');
    expect(all.startsWith('Base\n\nAnweisungen dieses Workspace')).toBe(true);
    expect(all.endsWith('</workspace-anweisungen>\n\nL')).toBe(true);
    // Without a language paragraph nothing changes.
    expect(systemPrompt('Base', 'Formal')).toBe(systemPrompt('Base', 'Formal', ''));
    expect(systemPrompt(null, null)).toBe('');
  });
});
