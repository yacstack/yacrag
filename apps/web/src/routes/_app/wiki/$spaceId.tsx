import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BookOpen, ChevronRight, Folder, History, Pencil, Plus, Trash2 } from 'lucide-react';
import { WIKI_HOME_PATH, type WikiPage, type WikiSpace } from '@yacrag/shared';
import { Markdown } from '@/components/markdown';
import { BackButton, ConfirmDialog, Empty, ErrorBox, Loading, useToast } from '@/components/ui';
import { CreateSpaceDialog } from '@/components/wiki/create-space-dialog';
import { PageEditor } from '@/components/wiki/page-editor';
import { PageTree } from '@/components/wiki/page-tree';
import { PageVersions } from '@/components/wiki/page-versions';
import { Properties } from '@/components/wiki/properties';
import { accessOf } from '@/lib/access';
import { ApiError, apiFetch, apiWithEtag } from '@/lib/api';
import { fmtDate, intlLocale } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe, usePages, useSpaces } from '@/lib/queries';
import { useWorkspace } from '@/lib/workspace';
import { wikiLinkContext } from '@/lib/wiki-links';
import { usePageNames, usePageTitle } from '@/lib/page-title';

const M = defineMessages({
  de: {
    notFound: 'Bereich nicht gefunden oder kein Zugriff.',
    toOverview: 'Zur Übersicht',
    newSpaceHint: 'Neuen Bereich anlegen (Workspace-Admins)',
    space: 'Bereich',
    treeHint: 'Ziehen zum Verschieben · Rechtsklick oder „…“ für mehr',
    pageCreated: 'Seite angelegt',
    noPages: 'Dieser Bereich hat noch keine Seiten.',
    createFirst: 'Erste Seite anlegen',
    createPage: (path: string) => `Seite „${path}“ anlegen`,
    saved: 'Gespeichert',
    path: 'Pfad',
    edit: 'Bearbeiten',
    versions: 'Versionen',
    delete: 'Löschen',
    versionLine: (v: number, who: string, when: string) => `Version ${v} · ${who} · ${when}`,
    backlinks: (n: number) => `Rückverweise (${n})`,
    fileMissing:
      'Der Inhalt dieser Seite fehlt im Speicher (S3): Die Datei der aktuellen Version wurde nicht gefunden, etwa weil der Speicher gewechselt oder geleert wurde. Unter „Versionen“ lässt sich eine ältere Version wiederherstellen; Seiten der Plattform-Doku schreibt der nächste Start der API neu.',
    noBacklinks: 'Keine Seite verweist hierher.',
    deleteSpace: 'Bereich löschen',
    deleteSpaceText: (name: ReactNode) => (
      <>
        Bereich <b>{name}</b> mit allen Ordnern, Seiten, Bildern und Versionen löschen? Das lässt sich nicht rückgängig
        machen.
      </>
    ),
    spaceDeleted: 'Bereich gelöscht',
    deletePage: 'Seite löschen',
    deletePageText: (title: ReactNode) => (
      <>
        Seite <b>{title}</b> löschen? Die Versionen bleiben im Verlauf erhalten.
      </>
    ),
    pageDeleted: 'Seite gelöscht',
  },
  en: {
    notFound: 'Wiki space not found or no access.',
    toOverview: 'Back to overview',
    newSpaceHint: 'Create a new wiki space (workspace admins)',
    space: 'Space',
    treeHint: 'Drag to move · Right-click or "…" for more',
    pageCreated: 'Page created',
    noPages: 'This space has no pages yet.',
    createFirst: 'Create first page',
    createPage: (path: string) => `Create page "${path}"`,
    saved: 'Saved',
    path: 'Path',
    edit: 'Edit',
    versions: 'Versions',
    delete: 'Delete',
    versionLine: (v: number, who: string, when: string) => `Version ${v} · ${who} · ${when}`,
    backlinks: (n: number) => `Backlinks (${n})`,
    fileMissing:
      'The content of this page is missing in the storage (S3): the file of the current version was not found, e.g. because the storage was switched or emptied. An older version can be restored under “Versions”; pages of the platform docs are written again at the next API start.',
    noBacklinks: 'No page links here.',
    deleteSpace: 'Delete space',
    deleteSpaceText: (name: ReactNode) => (
      <>
        Delete space <b>{name}</b> with all its folders, pages, images and versions? This cannot be undone.
      </>
    ),
    spaceDeleted: 'Space deleted',
    deletePage: 'Delete page',
    deletePageText: (title: ReactNode) => (
      <>
        Delete page <b>{title}</b>? Its versions stay in the history.
      </>
    ),
    pageDeleted: 'Page deleted',
  },
});

type Mode = 'view' | 'edit' | 'new' | 'versions';

interface WikiSearch {
  path?: string;
  mode?: Mode;
  v?: number;
  base?: string;
}

const MODES: Mode[] = ['view', 'edit', 'new', 'versions'];

export const Route = createFileRoute('/_app/wiki/$spaceId')({
  validateSearch: (s: Record<string, unknown>): WikiSearch => ({
    path: typeof s.path === 'string' && s.path ? s.path : undefined,
    mode: MODES.includes(s.mode as Mode) ? (s.mode as Mode) : undefined,
    v: typeof s.v === 'number' ? s.v : typeof s.v === 'string' && /^\d+$/.test(s.v) ? Number(s.v) : undefined,
    base: typeof s.base === 'string' ? s.base : undefined,
  }),
  component: WikiSpacePage,
});

function WikiSpacePage() {
  const t = useT(M);
  const { spaceId } = Route.useParams();
  const search = Route.useSearch();
  const mode: Mode = search.mode ?? 'view';
  const navigate = useNavigate({ from: Route.fullPath });
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const access = accessOf(me);
  const spaces = useSpaces();
  // The workspace chosen at the top ("alle" = empty) limits the tree, as on the wiki overview.
  const { workspaceId } = useWorkspace();
  // Reading view polls page and tree, so changes by others appear live; the editor does not.
  const live = mode === 'view';
  const pages = usePages(spaceId, live);
  const space = spaces.data?.find((s) => s.id === spaceId);
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [deletingSpace, setDeletingSpace] = useState<WikiSpace | null>(null);
  // Spaces open in the tree; the current one always opens.
  const [openSpaces, setOpenSpaces] = useState<Set<string>>(() => new Set([spaceId]));
  useEffect(() => setOpenSpaces((s) => (s.has(spaceId) ? s : new Set(s).add(spaceId))), [spaceId]);
  // Choosing another workspace at the top while a space of a different one is open leads to the wiki overview.
  const lastWorkspace = useRef(workspaceId);
  useEffect(() => {
    if (lastWorkspace.current === workspaceId) return;
    lastWorkspace.current = workspaceId;
    const open = spaces.data?.find((s) => s.id === spaceId);
    if (workspaceId && open && open.workspaceId !== workspaceId) void navigate({ to: '/wiki' });
  }, [workspaceId, spaceId, spaces.data, navigate]);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const [deletingPage, setDeletingPage] = useState(false);

  // Start page first, then by path.
  const locale = intlLocale();
  const sortedPages = useMemo(
    () =>
      [...(pages.data ?? [])].sort(
        (a, b) =>
          Number(b.path === WIKI_HOME_PATH) - Number(a.path === WIKI_HOME_PATH) || a.path.localeCompare(b.path, locale),
      ),
    [pages.data, locale],
  );
  const path = search.path ?? (mode !== 'new' ? sortedPages[0]?.path : undefined);
  const isHome = path === WIKI_HOME_PATH;
  const linkCtx = useMemo(() => wikiLinkContext(spaceId, sortedPages), [spaceId, sortedPages]);

  const page = useQuery({
    queryKey: ['wiki-page', spaceId, path ?? ''],
    queryFn: async () => (await apiWithEtag<WikiPage>(`/api/wiki/spaces/${spaceId}/page`, { query: { path } })).data,
    enabled: Boolean(path) && mode !== 'new',
    refetchInterval: live ? 5_000 : false,
  });
  usePageTitle(mode !== 'new' ? page.data?.title : null, space?.name, usePageNames().wiki);

  const go = (s: WikiSearch) => void navigate({ to: '/wiki/$spaceId', params: { spaceId }, search: s });
  const reloadPage = async () => {
    await qc.invalidateQueries({ queryKey: ['wiki-page', spaceId] });
    await qc.invalidateQueries({ queryKey: ['wiki-pages', spaceId] });
  };

  if (spaces.data && !space) {
    return (
      <div className="content">
        <div className="notice err">{t.notFound}</div>
        <Link to="/wiki">{t.toOverview}</Link>
      </div>
    );
  }

  const wsName = space ? (me.workspaces.find((w) => w.id === space.workspaceId)?.name ?? '') : '';
  // Spaces grouped by workspace, in the order of the person's workspaces. With a workspace chosen at the top only
  // its spaces show; a space opened by link from another workspace stays visible on its own.
  const groups = me.workspaces
    .map((w) => ({
      id: w.id,
      name: w.name,
      spaces: (spaces.data ?? []).filter(
        (s) => s.workspaceId === w.id && (!workspaceId || s.workspaceId === workspaceId || s.id === spaceId),
      ),
    }))
    .filter((g) => g.spaces.length);
  const under = (p: string, root: string) => p === root || p.startsWith(`${root}/`);
  const openIn = (id: string, p: string, edit?: boolean) =>
    void navigate({
      to: '/wiki/$spaceId',
      params: { spaceId: id },
      search: p ? { path: p, mode: edit ? 'edit' : undefined } : {},
    });

  return (
    <div className="content">
      <div className="split">
        <div>
          <div className="card wiki-nav">
            <div className="row" style={{ marginBottom: 6, gap: 6 }}>
              <b>Wiki</b>
              <span style={{ flex: 1 }} />
              {access.adminWorkspaces.length ? (
                <button type="button" className="btn sm" onClick={() => setCreatingSpace(true)} title={t.newSpaceHint}>
                  <Plus className="i" />
                  {t.space}
                </button>
              ) : null}
            </div>
            <div ref={setToolbarSlot} style={{ marginBottom: 8 }} />
            {spaces.isPending ? <Loading /> : null}
            {spaces.error ? <ErrorBox error={spaces.error} /> : null}
            {pages.error ? <ErrorBox error={pages.error} /> : null}
            {groups.map((g) => (
              <Fragment key={g.id}>
                {groups.length > 1 ? <div className="tree-ws">{g.name}</div> : null}
                {g.spaces.map((s) => (
                  <PageTree
                    key={s.id}
                    space={s}
                    expanded={openSpaces.has(s.id)}
                    onToggleSpace={() =>
                      setOpenSpaces((o) => {
                        const n = new Set(o);
                        if (n.has(s.id)) n.delete(s.id);
                        else n.add(s.id);
                        return n;
                      })
                    }
                    live={live && s.id === spaceId}
                    current={s.id === spaceId && mode !== 'new' ? (path ?? null) : null}
                    toolbarSlot={s.id === spaceId ? toolbarSlot : null}
                    onOpen={(p, edit) => openIn(s.id, p, edit)}
                    onMoved={(from, to) => {
                      if (s.id === spaceId && path && under(path, from))
                        go({ path: to + path.slice(from.length), mode: search.mode });
                    }}
                    onDeleted={(p) => {
                      if (s.id === spaceId && path && under(path, p)) go({});
                    }}
                    onDeleteSpace={access.isWorkspaceAdmin(s.workspaceId) ? () => setDeletingSpace(s) : undefined}
                  />
                ))}
              </Fragment>
            ))}
            <div className="small muted" style={{ marginTop: 10 }}>
              {t.treeHint}
            </div>
          </div>
        </div>

        <div style={{ minWidth: 0 }}>
          {mode === 'new' ? (
            <PageEditor
              key={`new-${search.path ?? ''}`}
              spaceId={spaceId}
              page={null}
              pages={sortedPages}
              initialPath={search.path}
              onSaved={(p) => {
                toast.ok(t.pageCreated, p);
                go({ path: p });
              }}
              onCancel={() => go({ path: search.path?.replace(/\/$/, '') || undefined })}
            />
          ) : !path ? (
            pages.data ? (
              <Empty>
                {t.noPages}
                <div style={{ marginTop: 10 }}>
                  <button type="button" className="btn pri" onClick={() => go({ mode: 'new' })}>
                    <Plus className="i" />
                    {t.createFirst}
                  </button>
                </div>
              </Empty>
            ) : null
          ) : page.isPending ? (
            <Loading />
          ) : page.error ? (
            <>
              <ErrorBox error={page.error} />
              {page.error instanceof ApiError && page.error.status === 404 ? (
                <button type="button" className="btn" onClick={() => go({ mode: 'new', path })}>
                  <Plus className="i" />
                  {t.createPage(path)}
                </button>
              ) : null}
            </>
          ) : page.data ? (
            mode === 'edit' ? (
              <PageEditor
                key={`edit-${page.data.id}`}
                spaceId={spaceId}
                page={page.data}
                pages={sortedPages}
                onSaved={(p) => {
                  toast.ok(t.saved, p);
                  go({ path: p });
                }}
                onCancel={() => go({ path })}
              />
            ) : (
              <>
                <div className="row" style={{ gap: 8, marginBottom: 4 }}>
                  <BackButton to="/wiki" />
                  <nav className="crumbs small" aria-label={t.path}>
                    {wsName ? <span className="muted">{wsName}</span> : null}
                    {wsName ? <ChevronRight className="i" /> : null}
                    <Link to="/wiki/$spaceId" params={{ spaceId }} search={{}}>
                      <BookOpen className="i" />
                      {space?.name}
                    </Link>
                    {page.data.path
                      .split('/')
                      .slice(0, -1)
                      .map((seg, i, all) => {
                        const p = all.slice(0, i + 1).join('/');
                        const folderPage = sortedPages.find((x) => x.path === p);
                        return (
                          <Fragment key={p}>
                            <ChevronRight className="i" />
                            {folderPage ? (
                              <Link to="/wiki/$spaceId" params={{ spaceId }} search={{ path: p }}>
                                {folderPage.title}
                              </Link>
                            ) : (
                              <span>
                                <Folder className="i" />
                                {seg}
                              </span>
                            )}
                          </Fragment>
                        );
                      })}
                    <ChevronRight className="i" />
                    <span className="mono muted">{page.data.path}</span>
                  </nav>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <h4 className="title" style={{ margin: '4px 0 8px' }}>
                    {page.data.title}
                  </h4>
                  <span style={{ flex: 1 }} />
                  <button type="button" className="btn" onClick={() => go({ path, mode: 'edit' })}>
                    <Pencil className="i" />
                    {t.edit}
                  </button>
                  <button
                    type="button"
                    className={`btn ${mode === 'versions' ? 'pri' : ''}`}
                    onClick={() => go(mode === 'versions' ? { path } : { path, mode: 'versions' })}
                  >
                    <History className="i" />
                    {t.versions}
                  </button>
                  {!isHome ? (
                    <button type="button" className="btn danger" onClick={() => setDeletingPage(true)}>
                      <Trash2 className="i" />
                      {t.delete}
                    </button>
                  ) : null}
                </div>
                <div className="small muted" style={{ marginBottom: 8 }}>
                  {t.versionLine(page.data.version, page.data.updatedBy, fmtDate(page.data.updatedAt))}
                </div>
                {mode !== 'versions' ? <Properties attributes={page.data.attributes} /> : null}
                {mode === 'versions' ? (
                  <PageVersions
                    page={page.data}
                    selected={search.v}
                    onSelect={(v) => go({ path, mode: 'versions', v })}
                    onRestored={async (p) => {
                      qc.setQueryData(['wiki-page', spaceId, path], p);
                      await reloadPage();
                      go({ path, mode: 'versions', v: p.version });
                    }}
                    onStale={reloadPage}
                  />
                ) : (
                  <>
                    {page.data.fileMissing ? <div className="notice warn small">{t.fileMissing}</div> : null}
                    <Markdown text={page.data.content} wiki={linkCtx} className="prose-kb wiki-read" />
                    <div className="card small" style={{ marginTop: 16 }}>
                      <b>{t.backlinks(page.data.backlinks.length)}</b>
                      <br />
                      {page.data.backlinks.length ? (
                        page.data.backlinks.map((b, i) => (
                          <span key={b.id}>
                            {i ? ' · ' : ''}
                            <Link to="/wiki/$spaceId" params={{ spaceId }} search={{ path: b.path }}>
                              {b.title}
                            </Link>
                          </span>
                        ))
                      ) : (
                        <span className="muted">{t.noBacklinks}</span>
                      )}
                    </div>
                  </>
                )}
              </>
            )
          ) : null}
        </div>
      </div>

      {creatingSpace ? (
        <CreateSpaceDialog
          workspaces={access.adminWorkspaces}
          defaultWorkspaceId={space?.workspaceId}
          onClose={() => setCreatingSpace(false)}
          onCreated={async (s) => {
            await qc.invalidateQueries({ queryKey: ['wiki-spaces'] });
            await navigate({ to: '/wiki/$spaceId', params: { spaceId: s.id }, search: {} });
          }}
        />
      ) : null}
      {deletingSpace ? (
        <ConfirmDialog
          title={t.deleteSpace}
          text={t.deleteSpaceText(deletingSpace.name)}
          onConfirm={async () => {
            await apiFetch(`/api/wiki/spaces/${deletingSpace.id}`, { method: 'DELETE' });
            await qc.invalidateQueries({ queryKey: ['wiki-spaces'] });
            toast.ok(t.spaceDeleted, deletingSpace.name);
            if (deletingSpace.id === spaceId) await navigate({ to: '/wiki' });
          }}
          onClose={() => setDeletingSpace(null)}
        />
      ) : null}
      {deletingPage && page.data ? (
        <ConfirmDialog
          title={t.deletePage}
          text={t.deletePageText(page.data.title)}
          onConfirm={async () => {
            await apiFetch(`/api/wiki/pages/${page.data.id}`, { method: 'DELETE', ifMatch: page.data.etag });
            toast.ok(t.pageDeleted, page.data.path);
            await reloadPage();
            go({});
          }}
          onClose={() => setDeletingPage(false)}
        />
      ) : null}
    </div>
  );
}
