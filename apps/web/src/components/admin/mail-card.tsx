import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@/components/shadcn/button';
import { Input } from '@/components/shadcn/input';
import { ErrorBox, Loading } from '@/components/ui';
import { api } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe } from '@/lib/queries';
import type { MailState } from '@/lib/types';

const M = defineMessages({
  de: {
    title: 'E-Mail-Versand und lokale Konten',
    server: 'Mailserver',
    none: 'nicht eingerichtet (SMTP_HOST)',
    security: { starttls: 'STARTTLS', tls: 'TLS', none: 'ohne Verschlüsselung' },
    from: 'Absender',
    user: 'Benutzer',
    accounts: 'Lokale Konten',
    on: 'eingeschaltet',
    off: 'ausgeschaltet (LOCAL_ACCOUNTS)',
    signup: 'Selbstregistrierung',
    signupOff: 'ausgeschaltet (SIGNUP_EMAIL_DOMAINS)',
    noMail:
      'Ohne Mailserver zeigt yacRag Super-Admins den Link einer Einladung oder für ein neues Passwort zum Weitergeben.',
    envHint: 'Diese Werte kommen aus der Server-Konfiguration.',
    to: 'Empfänger der Test-E-Mail',
    send: 'Test-E-Mail senden',
    sent: (to: string) => `Der Mailserver hat die E-Mail an ${to} angenommen.`,
    failed: (message: string) => `Der Versand ist fehlgeschlagen: ${message}`,
  },
  en: {
    title: 'Outgoing e-mail and local accounts',
    server: 'Mail server',
    none: 'not set up (SMTP_HOST)',
    security: { starttls: 'STARTTLS', tls: 'TLS', none: 'not encrypted' },
    from: 'Sender',
    user: 'User',
    accounts: 'Local accounts',
    on: 'on',
    off: 'off (LOCAL_ACCOUNTS)',
    signup: 'Self-registration',
    signupOff: 'off (SIGNUP_EMAIL_DOMAINS)',
    noMail: 'Without a mail server, yacRag shows super admins the link of an invitation or password reset to pass on.',
    envHint: 'These values come from the server configuration.',
    to: 'Recipient of the test e-mail',
    send: 'Send test e-mail',
    sent: (to: string) => `The mail server accepted the e-mail to ${to}.`,
    failed: (message: string) => `Sending failed: ${message}`,
  },
});

/** State of outgoing mail and local accounts, with a test mail (super admins). */
export function MailCard() {
  const t = useT(M);
  const me = useMe();
  const state = useQuery({ queryKey: ['admin-mail'], queryFn: () => api<MailState>('/api/admin/mail') });
  const [to, setTo] = useState(me.email ?? '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ to: string; ok: boolean; message: string | null } | null>(null);
  const [error, setError] = useState<unknown>(null);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const address = to.trim();
      const res = await api<{ ok: boolean; message: string | null }>('/api/admin/mail/test', {
        method: 'POST',
        body: { to: address },
      });
      setResult({ to: address, ...res });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const s = state.data;
  return (
    <div className="card">
      <h5>{t.title}</h5>
      {state.isPending ? <Loading /> : null}
      {state.error ? <ErrorBox error={state.error} /> : null}
      {s ? (
        <>
          <div className="kv">
            <div>{t.server}</div>
            <div>{s.available ? `${s.host}:${s.port} (${t.security[s.security]})` : t.none}</div>
            {s.available ? (
              <>
                <div>{t.from}</div>
                <div>{s.from}</div>
              </>
            ) : null}
            {s.user ? (
              <>
                <div>{t.user}</div>
                <div>{s.user}</div>
              </>
            ) : null}
            <div>{t.accounts}</div>
            <div>{s.localAccounts ? t.on : t.off}</div>
            <div>{t.signup}</div>
            <div>{s.signupDomains.length ? s.signupDomains.join(', ') : t.signupOff}</div>
          </div>
          <div className="small muted" style={{ marginTop: 6 }}>
            {s.localAccounts && !s.available ? `${t.noMail} ` : ''}
            {t.envHint}
          </div>
          {s.available ? (
            <form onSubmit={send} className="mt-3 flex flex-wrap gap-2">
              <Input
                type="email"
                className="max-w-64 flex-1"
                aria-label={t.to}
                placeholder="name@example.org"
                maxLength={320}
                value={to}
                onChange={(e) => setTo(e.target.value)}
                required
              />
              <Button type="submit" variant="outline" disabled={busy || !to.trim()}>
                {busy ? <span className="spinner" /> : <Send />}
                {t.send}
              </Button>
            </form>
          ) : null}
          {result ? (
            <div className={`notice small ${result.ok ? 'ok' : 'err'}`} style={{ marginTop: 8 }}>
              {result.ok ? t.sent(result.to) : t.failed(result.message ?? '')}
            </div>
          ) : null}
          {error ? <ErrorBox error={error} /> : null}
        </>
      ) : null}
    </div>
  );
}
