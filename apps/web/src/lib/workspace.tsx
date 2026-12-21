import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { listPageOf } from './workspace-url';

const KEY = 'kb-workspace';
/** Workspace value for "all workspaces of the user" (`/w/all/…`). */
export const ALL_WORKSPACES = 'all';
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Search param of the app layout: `ws=<workspace id>` or `ws=all`. Kept on every navigation inside the app. The
 * address bar shows it as the path prefix `/w/<ws>/` (see workspace-url.ts).
 */
export type WorkspaceSearch = { ws?: string };
export const validateWorkspaceSearch = (s: Record<string, unknown>): WorkspaceSearch => ({
  ws: typeof s.ws === 'string' && (s.ws === ALL_WORKSPACES || UUID.test(s.ws)) ? s.ws : undefined,
});

/** The workspace chosen in the top bar; `null` = all workspaces of the user. Narrows search and chat. */
const WorkspaceContext = createContext<{ workspaceId: string | null; setWorkspaceId: (id: string | null) => void }>({
  workspaceId: null,
  setWorkspaceId: () => undefined,
});

const stored = () => (typeof window === 'undefined' ? null : window.localStorage.getItem(KEY));
const remember = (id: string | null) => {
  if (id) window.localStorage.setItem(KEY, id);
  else window.localStorage.removeItem(KEY);
};

/**
 * The workspace lives in the URL (`/w/<ws>/…`), so links to any page carry it. Without a valid `ws` the last choice of
 * this browser, then the default workspace from the preferences, then "all" is used and written into the URL.
 */
export function WorkspaceProvider({
  children,
  valid,
  fallback,
}: {
  children: ReactNode;
  valid: string[];
  fallback?: string | null;
}) {
  const { ws } = useSearch({ strict: false }) as WorkspaceSearch;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const fromUrl = ws === ALL_WORKSPACES ? null : ws && valid.includes(ws) ? ws : undefined;
  const workspaceId = useMemo(() => {
    if (fromUrl !== undefined) return fromUrl;
    const s = stored();
    if (s && valid.includes(s)) return s;
    return fallback && valid.includes(fallback) ? fallback : null;
  }, [fromUrl, valid, fallback]);
  const wanted = workspaceId ?? ALL_WORKSPACES;

  useEffect(() => {
    remember(workspaceId);
    if (ws !== wanted) void navigate({ to: '.', search: (prev: object) => ({ ...prev, ws: wanted }), replace: true });
  }, [ws, wanted, workspaceId, navigate]);

  // A switch reloads the page for the new workspace: detail pages go to their list, and the chosen knowledge
  // bases (`kb`) belong to the old workspace, so they are dropped.
  const setWorkspaceId = useCallback(
    (id: string | null) => {
      remember(id);
      const next = id ?? ALL_WORKSPACES;
      const list = listPageOf(pathname);
      if (list) void navigate({ to: list as '/', search: { ws: next } });
      else
        void navigate({ to: '.', search: ({ kb: _kb, ...prev }: Record<string, unknown>) => ({ ...prev, ws: next }) });
    },
    [navigate, pathname],
  );
  return <WorkspaceContext.Provider value={{ workspaceId, setWorkspaceId }}>{children}</WorkspaceContext.Provider>;
}

export const useWorkspace = () => useContext(WorkspaceContext);
