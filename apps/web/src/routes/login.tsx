import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ChevronDown, ChevronRight, LogIn } from 'lucide-react';
import { LanguageSwitch } from '@/components/language-switch';
import { Logo } from '@/components/logo';
import { ApiError, api, errorMessage } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import { authConfigQuery, qk } from '@/lib/queries';
import { usePageNames, usePageTitle } from '@/lib/page-title';

interface LoginSearch {
  next?: string;
  error?: string;
}

export const Route = createFileRoute('/login')({
  validateSearch: (s: Record<string, unknown>): LoginSearch => ({
    next: typeof s.next === 'string' ? s.next : undefined,
    error: typeof s.error === 'string' ? s.error : undefined,
  }),
  component: LoginPage,
});

const M = defineMessages({
  de: {
    product: 'yacRag',
    errors: {
      oidc_disabled: 'Die Anmeldung über den Identitätsanbieter ist für diese Instanz nicht eingerichtet.',
      oidc_failed: 'Die Anmeldung beim Identitätsanbieter ist fehlgeschlagen. Bitte erneut versuchen.',
      no_session: 'Die Anmeldung ist abgelaufen oder wurde abgebrochen. Bitte erneut anmelden.',
      no_identity:
        'Der Identitätsanbieter hat keine verwendbare Identität geliefert. Bitte wenden Sie sich an Ihre IT.',
      no_workspace: 'Ihr Konto ist keinem Workspace zugeordnet. Bitte wenden Sie sich an Ihre IT (Gruppe fehlt).',
    } as Record<string, string>,
    failed: (code: string) => `Anmeldung fehlgeschlagen (${code}).`,
    providers: { entra: 'Mit Microsoft anmelden', keycloak: 'Mit Keycloak anmelden' } as Record<string, string>,
    signIn: 'Anmelden',
    adminPassword: 'Admin-Passwort',
    user: 'Benutzer',
    password: 'Passwort',
    wrongPassword: 'Benutzer oder Passwort falsch.',
    throttled: 'Zu viele Fehlversuche. Bitte 15 Minuten warten.',
    emergency: 'Lokaler Notfall-Zugang für die Einrichtung. Jede Anmeldung wird protokolliert.',
    noLogin: 'Für diese Instanz ist keine Anmeldung eingerichtet.',
  },
  en: {
    product: 'yacRag',
    errors: {
      oidc_disabled: 'Sign-in with the identity provider is not set up for this instance.',
      oidc_failed: 'Sign-in with the identity provider failed. Please try again.',
      no_session: 'The sign-in expired or was cancelled. Please sign in again.',
      no_identity: 'The identity provider returned no usable identity. Please contact your IT.',
      no_workspace: 'Your account is not assigned to any workspace. Please contact your IT (group missing).',
    },
    failed: (code: string) => `Sign-in failed (${code}).`,
    providers: { entra: 'Sign in with Microsoft', keycloak: 'Sign in with Keycloak' },
    signIn: 'Sign in',
    adminPassword: 'Admin password',
    user: 'User',
    password: 'Password',
    wrongPassword: 'Wrong user or password.',
    throttled: 'Too many failed attempts. Please wait 15 minutes.',
    emergency: 'Local emergency access for setup. Every sign-in is logged.',
    noLogin: 'No sign-in is set up for this instance.',
  },
});

/** Only same-origin paths; anything else falls back to the start page. */
function safeNext(next: string | undefined): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') && !next.startsWith('/login')
    ? next
    : '/';
}

function LoginPage() {
  const t = useT(M);
  usePageTitle(usePageNames().signIn);
  const { next, error } = Route.useSearch();
  const cfg = useQuery(authConfigQuery);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const target = safeNext(next);
  const showPassword = cfg.data?.password ?? false;
  const passwordOpen = open || (showPassword && !cfg.data?.oidc);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      await api('/api/auth/password', { method: 'POST', body: { user, password } });
      await qc.invalidateQueries({ queryKey: qk.me });
      await navigate({ href: target });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setFormError(t.wrongPassword);
      else if (err instanceof ApiError && err.status === 429) setFormError(t.throttled);
      else setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', background: 'var(--bg)', padding: 16 }}>
      <div className="card" style={{ width: 380, padding: 28 }}>
        <div className="login-brand">
          <Logo size={112} />
          <span className="wordmark">{cfg.data?.instanceName || t.product}</span>
          {cfg.data?.instanceName ? <span className="muted small">{t.product}</span> : null}
        </div>
        {cfg.error ? <div className="notice err">{errorMessage(cfg.error)}</div> : null}
        {cfg.data?.oidc ? (
          <a
            className="btn pri"
            style={{ display: 'flex', justifyContent: 'center', padding: 9 }}
            href={`/api/auth/login?next=${encodeURIComponent(target)}`}
          >
            <LogIn className="i" />
            {t.providers[cfg.data.oidc.provider] ?? t.signIn}
          </a>
        ) : null}
        {error ? (
          <div className="notice err" style={{ marginTop: 16 }}>
            {t.errors[error] ?? t.failed(error)}
          </div>
        ) : null}
        {showPassword ? (
          <div style={{ marginTop: 16 }}>
            {cfg.data?.oidc ? (
              <button
                type="button"
                className="btn"
                style={{ border: 0, padding: 0, background: 'none', color: 'var(--mute)' }}
                onClick={() => setOpen((o) => !o)}
              >
                {passwordOpen ? <ChevronDown className="i" /> : <ChevronRight className="i" />}
                {t.adminPassword}
              </button>
            ) : null}
            {passwordOpen ? (
              <form onSubmit={submit} style={{ marginTop: 10 }}>
                <div className="field">
                  <label htmlFor="user">{t.user}</label>
                  <input
                    id="user"
                    className="input"
                    autoComplete="username"
                    value={user}
                    onChange={(e) => setUser(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="pw">{t.password}</label>
                  <input
                    id="pw"
                    className="input"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>
                {formError ? <div className="notice err">{formError}</div> : null}
                <button
                  type="submit"
                  className="btn pri"
                  disabled={busy}
                  style={{ width: '100%', justifyContent: 'center' }}
                >
                  {busy ? <span className="spinner" /> : null}
                  {t.signIn}
                </button>
                <p className="small muted" style={{ margin: '10px 0 0' }}>
                  {t.emergency}
                </p>
              </form>
            ) : null}
          </div>
        ) : null}
        {cfg.data && !cfg.data.oidc && !cfg.data.password ? <div className="notice warn">{t.noLogin}</div> : null}
        <div style={{ marginTop: 20, display: 'flex', justifyContent: 'center' }}>
          <LanguageSwitch />
        </div>
      </div>
    </div>
  );
}
