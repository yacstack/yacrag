import { useId, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { LanguageSwitch } from '@/components/language-switch';
import { LegalLine } from '@/components/legal-line';
import { Logo } from '@/components/logo';
import { Button } from '@/components/shadcn/button';
import { Field, FieldDescription, FieldLabel } from '@/components/shadcn/field';
import { Input } from '@/components/shadcn/input';
import { errorMessage } from '@/lib/api';
import { authConfigQuery } from '@/lib/queries';

const PRODUCT = 'yacRag';

/** Frame of the pages for people who are not signed in: sign-in, setting up an account, new password. */
export function AuthPage({ title, children }: { title?: string; children: ReactNode }) {
  const cfg = useQuery(authConfigQuery);
  return (
    <main style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', background: 'var(--bg)', padding: 16 }}>
      <div className="card" style={{ width: 380, maxWidth: '100%', padding: 28 }}>
        <div className="login-brand">
          <Logo size={112} />
          <span className="wordmark">{cfg.data?.instanceName || PRODUCT}</span>
          {cfg.data?.instanceName ? <span className="muted small">{PRODUCT}</span> : null}
        </div>
        {cfg.error ? <div className="notice err">{errorMessage(cfg.error)}</div> : null}
        {title ? <h1 style={{ margin: '0 0 12px', fontSize: 16, fontWeight: 600 }}>{title}</h1> : null}
        {children}
        <div style={{ marginTop: 20, display: 'flex', justifyContent: 'center' }}>
          <LanguageSwitch />
        </div>
        <div style={{ marginTop: 12, textAlign: 'center' }}>
          <LegalLine />
        </div>
      </div>
    </main>
  );
}

/** A labelled input with an optional hint. */
export function TextField({
  label,
  hint,
  id,
  ...input
}: { label: string; hint?: string } & Omit<ComponentProps<typeof Input>, 'children'>) {
  const own = useId();
  const key = id ?? own;
  return (
    <Field className="gap-1.5">
      <FieldLabel htmlFor={key}>{label}</FieldLabel>
      <Input id={key} aria-describedby={hint ? `${key}-hint` : undefined} {...input} />
      {hint ? (
        <FieldDescription id={`${key}-hint`} className="text-xs">
          {hint}
        </FieldDescription>
      ) : null}
    </Field>
  );
}

/** Fields, error and one button over the full width. */
export function AuthForm({
  onSubmit,
  busy,
  error,
  action,
  disabled,
  children,
}: {
  onSubmit: () => Promise<void>;
  busy: boolean;
  error: string | null;
  action: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy) void onSubmit();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {children}
      {error ? (
        <div className="notice err" role="alert" style={{ margin: 0 }}>
          {error}
        </div>
      ) : null}
      <Button type="submit" className="w-full" disabled={busy || disabled}>
        {busy ? <span className="spinner" /> : null}
        {action}
      </Button>
    </form>
  );
}
