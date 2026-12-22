import {
  createFileRoute,
  Link,
  Outlet,
  retainSearchParams,
  useLocation,
  useNavigate,
  useParams,
  useSearch,
} from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  BookOpen,
  BookOpenCheck,
  ChevronDown,
  ChevronRight,
  Database,
  FileText,
  Image,
  KeyRound,
  LayoutGrid,
  Layers,
  BarChart3,
  Library,
  ListChecks,
  LogOut,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  ScrollText,
  Search,
  Settings,
  SquarePen,
  Tags,
  Trash2,
  UserCog,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, SIDEBAR_RAIL, useSidebarWidth } from '@/components/sidebar-resizer';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/shadcn/resizable';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/shadcn/select';
import { usePanelRef } from 'react-resizable-panels';
import { ConfirmDialog, ErrorBox, Loading } from '@/components/ui';
import { accessOf, roleLabel } from '@/lib/access';
import { api } from '@/lib/api';
import { fmtDateTime, initials } from '@/lib/format';
import { authConfigQuery, meQuery, useChats, useKbs, useSettings } from '@/lib/queries';
import { defineMessages, isLocale, msg, setLocale, useT } from '@/lib/i18n';
import { applyTheme, storedTheme } from '@/lib/theme';
import { useWorkspace, validateWorkspaceSearch, WorkspaceProvider, type WorkspaceSearch } from '@/lib/workspace';
import { UnsavedChangesProvider } from '@/lib/unsaved';
import { type ChatSummary, type KnowledgeBase } from '@yacrag/shared';
import { brandingKb, useLook } from '@/components/kb-branding';
import { LegalLine } from '@/components/legal-line';
import { Logo } from '@/components/logo';
import type { BuildInfo, MeResponse } from '@/lib/types';

const M = defineMessages({
  de: {
    deleteChat: 'Chat löschen',
    deleteChatNamed: (title: string) => `Chat „${title}“ löschen`,
    checkingSignIn: 'Anmeldung wird geprüft …',
    notSignedIn: 'Nicht angemeldet',
    toSignIn: 'Zur Anmeldung',
    nav: {
      chat: 'Chat',
      documents: 'Dokumente',
      wiki: 'Wiki',
      search: 'Suche',
      media: 'Medien',
    },
    admin: {
      sources: 'Quellen',
      sync: 'Sync',
      jobs: 'Jobs',
      workspaces: 'Workspaces',
      knowledgeBases: 'Wissensbasen',
      analytics: 'Analytics',
      users: 'Benutzer',
      members: 'Mitglieder',
      taxonomy: 'Schlagwörter',
      attributes: 'Attribute',
      api: 'API',
      skills: 'MCP-Skills',
      audit: 'Audit',
      settings: 'Einstellungen',
    },
    showNav: 'Navigation einblenden',
    hideNav: 'Navigation ausblenden',
    resizeNav: 'Breite der Navigation ändern (Doppelklick: Standard)',
    newChat: 'Neuer Chat',
    administration: 'Verwaltung',
    adminWorkspace: (name: string) => `Workspace „${name}“`,
    adminAllWorkspaces: 'Alle Workspaces',
    adminGlobal: 'Global',
    myAccess: 'Mein Zugang & MCP',
    myTasks: 'Meine Aufgaben',
    preferences: 'Präferenzen',
    product: 'yacRag',
    searchChats: 'Chats durchsuchen',
    pinned: 'Angeheftet',
    results: 'Treffer',
    noResults: 'Keine Treffer',
    recent: 'Zuletzt',
    knowledgeBases: 'Wissensbasen',
    kbChat: (name: string) => `Neuer Chat in der Wissensbasis „${name}“`,
    noKbs: 'Noch keine Wissensbasen',
    allContent: 'Alle Inhalte',
    kbGroup: (name: string) => `Wissensbasis „${name}“ auf- oder zuklappen`,
    version: (v: string) => `Version ${v}`,
    built: (at: string) => `gebaut ${at}`,
    started: (at: string) => `gestartet ${at}`,
    noChatsInWorkspace: 'Noch keine Chats',
    noChats: 'Keine Chats',
    unassigned: (n: number) => `${n} ${n === 1 ? 'Chat' : 'Chats'} ohne Workspace – alle zeigen`,
    signOut: 'Abmelden',
    deleteChatTitle: 'Chat löschen?',
    deleteChatText: (title: string) => `„${title}“ wird mit allen Nachrichten gelöscht.`,
    workspace: 'Workspace',
    workspaceAll: 'Workspace: alle',
    workspaceNamed: (name: string) => `Workspace: ${name}`,
    adminArea: 'Admin-Bereich',
    noWorkspace: 'Ihr Konto ist keinem Workspace zugeordnet. Bitte wenden Sie sich an Ihre IT (Gruppe fehlt).',
    noWorkspaceLocal:
      'Ihr Konto hat noch keinen Zugang zu einem Workspace. Bitte lassen Sie sich mit dieser E-Mail-Adresse einladen.',
  },
  en: {
    deleteChat: 'Delete chat',
    deleteChatNamed: (title: string) => `Delete chat "${title}"`,
    checkingSignIn: 'Checking sign-in …',
    notSignedIn: 'Not signed in',
    toSignIn: 'Go to sign-in',
    nav: {
      chat: 'Chat',
      documents: 'Documents',
      wiki: 'Wiki',
      search: 'Search',
      media: 'Media',
    },
    admin: {
      sources: 'Sources',
      sync: 'Sync',
      jobs: 'Jobs',
      workspaces: 'Workspaces',
      knowledgeBases: 'Knowledge bases',
      analytics: 'Analytics',
      users: 'Users',
      members: 'Members',
      taxonomy: 'Keywords',
      attributes: 'Attributes',
      api: 'API',
      skills: 'MCP skills',
      audit: 'Audit',
      settings: 'Settings',
    },
    showNav: 'Show navigation',
    hideNav: 'Hide navigation',
    resizeNav: 'Resize the navigation (double-click: default)',
    newChat: 'New chat',
    administration: 'Administration',
    adminWorkspace: (name: string) => `Workspace “${name}”`,
    adminAllWorkspaces: 'All workspaces',
    adminGlobal: 'Global',
    myAccess: 'My access & MCP',
    myTasks: 'My tasks',
    preferences: 'Preferences',
    product: 'yacRag',
    searchChats: 'Search chats',
    pinned: 'Pinned',
    results: 'Results',
    noResults: 'No results',
    recent: 'Recent',
    knowledgeBases: 'Knowledge bases',
    kbChat: (name: string) => `New chat in the knowledge base "${name}"`,
    noKbs: 'No knowledge bases yet',
    allContent: 'All content',
    kbGroup: (name: string) => `Expand or collapse the knowledge base "${name}"`,
    version: (v: string) => `Version ${v}`,
    built: (at: string) => `built ${at}`,
    started: (at: string) => `started ${at}`,
    noChatsInWorkspace: 'No chats yet',
    noChats: 'No chats',
    unassigned: (n: number) => `${n} ${n === 1 ? 'chat' : 'chats'} without a workspace – show all`,
    signOut: 'Sign out',
    deleteChatTitle: 'Delete chat?',
    deleteChatText: (title: string) => `"${title}" will be deleted with all its messages.`,
    workspace: 'Workspace',
    workspaceAll: 'Workspace: all',
    workspaceNamed: (name: string) => `Workspace: ${name}`,
    adminArea: 'Admin area',
    noWorkspace: 'Your account is not assigned to any workspace. Please contact your IT (group missing).',
    noWorkspaceLocal:
      'Your account has no access to a workspace yet. Please ask to be invited with this e-mail address.',
  },
});

export const Route = createFileRoute('/_app')({
  // The workspace is part of every URL in the app (`/w/<ws>/…`, inside the router `?ws=`), so links can be shared.
  validateSearch: validateWorkspaceSearch,
  search: { middlewares: [retainSearchParams<WorkspaceSearch>(['ws'])] },
  component: AppLayout,
});

/** One chat in the sidebar; the bin shows on hover and asks before deleting. */
function ChatItem({
  chat,
  kb,
  on,
  pinned,
  onDelete,
}: {
  chat: ChatSummary;
  /** Knowledge base of the group it is listed in; the chat opens narrowed to it and the group stays open. */
  kb?: string;
  on: boolean;
  pinned?: boolean;
  onDelete: () => void;
}) {
  const t = useT(M);
  return (
    <div className={`recitem ${on ? 'on' : ''}`}>
      <Link
        to="/chat/$chatId"
        params={{ chatId: chat.id }}
        search={kb ? { kb } : {}}
        className={on ? 'on' : ''}
        title={chat.title}
      >
        {pinned ? <Pin className="i" /> : null}
        <span>{chat.title}</span>
      </Link>
      <button
        type="button"
        className="ib del"
        title={t.deleteChat}
        aria-label={t.deleteChatNamed(chat.title)}
        onClick={onDelete}
      >
        <Trash2 className="i" />
      </button>
    </div>
  );
}

/** One group of the sidebar: a knowledge base, or everything when the workspace has none listed yet. */
interface SideGroup {
  id: string;
  kb: KnowledgeBase | null;
  name: string;
  color: string | null;
  /** Workspace name, shown when groups of several workspaces are listed. */
  wsName: string | null;
  chats: ChatSummary[];
}

/**
 * Knowledge bases as groups, like folders: only one is open at a time. Each holds Chat, Documents, Wiki, Search and
 * Media for its content (`?kb=`), and its chats sit under "Chat", pinned ones first.
 */
function KbGroups({
  groups,
  openId,
  onOpen,
  activeKb,
  chatId,
  chatsLoaded,
  empty,
  extra,
  onDelete,
}: {
  groups: SideGroup[];
  openId: string;
  onOpen: (id: string) => void;
  /** `?kb=` of the current page. */
  activeKb: string | undefined;
  chatId: string | undefined;
  chatsLoaded: boolean;
  /** Text when a group has no chats. */
  empty: string;
  /** Below the chats of the first group (chats without a workspace). */
  extra?: ReactNode;
  onDelete: (c: ChatSummary) => void;
}) {
  const t = useT(M);
  const location = useLocation();
  return (
    <>
      {groups.map((g, gi) => {
        const open = g.id === openId;
        const Icon = open ? ChevronDown : ChevronRight;
        const search = g.kb ? { ws: g.kb.workspaceId, kb: g.kb.id } : {};
        // A page belongs to this group when its `?kb=` names it; without one, to the standard group.
        const here = activeKb ? activeKb.split(',')[0] === g.kb?.id : Boolean(g.kb?.isDefault || !g.kb);
        const pinned = g.chats.filter((c) => c.pinned);
        const recent = g.chats.filter((c) => !c.pinned).slice(0, 30);
        return (
          <div key={g.id} className={`kbgrp ${open ? 'open' : ''}`}>
            <button
              type="button"
              className="kbgrp-head"
              aria-expanded={open}
              title={t.kbGroup(g.name)}
              onClick={() => onOpen(open ? '' : g.id)}
            >
              <Icon className="i chev" />
              <Library className="i" style={g.color ? { color: g.color } : undefined} />
              <span className="kbgrp-name">
                {g.name}
                {g.wsName ? <span className="muted"> · {g.wsName}</span> : null}
              </span>
            </button>
            {open ? (
              <div className="kbgrp-body">
                {USER_NAV.map((n) => {
                  const on = here && (location.pathname === n.to || location.pathname.startsWith(`${n.to}/`));
                  return (
                    <div key={n.to}>
                      <Link to={n.to} search={search} className={on && !(n.to === '/chat' && chatId) ? 'on' : ''}>
                        <n.icon className="i" />
                        {t.nav[n.key]}
                      </Link>
                      {n.to === '/chat' ? (
                        <div className="recent">
                          {[...pinned, ...recent].map((c) => (
                            <ChatItem
                              key={c.id}
                              chat={c}
                              kb={g.kb && !g.kb.isDefault ? g.kb.id : undefined}
                              on={chatId === c.id}
                              pinned={c.pinned}
                              onDelete={() => onDelete(c)}
                            />
                          ))}
                          {chatsLoaded && !g.chats.length ? (
                            <div className="small muted" style={{ padding: '4px 10px' }}>
                              {empty}
                            </div>
                          ) : null}
                          {gi === 0 ? extra : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

/** Deployed version under the navigation: version, short commit and build time; details in the tooltip. */
function BuildLine() {
  const t = useT(M);
  const build = useQuery({ queryKey: ['build'], queryFn: () => api<BuildInfo>('/api/build'), staleTime: Infinity });
  const b = build.data;
  if (!b) return null;
  const at = b.builtAt ?? b.startedAt;
  const title = [
    'yacRag · part of yacStack · © efec AG',
    t.version(b.version),
    b.commit,
    b.builtAt ? t.built(fmtDateTime(b.builtAt)) : null,
    t.started(fmtDateTime(b.startedAt)),
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <div className="buildline" title={title}>
      <div>
        <b>yacRag</b> v{b.version}
        {b.commit ? ` · ${b.commit.slice(0, 7)}` : ''}
      </div>
      <div>{fmtDateTime(at)}</div>
    </div>
  );
}

function AppLayout() {
  const t = useT(M);
  const me = useQuery(meQuery);
  const prefs = useQuery({
    queryKey: ['preferences'],
    queryFn: () => api<Record<string, unknown>>('/api/me/preferences'),
    enabled: Boolean(me.data),
  });
  // The theme stored with the preferences wins over the browser's copy, so it follows the person across devices.
  const theme = prefs.data?.theme;
  useEffect(() => {
    applyTheme(theme === 'light' || theme === 'dark' || theme === 'system' ? theme : storedTheme());
  }, [theme]);
  // Same for the UI language; without a stored one the browser's choice stays.
  const uiLanguage = prefs.data?.uiLanguage;
  useEffect(() => {
    if (isLocale(uiLanguage)) setLocale(uiLanguage);
  }, [uiLanguage]);
  if (me.isPending) return <Loading label={t.checkingSignIn} />;
  if (me.error || !me.data) {
    return (
      <div className="content">
        <ErrorBox error={me.error ?? new Error(t.notSignedIn)} />
        <a className="btn" href="/login">
          {t.toSignIn}
        </a>
      </div>
    );
  }
  const fallback = typeof prefs.data?.defaultWorkspaceId === 'string' ? prefs.data.defaultWorkspaceId : null;
  return (
    <WorkspaceProvider valid={me.data.workspaces.map((w) => w.id)} fallback={fallback}>
      <UnsavedChangesProvider>
        <Shell me={me.data} />
      </UnsavedChangesProvider>
    </WorkspaceProvider>
  );
}

/** Value of the "all workspaces" entry: Radix Select items cannot have an empty value. */
const ALL_WS = '__all__';

const USER_NAV = [
  { to: '/chat', key: 'chat', icon: MessageSquare },
  { to: '/documents', key: 'documents', icon: FileText },
  { to: '/wiki', key: 'wiki', icon: BookOpen },
  { to: '/media', key: 'media', icon: Image },
  { to: '/search', key: 'search', icon: Search },
] as const;

/** The users page holds two sidebar entries; its tab decides which one is highlighted. */
function adminTabOn(location: { pathname: string; search: unknown }, entry: 'people' | 'groups') {
  if (!location.pathname.startsWith('/admin/users')) return false;
  const tab = (location.search as { tab?: string }).tab;
  const groups = tab === 'groups' || tab === 'roles';
  return entry === 'groups' ? groups : !groups;
}

/** Admin pages, split into those that follow the workspace chosen at the top and those for the whole instance. */
function adminNav(me: MeResponse, analytics = false) {
  const a = accessOf(me);
  const l = msg(M).admin;
  const items: {
    to: string;
    search?: { tab: 'people' | 'groups' };
    label: string;
    icon: LucideIcon;
    scope: 'workspace' | 'global';
    show: boolean;
  }[] = [
    { to: '/admin/sources', label: l.sources, icon: Database, scope: 'workspace', show: a.workspaceAdmin },
    {
      to: '/admin/knowledge-bases',
      label: l.knowledgeBases,
      icon: Library,
      scope: 'workspace',
      show: a.workspaceAdmin,
    },
    {
      to: '/admin/users',
      search: { tab: 'people' },
      label: l.members,
      icon: Users,
      scope: 'workspace',
      show: a.workspaceAdmin,
    },
    {
      to: '/admin/analytics',
      label: l.analytics,
      icon: BarChart3,
      scope: 'workspace',
      show: a.workspaceAdmin && analytics,
    },
    {
      to: '/admin/workspaces',
      label: l.workspaces,
      icon: LayoutGrid,
      scope: 'global',
      show: a.workspaceAdmin || a.workspaceCreator,
    },
    {
      to: '/admin/users',
      search: { tab: 'groups' },
      label: l.users,
      icon: UserCog,
      scope: 'global',
      show: a.tenantAdmin || a.superadmin,
    },
    { to: '/admin/taxonomy', label: l.taxonomy, icon: Tags, scope: 'global', show: a.tenantAdmin },
    { to: '/admin/api', label: l.api, icon: KeyRound, scope: 'global', show: a.tenantAdmin },
    { to: '/admin/skills', label: l.skills, icon: BookOpenCheck, scope: 'global', show: a.tenantAdmin },
    { to: '/admin/audit', label: l.audit, icon: ScrollText, scope: 'global', show: a.tenantAdmin },
    { to: '/admin/settings', label: l.settings, icon: Settings, scope: 'global', show: a.tenantAdmin },
  ];
  return items.filter((i) => i.show);
}

function Shell({ me }: { me: MeResponse }) {
  const t = useT(M);
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const cfg = useQuery(authConfigQuery);
  const access = useMemo(() => accessOf(me), [me]);
  const inAdmin = location.pathname.startsWith('/admin');
  const settingsData = useSettings().data;
  const analyticsOn = Boolean(settingsData?.analyticsEnabled);
  const { workspaceId, setWorkspaceId } = useWorkspace();
  const [find, setFind] = useState('');
  const [collapsed, setCollapsed] = useState(
    () => typeof localStorage !== 'undefined' && localStorage.getItem('kb.sidebar') === 'collapsed',
  );
  const [sideWidth, setSideWidth] = useSidebarWidth();
  const navRef = usePanelRef();
  // Only the first layout; afterwards the panel owns its size (drag, keyboard, toggle button).
  const [initialSize] = useState(collapsed ? SIDEBAR_RAIL : sideWidth);
  // The panel folds into the rail when dragged below its minimum and opens again when dragged out.
  const onNavResize = (px: number) => {
    // Not compared with the minimum: in a very small window a third of it is less than that.
    const rail = px <= SIDEBAR_RAIL + 1;
    if (rail === collapsed) return;
    localStorage.setItem('kb.sidebar', rail ? 'collapsed' : 'open');
    setCollapsed(rail);
  };
  const toggleSide = () => {
    if (collapsed) navRef.current?.resize(sideWidth);
    else navRef.current?.collapse();
  };
  // The open sidebar group (a knowledge base ID, "" = all closed); only one is open at a time.
  const [openGroup, setOpenGroup] = useState<string | null>(() =>
    typeof localStorage !== 'undefined' ? localStorage.getItem('kb.sidebar.open') : null,
  );
  const openGroupAs = (id: string) => {
    localStorage.setItem('kb.sidebar.open', id);
    setOpenGroup(id);
  };
  const chats = useChats(find.trim() || undefined);
  const kbs = useKbs(workspaceId);
  const { kb: kbParam } = useSearch({ strict: false }) as { kb?: string };
  const brand = brandingKb(kbs.data ?? [], kbParam, workspaceId);
  useLook(settingsData?.appearance, brand);
  // Chats from before chats had a workspace (or started under "alle") only show under "Workspace: alle".
  const allChats = useChats(find.trim() || undefined, true);
  const unassigned = workspaceId ? (allChats.data ?? []).filter((c) => !c.workspaceId).length : 0;
  const [del, setDel] = useState<ChatSummary | null>(null);
  const params = useParams({ strict: false }) as { chatId?: string };

  const logout = async () => {
    const res = await api<{ redirect: string | null }>('/api/auth/logout', { method: 'POST' }).catch(() => null);
    qc.clear();
    // After an OIDC login the IdP session ends too (Keycloak/Entra), then the IdP sends the browser back to /login.
    if (res?.redirect) {
      window.location.assign(res.redirect);
      return;
    }
    await navigate({ to: '/login' });
  };

  // Sidebar groups: the knowledge bases (the standard one, "Alle Inhalte", first per workspace) with their chats.
  // Empty ones are listed too, so a new knowledge base shows up at once while it is being filled.
  const groups = useMemo<SideGroup[]>(() => {
    const list = kbs.data ?? [];
    const all = chats.data ?? [];
    const wsName = new Map(me.workspaces.map((w) => [w.id, w.name]));
    const showWs = new Set(list.map((k) => k.workspaceId)).size > 1;
    if (!list.length) return [{ id: 'all', kb: null, name: t.allContent, color: null, wsName: null, chats: all }];
    const firstDefault = list.find((k) => k.isDefault)?.id;
    // A chat that asked a listed knowledge base other than the standard one is filed there only.
    const own = new Set(list.filter((k) => !k.isDefault).map((k) => k.id));
    const filed = (c: ChatSummary) => c.kbIds.some((id) => own.has(id));
    return list.map((k) => ({
      id: k.id,
      kb: k,
      name: k.name,
      color: k.color,
      wsName: showWs ? (wsName.get(k.workspaceId) ?? null) : null,
      // The standard knowledge base holds the chats of its workspace that are not filed under another one (or that
      // asked it as well); chats without a workspace go to the first one. Other knowledge bases hold the chats that
      // asked them.
      chats: k.isDefault
        ? all.filter(
            (c) =>
              (c.workspaceId === k.workspaceId || (c.workspaceId === null && k.id === firstDefault)) &&
              (!filed(c) || c.kbIds.includes(k.id)),
          )
        : all.filter((c) => c.kbIds.includes(k.id)),
    }));
  }, [kbs.data, chats.data, me.workspaces, t.allContent]);
  // Opening a page of a knowledge base (`?kb=`) opens its group; without a stored choice the first group is open.
  const kbFirst = kbParam?.split(',')[0];
  useEffect(() => {
    if (kbFirst && groups.some((g) => g.id === kbFirst) && openGroup !== kbFirst) openGroupAs(kbFirst);
  }, [kbFirst, groups]);
  const openId = openGroup ?? groups[0]?.id ?? '';
  const noAccess = me.workspaces.length === 0 && !access.anyAdmin;

  return (
    <>
      <ResizablePanelGroup
        orientation="horizontal"
        className={`app ${collapsed ? 'collapsed' : ''}`}
        // Store the width once a drag ends. A smaller window only limits the width, it does not change the stored one.
        onLayoutChanged={(_, { isUserInteraction }) => {
          if (!isUserInteraction) return;
          const px = navRef.current?.getSize().inPixels;
          if (px && px > SIDEBAR_RAIL + 1) setSideWidth(px);
        }}
      >
        <ResizablePanel
          id="nav"
          panelRef={navRef}
          defaultSize={initialSize}
          collapsible
          collapsedSize={SIDEBAR_RAIL}
          minSize={SIDEBAR_MIN}
          maxSize={SIDEBAR_MAX}
          onResize={(size) => onNavResize(size.inPixels)}
          groupResizeBehavior="preserve-pixel-size"
        >
          {collapsed ? (
            <aside className="side rail">
              <button type="button" className="ib" title={t.showNav} aria-label={t.showNav} onClick={toggleSide}>
                <PanelLeftOpen className="i" />
              </button>
              <Link to="/chat" className="ib" title={t.newChat}>
                <SquarePen className="i" />
              </Link>
              <div className="rail-sep" />
              {USER_NAV.map((n) => (
                <Link key={n.to} to={n.to} className="ib" activeProps={{ className: 'ib on' }} title={t.nav[n.key]}>
                  <n.icon className="i" />
                </Link>
              ))}
              {access.anyAdmin ? (
                <Link
                  to={adminNav(me, analyticsOn)[0]?.to ?? '/admin/sources'}
                  className={`ib ${inAdmin ? 'on' : ''}`}
                  title={t.administration}
                >
                  <Layers className="i" />
                </Link>
              ) : null}
              <span style={{ flex: 1 }} />
              <Link to="/tasks" className="ib" activeProps={{ className: 'ib on' }} title={t.myTasks}>
                <ListChecks className="i" />
              </Link>
              <Link to="/profile" className="ib" activeProps={{ className: 'ib on' }} title={t.myAccess}>
                <KeyRound className="i" />
              </Link>
              <Link to="/preferences" className="ib" activeProps={{ className: 'ib on' }} title={t.preferences}>
                <Settings className="i" />
              </Link>
              <span className="avatar" title={me.name}>
                {initials(me.name)}
              </span>
            </aside>
          ) : (
            <aside className="side">
              <div className="brand">
                <Logo size={28} />
                <span
                  className="wordmark"
                  style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  title={brand?.title ?? undefined}
                >
                  {brand?.title || cfg.data?.instanceName || t.product}
                </span>
                <button type="button" className="ib" title={t.hideNav} aria-label={t.hideNav} onClick={toggleSide}>
                  <PanelLeftClose className="i" />
                </button>
              </div>
              <Link to="/chat" className="newchat">
                <SquarePen className="i" />
                {t.newChat}
              </Link>
              {!inAdmin ? (
                <label className="find">
                  <Search className="i" />
                  <input
                    value={find}
                    onChange={(e) => setFind(e.target.value)}
                    placeholder={t.searchChats}
                    aria-label={t.searchChats}
                  />
                </label>
              ) : null}
              <div className="side-scroll">
                <div className="nav">
                  {/* Knowledge bases as groups, in the admin area too, so they stay one click away. */}
                  <KbGroups
                    groups={groups}
                    openId={openId}
                    onOpen={openGroupAs}
                    activeKb={kbParam}
                    chatId={params.chatId}
                    chatsLoaded={Boolean(chats.data)}
                    empty={find ? t.noResults : workspaceId ? t.noChatsInWorkspace : t.noChats}
                    extra={
                      unassigned ? (
                        <button
                          type="button"
                          className="small muted linklike"
                          style={{ padding: '4px 10px', textAlign: 'left' }}
                          onClick={() => setWorkspaceId(null)}
                        >
                          {t.unassigned(unassigned)}
                        </button>
                      ) : null
                    }
                    onDelete={setDel}
                  />
                  {inAdmin ? (
                    <>
                      {(['workspace', 'global'] as const).map((scope) => {
                        const items = adminNav(me, analyticsOn).filter((n) => n.scope === scope);
                        if (!items.length) return null;
                        const wsTitle = workspaceId
                          ? t.adminWorkspace(me.workspaces.find((w) => w.id === workspaceId)?.name ?? '')
                          : t.adminAllWorkspaces;
                        return (
                          <Fragment key={scope}>
                            <div className="grp">{scope === 'workspace' ? wsTitle : t.adminGlobal}</div>
                            {items.map((n) => (
                              <Link
                                key={`${n.to}-${n.search?.tab ?? ''}`}
                                to={n.to}
                                search={n.search}
                                {...(n.search
                                  ? { className: adminTabOn(location, n.search.tab) ? 'on' : undefined }
                                  : { activeProps: { className: 'on' } })}
                              >
                                <n.icon className="i" />
                                {n.label}
                              </Link>
                            ))}
                          </Fragment>
                        );
                      })}
                    </>
                  ) : (
                    <>
                      {access.anyAdmin ? (
                        <>
                          <div className="grp" style={{ paddingTop: 14 }} />
                          <Link to={adminNav(me, analyticsOn)[0]?.to ?? '/admin/sources'}>
                            <Layers className="i" />
                            {t.administration}
                          </Link>
                        </>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
              <BuildLine />
              <LegalLine />
              <div className="me">
                <span className="avatar">{initials(me.name)}</span>
                <div className="who" style={{ flex: 1 }}>
                  {me.name}
                  <span>{roleLabel(me)}</span>
                </div>
                <div className="me-actions">
                  <Link to="/tasks" className="ib" activeProps={{ className: 'ib on' }} title={t.myTasks}>
                    <ListChecks className="i" />
                  </Link>
                  <Link to="/profile" className="ib" activeProps={{ className: 'ib on' }} title={t.myAccess}>
                    <KeyRound className="i" />
                  </Link>
                  <Link to="/preferences" className="ib" activeProps={{ className: 'ib on' }} title={t.preferences}>
                    <Settings className="i" />
                  </Link>
                  <button type="button" className="ib" title={t.signOut} onClick={logout}>
                    <LogOut className="i" />
                  </button>
                </div>
              </div>
            </aside>
          )}
        </ResizablePanel>
        <ResizableHandle
          withHandle
          className="side-resizer"
          aria-label={t.resizeNav}
          title={t.resizeNav}
          // Our own reset: the library's would go back to the size at page load, which can be the rail.
          disableDoubleClick
          onDoubleClick={() => {
            navRef.current?.resize(SIDEBAR_DEFAULT);
            setSideWidth(SIDEBAR_DEFAULT);
          }}
        />
        <ResizablePanel id="main" minSize={320}>
          <div className="body">
            <div className="top">
              <Select
                value={workspaceId ?? ALL_WS}
                onValueChange={(v) => setWorkspaceId(v === ALL_WS ? null : v)}
                // Reload the person's workspaces each time the list opens, so new memberships show up at once.
                onOpenChange={(open) => {
                  if (open) void qc.invalidateQueries({ queryKey: meQuery.queryKey });
                }}
              >
                <SelectTrigger size="sm" className="ws" aria-label={t.workspace}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_WS}>{t.workspaceAll}</SelectItem>
                  {me.workspaces.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {t.workspaceNamed(w.name)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="small muted">{cfg.data?.instanceName}</span>
              <span style={{ flex: 1 }} />
              <span className="small muted">{inAdmin ? t.adminArea : ''}</span>
            </div>
            {noAccess ? (
              <div className="content">
                <div className="notice err">{me.method === 'password' ? t.noWorkspaceLocal : t.noWorkspace}</div>
              </div>
            ) : (
              <Outlet />
            )}
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
      {del ? (
        <ConfirmDialog
          title={t.deleteChatTitle}
          text={t.deleteChatText(del.title)}
          onClose={() => setDel(null)}
          onConfirm={async () => {
            await api(`/api/chats/${del.id}`, { method: 'DELETE' });
            qc.removeQueries({ queryKey: ['chat', del.id] });
            await qc.invalidateQueries({ queryKey: ['chats'] });
            if (params.chatId === del.id) void navigate({ to: '/chat' });
          }}
        />
      ) : null}
    </>
  );
}
