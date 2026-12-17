import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useRouter, type LinkProps } from '@tanstack/react-router';
import { ArrowLeft, Check, Copy, X } from 'lucide-react';
import { errorMessage } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import { usePageTitle } from '@/lib/page-title';

const M = defineMessages({
  de: {
    loading: 'Lädt …',
    notFound: 'Seite nicht gefunden.',
    toStart: 'Zur Startseite',
    back: 'Zurück',
    close: 'Schließen',
    delete: 'Löschen',
    cancel: 'Abbrechen',
    error: 'Fehler',
    copy: 'Kopieren',
    copied: 'Kopiert',
    status: {
      ok: 'OK',
      idle: 'Noch kein Lauf',
      running: 'Läuft',
      queued: 'Wartet auf Start',
      unreachable: 'Nicht erreichbar',
      reauth_required: 'Anmeldung erneuern',
      error: 'Fehler',
      paused: 'Pausiert',
      cancelled: 'Abgebrochen',
      failed: 'Fehler',
      skipped: 'Übersprungen',
    } as Record<string, string>,
  },
  en: {
    loading: 'Loading …',
    notFound: 'Page not found.',
    toStart: 'Go to start page',
    back: 'Back',
    close: 'Close',
    delete: 'Delete',
    cancel: 'Cancel',
    error: 'Error',
    copy: 'Copy',
    copied: 'Copied',
    status: {
      ok: 'OK',
      idle: 'No run yet',
      running: 'Running',
      queued: 'Waiting to start',
      unreachable: 'Unreachable',
      reauth_required: 'Renew sign-in',
      error: 'Error',
      paused: 'Paused',
      cancelled: 'Cancelled',
      failed: 'Error',
      skipped: 'Skipped',
    },
  },
});

/* ------------------------------------------------------------------ Feedback ---- */

export function Loading({ label }: { label?: string }) {
  const t = useT(M);
  return (
    <div className="muted small" style={{ padding: 12 }}>
      <span className="spinner" /> {label ?? t.loading}
    </div>
  );
}

export function ErrorBox({ error, title }: { error: unknown; title?: string }) {
  return (
    <div className="notice err">
      {title ? <b>{title}: </b> : null}
      {errorMessage(error)}
    </div>
  );
}

export function NotFound() {
  const t = useT(M);
  return (
    <div className="content">
      <div className="empty">
        <b>{t.notFound}</b>
        <div style={{ marginTop: 8 }}>
          <Link to="/">{t.toStart}</Link>
        </div>
      </div>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

/* -------------------------------------------------------------------- Modal ---- */

export function Modal({
  title,
  onClose,
  children,
  footer,
  size,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'wide' | 'xwide';
}) {
  const t = useT(M);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Escape in an open shadcn pop-up (e.g. a Select's list) closes only that pop-up, as with a native select.
      if (e.key === 'Escape' && !document.querySelector(SHADCN_POPUP)) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${size ?? ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <b>{title}</b>
          <button type="button" className="ib" onClick={onClose} aria-label={t.close}>
            <X className="i" />
          </button>
        </div>
        {children}
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

/** Asks before something that cannot be undone easily. */
export function ConfirmDialog({
  title,
  text,
  confirmLabel,
  danger = true,
  onConfirm,
  onClose,
}: {
  title: string;
  text: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => Promise<unknown> | void;
  onClose: () => void;
}) {
  const t = useT(M);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'danger' : 'pri'}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onConfirm();
                onClose();
              } catch (e) {
                setError(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? <span className="spinner" /> : null}
            {confirmLabel ?? t.delete}
          </button>
        </>
      }
    >
      <div>{text}</div>
      {error ? <ErrorBox error={error} /> : null}
    </Modal>
  );
}

/* -------------------------------------------------------------------- Toasts ---- */

interface ToastItem {
  id: number;
  title: string;
  text?: ReactNode;
  kind: 'ok' | 'err';
}

const ToastContext = createContext<(t: Omit<ToastItem, 'id'>) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const push = useCallback((t: Omit<ToastItem, 'id'>) => {
    const id = next.current++;
    setItems((xs) => [...xs, { ...t, id }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), t.kind === 'err' ? 8000 : 5000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'err' ? 'err' : ''}`}>
            <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
              {t.kind === 'ok' ? <Check className="i" style={{ color: 'var(--ok)' }} /> : null}
              <b style={{ flex: 1 }}>{t.title}</b>
              <button
                type="button"
                className="ib"
                style={{ width: 22, height: 22 }}
                onClick={() => setItems((xs) => xs.filter((x) => x.id !== t.id))}
              >
                <X className="i" />
              </button>
            </div>
            {t.text ? (
              <div className="small muted" style={{ marginTop: 4 }}>
                {t.text}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const push = useContext(ToastContext);
  const t = useT(M);
  return {
    ok: (title: string, text?: ReactNode) => push({ title, text, kind: 'ok' }),
    error: (e: unknown, title = t.error) => push({ title, text: errorMessage(e), kind: 'err' }),
  };
}

/* ---------------------------------------------------------------- Utilities ---- */

export function CopyButton({
  text,
  label,
  iconOnly = false,
  className = '',
}: {
  text: string;
  label?: string;
  iconOnly?: boolean;
  className?: string;
}) {
  const t = useT(M);
  const [done, setDone] = useState(false);
  label ??= t.copy;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  const icon = done ? <Check className="i" /> : <Copy className="i" />;
  if (iconOnly)
    return (
      <button
        type="button"
        className={`ib ${className} ${done ? 'done' : ''}`}
        onClick={copy}
        title={done ? t.copied : label}
        aria-label={label}
      >
        {icon}
      </button>
    );
  return (
    <button type="button" className="btn" onClick={copy}>
      {icon}
      {done ? t.copied : label}
    </button>
  );
}

/** Closes a popup when the user clicks elsewhere. */
/** Content of open shadcn pop-ups, which Radix renders in a portal outside the component that opened them. */
const SHADCN_POPUP =
  '[data-slot="select-content"],[data-slot="popover-content"],[data-slot="dropdown-menu-content"],[data-slot="context-menu-content"],[data-slot="hover-card-content"]';

export function useClickOutside<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      // shadcn pop-ups (e.g. a Select's list) render in a portal on <body>; a click there is still inside.
      if ((e.target as Element).closest?.(SHADCN_POPUP)) return;
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, onClose]);
  return ref;
}

/** Page heading; also sets the tab title, from `title` when it is text, else from `pageTitle`. */
/**
 * Back button at the start of a sub page's header: to the page before inside the app, or to `to` when the page was
 * opened directly (link, new tab, reload after a fresh start).
 */
export function BackButton({ to }: { to: LinkProps['to'] }) {
  const t = useT(M);
  const router = useRouter();
  return (
    <button
      type="button"
      className="btn sm"
      title={t.back}
      onClick={() => (router.history.canGoBack() ? router.history.back() : void router.navigate({ to }))}
    >
      <ArrowLeft className="i" />
      {t.back}
    </button>
  );
}

export function PageHead({
  title,
  pageTitle,
  back,
  children,
}: {
  title: ReactNode;
  pageTitle?: string;
  /** Sub page: a back button before the title, with this page as fallback. */
  back?: LinkProps['to'];
  children?: ReactNode;
}) {
  usePageTitle(pageTitle ?? (typeof title === 'string' ? title : null));
  return (
    <div className="row" style={{ marginBottom: 12 }}>
      {back ? <BackButton to={back} /> : null}
      <h4 className="title">{title}</h4>
      <span style={{ flex: 1 }} />
      {children}
    </div>
  );
}

export function SyncStatusBadge({ status, message }: { status: string; message?: string | null }) {
  const t = useT(M);
  const cls: Record<string, string> = {
    ok: 'ok',
    idle: 'mute',
    running: 'info',
    queued: 'info',
    unreachable: 'warn',
    reauth_required: 'warn',
    error: 'err',
    paused: 'mute',
    cancelled: 'warn',
    failed: 'err',
    skipped: 'warn',
  };
  const label = t.status[status] ?? status;
  return (
    <span className={`st ${cls[status] ?? 'mute'}`} title={message ?? undefined}>
      {label}
    </span>
  );
}
