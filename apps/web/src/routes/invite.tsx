import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { AuthForm, AuthPage, TextField } from '@/components/auth-page';
import { NewPasswordFields, useMismatch, type NewPassword } from '@/components/new-password';
import { Loading } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import { useMailLink } from '@/lib/mail-link';
import { usePageTitle } from '@/lib/page-title';

export const Route = createFileRoute('/invite')({ component: InvitePage });

const M = defineMessages({
  de: {
    title: 'Konto einrichten',
    email: 'E-Mail-Adresse',
    name: 'Ihr Name',
    nameHint: 'So sehen andere Sie, zum Beispiel an Wiki-Seiten.',
    create: 'Konto einrichten',
    invalid:
      'Dieser Link ist abgelaufen oder wurde schon benutzt. Bitten Sie die Person, die Sie eingeladen hat, um eine neue Einladung.',
    exists: 'Für diese Adresse gibt es schon ein Konto.',
    toSignIn: 'Zur Anmeldung',
  },
  en: {
    title: 'Set up your account',
    email: 'E-mail address',
    name: 'Your name',
    nameHint: 'How others see you, for example on wiki pages.',
    create: 'Set up account',
    invalid: 'This link has expired or was already used. Ask the person who invited you to send a new invitation.',
    exists: 'This address already has an account.',
    toSignIn: 'Go to sign-in',
  },
});

/** Opened from the mail of an invitation or a registration: name and password, then signed in. */
function InvitePage() {
  const t = useT(M);
  usePageTitle(t.title);
  const link = useMailLink('invite');
  const navigate = useNavigate();
  const qc = useQueryClient();
  const mismatch = useMismatch();
  const [name, setName] = useState('');
  const [pw, setPw] = useState<NewPassword>({ password: '', repeat: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState<'link_invalid' | 'account_exists' | null>(null);

  const submit = async () => {
    const wrong = mismatch(pw);
    setError(wrong);
    if (wrong) return;
    setBusy(true);
    try {
      await api('/api/auth/invite/accept', {
        method: 'POST',
        body: { token: link.token, name: name.trim(), password: pw.password },
      });
      // Whoever was signed in here before is not any more.
      qc.clear();
      await navigate({ to: '/', replace: true });
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'link_invalid' || e.code === 'account_exists')) setGone(e.code);
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const invalid = link.missing || gone || (link.error instanceof ApiError && link.error.code === 'link_invalid');
  return (
    <AuthPage title={t.title}>
      {invalid ? (
        <>
          <div className="notice err">{gone === 'account_exists' ? t.exists : t.invalid}</div>
          <Link to="/login">{t.toSignIn}</Link>
        </>
      ) : link.error ? (
        <div className="notice err">{errorMessage(link.error)}</div>
      ) : !link.email ? (
        <Loading />
      ) : (
        <AuthForm onSubmit={submit} busy={busy} error={error} action={t.create} disabled={!name.trim()}>
          <TextField label={t.email} type="email" autoComplete="username" value={link.email} readOnly />
          <TextField
            label={t.name}
            hint={t.nameHint}
            autoComplete="name"
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            autoFocus
          />
          <NewPasswordFields value={pw} onChange={setPw} />
        </AuthForm>
      )}
    </AuthPage>
  );
}
