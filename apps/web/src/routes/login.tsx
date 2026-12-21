import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, LogIn } from 'lucide-react';
import { AuthForm, AuthPage, TextField } from '@/components/auth-page';
import { Button } from '@/components/shadcn/button';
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
    errors: {
      oidc_disabled: 'Die Anmeldung über den Identitätsanbieter ist für diese Instanz nicht eingerichtet.',
      oidc_failed: 'Die Anmeldung beim Identitätsanbieter ist fehlgeschlagen. Bitte erneut versuchen.',
      no_session: 'Die Anmeldung ist abgelaufen oder wurde abgebrochen. Bitte erneut anmelden.',
      no_identity:
        'Der Identitätsanbieter hat keine verwendbare Identität geliefert. Bitte wenden Sie sich an Ihre IT.',
      no_workspace: 'Ihr Konto ist keinem Workspace zugeordnet. Bitte wenden Sie sich an Ihre IT (Gruppe fehlt).',
      locked: 'Ihr Konto ist gesperrt. Bitte wenden Sie sich an die Verwaltung.',
    } as Record<string, string>,
    failed: (code: string) => `Anmeldung fehlgeschlagen (${code}).`,
    providers: { entra: 'Mit Microsoft anmelden', keycloak: 'Mit Keycloak anmelden' } as Record<string, string>,
    signIn: 'Anmelden',
    adminPassword: 'Admin-Passwort',
    withPassword: 'Mit E-Mail und Passwort anmelden',
    email: 'E-Mail-Adresse',
    user: 'Benutzer',
    password: 'Passwort',
    wrongPassword: 'Benutzer oder Passwort falsch.',
    wrongAccount: 'E-Mail-Adresse oder Passwort falsch.',
    forgot: 'Passwort vergessen?',
    forgotAsk: 'Passwort vergessen? Die Verwaltung kann Ihnen einen Link für ein neues geben.',
    forgotTitle: 'Passwort vergessen',
    forgotText: 'Wir schicken Ihnen einen Link, mit dem Sie ein neues Passwort festlegen.',
    forgotSent:
      'Wenn es für diese Adresse ein Konto gibt, ist die E-Mail unterwegs. Der Link gilt eine Stunde. Sehen Sie auch im Spam-Ordner nach.',
    signup: 'Konto anlegen',
    signupTitle: 'Konto anlegen',
    signupText: 'Wir schicken Ihnen einen Link, mit dem Sie Ihren Namen und ein Passwort festlegen.',
    signupSent:
      'Wenn sich diese Adresse registrieren darf, ist die E-Mail unterwegs. Der Link gilt 7 Tage. Sehen Sie auch im Spam-Ordner nach.',
    sendLink: 'Link anfordern',
    back: 'Zurück zur Anmeldung',
    throttled: 'Zu viele Fehlversuche. Bitte 15 Minuten warten.',
    emergency: 'Lokaler Notfall-Zugang für die Einrichtung. Jede Anmeldung wird protokolliert.',
    noLogin: 'Für diese Instanz ist keine Anmeldung eingerichtet.',
  },
  en: {
    errors: {
      oidc_disabled: 'Sign-in with the identity provider is not set up for this instance.',
      oidc_failed: 'Sign-in with the identity provider failed. Please try again.',
      no_session: 'The sign-in expired or was cancelled. Please sign in again.',
      no_identity: 'The identity provider returned no usable identity. Please contact your IT.',
      no_workspace: 'Your account is not assigned to any workspace. Please contact your IT (group missing).',
      locked: 'Your account is locked. Please contact the administrators.',
    },
    failed: (code: string) => `Sign-in failed (${code}).`,
    providers: { entra: 'Sign in with Microsoft', keycloak: 'Sign in with Keycloak' },
    signIn: 'Sign in',
    adminPassword: 'Admin password',
    withPassword: 'Sign in with e-mail and password',
    email: 'E-mail address',
    user: 'User',
    password: 'Password',
    wrongPassword: 'Wrong user or password.',
    wrongAccount: 'Wrong e-mail address or password.',
    forgot: 'Forgot password?',
    forgotAsk: 'Forgot your password? An administrator can give you a link for a new one.',
    forgotTitle: 'Forgot password',
    forgotText: 'We will send you a link to set a new password.',
    forgotSent:
      'If there is an account for this address, the e-mail is on its way. The link is valid for one hour. Please check your spam folder too.',
    signup: 'Create account',
    signupTitle: 'Create account',
    signupText: 'We will send you a link to choose your name and a password.',
    signupSent:
      'If this address may register, the e-mail is on its way. The link is valid for 7 days. Please check your spam folder too.',
    sendLink: 'Request link',
    back: 'Back to sign-in',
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

type View = 'signIn' | 'forgot' | 'signup';

function LoginPage() {
  const t = useT(M);
  usePageTitle(usePageNames().signIn);
  const { next, error } = Route.useSearch();
  const cfg = useQuery(authConfigQuery);
  const [view, setView] = useState<View>('signIn');
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const target = safeNext(next);
  const accounts = cfg.data?.accounts ?? false;
  const oidc = cfg.data?.oidc ?? null;
  const showPassword = cfg.data?.password ?? false;
  // The form is the main way in without an identity provider; beside one it opens on request.
  const passwordOpen = open || !oidc;

  if (view !== 'signIn')
    return (
      <AuthPage title={view === 'forgot' ? t.forgotTitle : t.signupTitle}>
        <MailRequest view={view} email={email} onEmail={setEmail} />
        <p style={{ margin: '14px 0 0' }}>
          <Button variant="link" className="h-auto p-0" onClick={() => setView('signIn')}>
            {t.back}
          </Button>
        </p>
      </AuthPage>
    );

  return (
    <AuthPage>
      {oidc ? (
        <Button asChild className="w-full">
          <a href={`/api/auth/login?next=${encodeURIComponent(target)}`}>
            <LogIn />
            {t.providers[oidc.provider] ?? t.signIn}
          </a>
        </Button>
      ) : null}
      {error ? (
        <div className="notice err" style={{ marginTop: 16 }}>
          {t.errors[error] ?? t.failed(error)}
        </div>
      ) : null}
      {showPassword ? (
        <div style={{ marginTop: 16 }}>
          {oidc ? (
            <Button
              variant="ghost"
              className="mb-2 h-auto px-0 py-1 text-muted-foreground hover:bg-transparent"
              aria-expanded={passwordOpen}
              onClick={() => setOpen((o) => !o)}
            >
              {passwordOpen ? <ChevronDown /> : <ChevronRight />}
              {accounts ? t.withPassword : t.adminPassword}
            </Button>
          ) : null}
          {passwordOpen ? (
            <PasswordForm accounts={accounts} target={target} user={email} onUser={setEmail}>
              {cfg.data?.resetByMail || cfg.data?.signup ? (
                <div className="flex flex-wrap justify-between gap-2">
                  {cfg.data.resetByMail ? (
                    <Button variant="link" className="h-auto p-0" onClick={() => setView('forgot')}>
                      {t.forgot}
                    </Button>
                  ) : null}
                  {cfg.data.signup ? (
                    <Button variant="link" className="h-auto p-0" onClick={() => setView('signup')}>
                      {t.signup}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {accounts && !cfg.data?.resetByMail ? (
                <p className="small muted" style={{ margin: 0 }}>
                  {t.forgotAsk}
                </p>
              ) : null}
              {!accounts ? (
                <p className="small muted" style={{ margin: 0 }}>
                  {t.emergency}
                </p>
              ) : null}
            </PasswordForm>
          ) : null}
        </div>
      ) : null}
      {cfg.data && !oidc && !showPassword ? <div className="notice warn">{t.noLogin}</div> : null}
    </AuthPage>
  );
}

function PasswordForm({
  accounts,
  target,
  user,
  onUser,
  children,
}: {
  accounts: boolean;
  target: string;
  user: string;
  onUser: (v: string) => void;
  children: ReactNode;
}) {
  const t = useT(M);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/auth/password', { method: 'POST', body: { user, password } });
      await qc.invalidateQueries({ queryKey: qk.me });
      await navigate({ href: target });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setError(accounts ? t.wrongAccount : t.wrongPassword);
      else if (err instanceof ApiError && err.status === 429) setError(t.throttled);
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <AuthForm onSubmit={submit} busy={busy} error={error} action={t.signIn}>
        <TextField
          label={accounts ? t.email : t.user}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={320}
          value={user}
          onChange={(e) => onUser(e.target.value)}
          required
        />
        <TextField
          label={t.password}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </AuthForm>
      {children}
    </div>
  );
}

/** Asks for a mail: a link for a new password or to set up an account. The answer never says whether one exists. */
function MailRequest({
  view,
  email,
  onEmail,
}: {
  view: Exclude<View, 'signIn'>;
  email: string;
  onEmail: (v: string) => void;
}) {
  const t = useT(M);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(view === 'forgot' ? '/api/auth/password/forgot' : '/api/auth/signup', {
        method: 'POST',
        body: { email: email.trim() },
      });
      setSent(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (sent)
    return (
      <div className="notice ok" role="status">
        {view === 'forgot' ? t.forgotSent : t.signupSent}
      </div>
    );
  return (
    <>
      <p className="muted" style={{ margin: '0 0 14px' }}>
        {view === 'forgot' ? t.forgotText : t.signupText}
      </p>
      <AuthForm onSubmit={submit} busy={busy} error={error} action={t.sendLink}>
        <TextField
          label={t.email}
          type="email"
          autoComplete="email"
          maxLength={320}
          value={email}
          onChange={(e) => onEmail(e.target.value)}
          required
          autoFocus
        />
      </AuthForm>
    </>
  );
}
