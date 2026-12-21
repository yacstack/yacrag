import { useState } from 'react';
import { AuthForm, TextField } from '@/components/auth-page';
import { NewPasswordFields, useMismatch, type NewPassword } from '@/components/new-password';
import { useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe } from '@/lib/queries';

const M = defineMessages({
  de: {
    title: 'Passwort ändern',
    current: 'Aktuelles Passwort',
    save: 'Passwort ändern',
    saved: 'Passwort geändert',
    savedHint: 'Auf allen anderen Geräten sind Sie abgemeldet.',
  },
  en: {
    title: 'Change password',
    current: 'Current password',
    save: 'Change password',
    saved: 'Password changed',
    savedHint: 'You are signed out on all other devices.',
  },
});

const EMPTY: NewPassword = { password: '', repeat: '' };

/** For local accounts; an identity provider manages its passwords itself. */
export function ChangePassword() {
  const t = useT(M);
  const me = useMe();
  const toast = useToast();
  const mismatch = useMismatch();
  const [current, setCurrent] = useState('');
  const [pw, setPw] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const wrong = mismatch(pw);
    setError(wrong);
    if (wrong) return;
    setBusy(true);
    try {
      await api('/api/me/password', { method: 'POST', body: { current, password: pw.password } });
      setCurrent('');
      setPw(EMPTY);
      toast.ok(t.saved, t.savedHint);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ marginTop: 12 }}>
      <h5>{t.title}</h5>
      <div style={{ maxWidth: 360 }}>
        <AuthForm onSubmit={submit} busy={busy} error={error} action={t.save}>
          {/* For password managers: which account the new password belongs to. */}
          <input type="text" autoComplete="username" value={me.email ?? ''} readOnly hidden />
          <TextField
            label={t.current}
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            required
          />
          <NewPasswordFields value={pw} onChange={setPw} />
        </AuthForm>
      </div>
    </div>
  );
}
