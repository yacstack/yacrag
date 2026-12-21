import { describe, expect, it } from 'vitest';
import { accountMail, checkPassword, resetMail } from '../src/index.ts';

describe('password rule', () => {
  const ok = (p: string, email = 'anna.berg@example.com') => {
    try {
      checkPassword(p, email);
      return true;
    } catch {
      return false;
    }
  };
  it('accepts sentences, refuses short, common and address-like ones', () => {
    expect(ok('correct horse battery')).toBe(true);
    expect(ok('Anna.berg mag lange Sätze')).toBe(true);
    expect(ok('7h#kQ2!vPz0m')).toBe(true);
    for (const p of [
      'elf zeichen',
      'x'.repeat(129),
      'abababababab',
      'Passwort1234',
      'passwordpassword',
      'qwertzuiop12',
      '1234567890123',
      'Willkommen2026',
      'anna.berg@example.com',
      'anna.berg2026',
    ])
      expect(ok(p), p).toBe(false);
  });
});

describe('mails', () => {
  const base = { to: 'a@example.org', instance: 'Wissen & Mehr', link: 'https://kb.example.org/invite#abc' };
  it('names are escaped and stay on one line', () => {
    const m = accountMail({ ...base, locale: 'de', invitedBy: '<img src=x>\r\nBcc: b@example.org' });
    expect(m.html).not.toContain('<img');
    expect(m.html).toContain('&lt;img src=x&gt; Bcc:');
    expect(m.html).toContain('Wissen &amp; Mehr');
    expect(m.subject).toBe('Einladung zu Wissen & Mehr');
    expect(m.text).toContain(base.link);
  });
  it('invitation, registration and reset, German and English', () => {
    expect(accountMail({ ...base, locale: 'en', invitedBy: null }).text).toContain('was requested for this address');
    expect(accountMail({ ...base, locale: 'de', invitedBy: null }).subject).toBe('Ihr Konto bei Wissen & Mehr');
    expect(resetMail({ ...base, locale: 'en' }).text).toContain('one hour');
    expect(resetMail({ ...base, locale: 'de' }).html).toContain('lang="de"');
  });
});
