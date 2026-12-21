import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useBlocker } from '@tanstack/react-router';
import { ConfirmDialog } from '@/components/ui';
import { defineMessages, useT } from '@/lib/i18n';

const M = defineMessages({
  de: {
    title: 'Ungespeicherte Änderungen',
    leave: 'Wenn du die Seite verlässt, gehen deine Änderungen verloren.',
    close: 'Wenn du das Fenster schließt, gehen deine Änderungen verloren.',
    discard: 'Verwerfen',
  },
  en: {
    title: 'Unsaved changes',
    leave: 'If you leave this page, your changes are lost.',
    close: 'If you close this window, your changes are lost.',
    discard: 'Discard',
  },
});

interface Registry {
  /** `samePage`: navigating within the same path (e.g. another `?tab=`) keeps the form, so it is not asked about. */
  set(id: string, dirty: boolean, samePage?: boolean): void;
}

const Ctx = createContext<Registry | null>(null);

/**
 * One navigation guard for the whole app: while any form reports unsaved changes (`useUnsaved`), leaving the page
 * inside the app asks first, and the browser warns on reload or close.
 */
export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const t = useT(M);
  const dirty = useRef(new Map<string, boolean>());
  const registry = useMemo<Registry>(
    () => ({
      set: (id, d, samePage = false) => {
        if (d) dirty.current.set(id, samePage);
        else dirty.current.delete(id);
      },
    }),
    [],
  );
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      [...dirty.current.values()].some((samePage) => !samePage || current.pathname !== next.pathname),
    enableBeforeUnload: () => dirty.current.size > 0,
    withResolver: true,
  });
  return (
    <Ctx.Provider value={registry}>
      {children}
      {blocker.status === 'blocked' ? (
        <ConfirmDialog
          title={t.title}
          text={t.leave}
          confirmLabel={t.discard}
          onConfirm={() => {
            dirty.current.clear();
            blocker.proceed();
          }}
          onClose={() => blocker.reset()}
        />
      ) : null}
    </Ctx.Provider>
  );
}

/**
 * Reports whether a form has unsaved changes. `release()` drops the guard at once, for a navigation right after a
 * successful save (state updates come too late for it).
 */
export function useUnsaved(dirty: boolean, opts: { samePage?: boolean } = {}): { release: () => void } {
  const registry = useContext(Ctx);
  const id = useId();
  const samePage = Boolean(opts.samePage);
  useEffect(() => {
    registry?.set(id, dirty, samePage);
  }, [registry, id, dirty, samePage]);
  useEffect(() => () => registry?.set(id, false), [registry, id]);
  return { release: useCallback(() => registry?.set(id, false), [registry, id]) };
}

/**
 * For forms in a dialog: `close(fn)` runs `fn` at once without changes, else asks first. Render `dialog`.
 * Navigation away is guarded as well (`useUnsaved`).
 */
export function useGuardedClose(dirty: boolean): {
  close: (fn: () => void) => void;
  dialog: ReactNode;
  release: () => void;
} {
  const t = useT(M);
  const { release } = useUnsaved(dirty);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const close = useCallback((fn: () => void) => (dirty ? setPending(() => fn) : fn()), [dirty]);
  const dialog = pending ? (
    <ConfirmDialog
      title={t.title}
      text={t.close}
      confirmLabel={t.discard}
      onConfirm={() => {
        release();
        setPending(null);
        pending();
      }}
      onClose={() => setPending(null)}
    />
  ) : null;
  return { close, dialog, release };
}

/** Compares form values by content (arrays, objects); for a simple `dirty` flag. */
export const sameValues = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
