import { createFileRoute, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { AuthForm, AuthPage, TextField } from '@/components/auth-page';
import { NewPasswordFields, useMismatch, type NewPassword } from '@/components/new-password';
import { Loading } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import { useMailLink } from '@/lib/mail-link';
import { usePageTitle } from '@/lib/page-title';

export const Route = createFileRoute('/reset')({ component: ResetPage });

const M = defineMessages({
  de: {
    title: 'Neues Passwort festlegen',
    email: 'E-Mail-Adresse',
    save: 'Passwort speichern',
    invalid: 'Dieser Link ist abgelaufen oder wurde schon benutzt. Bitte fordern Sie einen neuen an.',
    done: 'Das neue Passwort gilt. Sie sind auf allen Geräten abgemeldet.',
    toSignIn: 'Zur Anmeldung',
  },
  en: {
    title: 'Set a new password',
    email: 'E-mail address',
    save: 'Save password',
    invalid: 'This link has expired or was already used. Please request a new one.',
    done: 'The new password is set. You are signed out on all devices.',
    toSignIn: 'Go to sign-in',
  },
});

/** Opened from the mail for a new password. */
function ResetPage() {
  const t = useT(M);
  usePageTitle(t.title);
  const link = useMailLink('reset');
  const mismatch = useMismatch();
  const [pw, setPw] = useState<NewPassword>({ password: '', repeat: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<'open' | 'done' | 'invalid'>('open');

  const submit = async () => {
    const wrong = mismatch(pw);
    setError(wrong);
    if (wrong) return;
    setBusy(true);
    try {
      await api('/api/auth/password/reset', { method: 'POST', body: { token: link.token, password: pw.password } });
      setState('done');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'link_invalid') setState('invalid');
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const invalid =
    state === 'invalid' || link.missing || (link.error instanceof ApiError && link.error.code === 'link_invalid');
  return (
    <AuthPage title={t.title}>
      {state === 'done' || invalid ? (
        <>
          <div className={`notice ${state === 'done' ? 'ok' : 'err'}`}>{state === 'done' ? t.done : t.invalid}</div>
          <Link to="/login">{t.toSignIn}</Link>
        </>
      ) : link.error ? (
        <div className="notice err">{errorMessage(link.error)}</div>
      ) : !link.email ? (
        <Loading />
      ) : (
        <AuthForm onSubmit={submit} busy={busy} error={error} action={t.save}>
          <TextField label={t.email} type="email" autoComplete="username" value={link.email} readOnly />
          <NewPasswordFields value={pw} onChange={setPw} />
        </AuthForm>
      )}
    </AuthPage>
  );
}
