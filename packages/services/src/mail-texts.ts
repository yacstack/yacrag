import type { ApiLocale } from '@yacrag/shared';
import type { Mail } from '@yacrag/core';

/** Names in a mail are typed by people: escaped in HTML, one line and short in the text and the subject. */
const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const oneLine = (s: string) =>
  s
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, 100);

interface Texts {
  subject: string;
  /** Paragraphs before the button. */
  intro: string[];
  button: string;
  /** Paragraphs after it. */
  outro: string[];
}

const COPY_LINK = {
  de: 'Falls die Schaltfläche nicht funktioniert, kopieren Sie diese Adresse in den Browser:',
  en: 'If the button does not work, copy this address into your browser:',
};

function render(to: string, locale: ApiLocale, instance: string, t: Texts, link: string): Mail {
  const text = [...t.intro, `${t.button}:\n${link}`, ...t.outro, `-- \n${instance}`].join('\n\n');
  const p = (s: string) => `<p style="margin:0 0 16px">${escapeHtml(s)}</p>`;
  const href = escapeHtml(link);
  const html = `<!doctype html>
<html lang="${locale}">
<head><meta charset="utf-8"><title>${escapeHtml(t.subject)}</title></head>
<body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f2328">
<div style="max-width:520px;margin:0 auto;padding:28px;background:#ffffff;border:1px solid #d9dce1;border-radius:8px">
<p style="margin:0 0 20px;font-size:17px;font-weight:600">${escapeHtml(instance)}</p>
${t.intro.map(p).join('\n')}
<p style="margin:0 0 20px"><a href="${href}" style="display:inline-block;padding:10px 18px;background:#1f2328;color:#ffffff;text-decoration:none;border-radius:6px">${escapeHtml(t.button)}</a></p>
${t.outro.map(p).join('\n')}
<p style="margin:0;font-size:13px;color:#59636e">${COPY_LINK[locale]}<br><a href="${href}" style="color:#59636e;word-break:break-all">${href}</a></p>
</div>
</body>
</html>
`;
  return { to, subject: t.subject, text, html };
}

export interface MailContext {
  to: string;
  locale: ApiLocale;
  /** Display name of the instance. */
  instance: string;
  link: string;
}

/** Link to set up an account: after an invitation (`invitedBy`) or after registering on the sign-in page. */
export function accountMail(ctx: MailContext & { invitedBy: string | null }): Mail {
  const name = oneLine(ctx.instance);
  const by = ctx.invitedBy ? oneLine(ctx.invitedBy) : null;
  const t: Record<ApiLocale, Texts> = {
    de: {
      subject: by ? `Einladung zu ${name}` : `Ihr Konto bei ${name}`,
      intro: [
        'Guten Tag,',
        by ? `${by} hat Sie zu ${name} eingeladen.` : `für diese Adresse wurde ein Konto bei ${name} angefordert.`,
        'Legen Sie Ihren Namen und ein Passwort fest, dann ist Ihr Konto fertig.',
      ],
      button: 'Konto einrichten',
      outro: [
        'Der Link gilt 7 Tage und funktioniert einmal.',
        by
          ? 'Wenn Sie keine Einladung erwarten, können Sie diese E-Mail ignorieren.'
          : 'Wenn Sie das nicht waren, können Sie diese E-Mail ignorieren. Ohne den Link entsteht kein Konto.',
      ],
    },
    en: {
      subject: by ? `Invitation to ${name}` : `Your account at ${name}`,
      intro: [
        'Hello,',
        by ? `${by} has invited you to ${name}.` : `An account at ${name} was requested for this address.`,
        'Choose your name and a password, and your account is ready.',
      ],
      button: 'Set up account',
      outro: [
        'The link is valid for 7 days and works once.',
        by
          ? 'If you were not expecting an invitation, you can ignore this e-mail.'
          : 'If this was not you, you can ignore this e-mail. No account is created without the link.',
      ],
    },
  };
  return render(ctx.to, ctx.locale, name, t[ctx.locale], ctx.link);
}

export function resetMail(ctx: MailContext): Mail {
  const name = oneLine(ctx.instance);
  const t: Record<ApiLocale, Texts> = {
    de: {
      subject: `Neues Passwort für ${name}`,
      intro: ['Guten Tag,', `für Ihr Konto bei ${name} wurde ein neues Passwort angefordert.`],
      button: 'Neues Passwort festlegen',
      outro: [
        'Der Link gilt eine Stunde und funktioniert einmal. Danach sind Sie auf allen Geräten abgemeldet.',
        'Wenn Sie das nicht waren, können Sie diese E-Mail ignorieren. Ihr Passwort bleibt dann unverändert.',
      ],
    },
    en: {
      subject: `New password for ${name}`,
      intro: ['Hello,', `A new password was requested for your account at ${name}.`],
      button: 'Set a new password',
      outro: [
        'The link is valid for one hour and works once. You will then be signed out on all devices.',
        'If this was not you, you can ignore this e-mail. Your password stays as it is.',
      ],
    },
  };
  return render(ctx.to, ctx.locale, name, t[ctx.locale], ctx.link);
}

export function testMail(ctx: MailContext): Mail {
  const name = oneLine(ctx.instance);
  const t: Record<ApiLocale, Texts> = {
    de: {
      subject: `Test-E-Mail von ${name}`,
      intro: ['Guten Tag,', `der E-Mail-Versand von ${name} funktioniert.`],
      button: `${name} öffnen`,
      outro: [],
    },
    en: {
      subject: `Test e-mail from ${name}`,
      intro: ['Hello,', `Outgoing e-mail of ${name} works.`],
      button: `Open ${name}`,
      outro: [],
    },
  };
  return render(ctx.to, ctx.locale, name, t[ctx.locale], ctx.link);
}
