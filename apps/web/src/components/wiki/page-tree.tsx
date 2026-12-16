import { createPortal } from 'react-dom';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  House,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { WIKI_HOME_PATH, wikiSlug, type WikiPage, type WikiPageSummary, type WikiSpace } from '@yacrag/shared';
import { ConfirmDialog, useToast } from '@/components/ui';
import { api, apiFetch, apiWithEtag } from '@/lib/api';
import { intlLocale } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { useFolders, usePages } from '@/lib/queries';

const M = defineMessages({
  de: {
    pageNotCreated: 'Seite nicht angelegt',
    folderNotCreated: 'Ordner nicht angelegt',
    notMoved: 'Nicht verschoben',
    notRenamed: 'Nicht umbenannt',
    untitled: 'Unbenannt',
    untitledN: (n: number) => `Unbenannt ${n}`,
    badName: 'Der Name darf kein „/“ enthalten und nicht mit „.“ beginnen.',
    pageDeleted: 'Seite gelöscht',
    deleted: 'Gelöscht',
    folderName: 'Name des Ordners',
    collapse: 'Zuklappen',
    expand: 'Aufklappen',
    newSubpage: 'Neue Unterseite',
    newPageInFolder: 'Neue Seite in diesem Ordner',
    more: 'Mehr',
    newPageIn: (where: string) => `Neue Seite in ${where}`,
    newFolderIn: (where: string) => `Neuer Ordner in ${where}`,
    newPage: 'Neue Seite',
    newFolder: 'Neuer Ordner',
    space: (name: string) => `Bereich ${name}`,
    newPageInSpace: 'Neue Seite in diesem Bereich',
    loading: 'Lädt …',
    noPages: 'Noch keine Seiten.',
    rename: 'Umbenennen',
    delete: 'Löschen',
    deleteSpace: 'Bereich löschen',
    deletePageTitle: 'Seite löschen',
    deletePage: (title: ReactNode) => (
      <>
        Seite <b>{title}</b> löschen? Die Versionen bleiben im Verlauf erhalten.
      </>
    ),
    deleteNode: (isPage: boolean, label: ReactNode, inside: number) => (
      <>
        {isPage ? 'Seite' : 'Ordner'} <b>{label}</b>
        {inside ? ` mit ${inside} ${inside === 1 ? 'Seite' : 'Seiten'} darin` : ''} löschen? Die Versionen der Seiten
        bleiben im Verlauf erhalten.
      </>
    ),
  },
  en: {
    pageNotCreated: 'Page not created',
    folderNotCreated: 'Folder not created',
    notMoved: 'Not moved',
    notRenamed: 'Not renamed',
    untitled: 'Untitled',
    untitledN: (n: number) => `Untitled ${n}`,
    badName: 'The name must not contain "/" or start with ".".',
    pageDeleted: 'Page deleted',
    deleted: 'Deleted',
    folderName: 'Folder name',
    collapse: 'Collapse',
    expand: 'Expand',
    newSubpage: 'New subpage',
    newPageInFolder: 'New page in this folder',
    more: 'More',
    newPageIn: (where: string) => `New page in ${where}`,
    newFolderIn: (where: string) => `New folder in ${where}`,
    newPage: 'New page',
    newFolder: 'New folder',
    space: (name: string) => `Wiki space ${name}`,
    newPageInSpace: 'New page in this space',
    loading: 'Loading …',
    noPages: 'No pages yet.',
    rename: 'Rename',
    delete: 'Delete',
    deleteSpace: 'Delete space',
    deletePageTitle: 'Delete page',
    deletePage: (title: ReactNode) => (
      <>
        Delete page <b>{title}</b>? Its versions stay in the history.
      </>
    ),
    deleteNode: (isPage: boolean, label: ReactNode, inside: number) => (
      <>
        Delete {isPage ? 'page' : 'folder'} <b>{label}</b>
        {inside ? ` with ${inside} ${inside === 1 ? 'page' : 'pages'} inside` : ''}? The versions of the pages stay in
        the history.
      </>
    ),
  },
});

interface TreeNode {
  name: string;
  path: string;
  page: WikiPageSummary | null;
  folder: boolean;
  children: TreeNode[];
}

const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const join = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);
const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** What a row shows: the page title, or the folder name. */
const labelOf = (n: TreeNode) => n.page?.title ?? n.name;

/** Folders (also empty ones) and pages as one tree; `prozesse/urlaub` lies in folder `prozesse`. */
function buildTree(pages: WikiPageSummary[], folders: string[], locale: string): TreeNode[] {
  const root: TreeNode = { name: '', path: '', page: null, folder: true, children: [] };
  const nodeAt = (path: string): TreeNode => {
    let node = root;
    path.split('/').forEach((part, i, parts) => {
      const p = parts.slice(0, i + 1).join('/');
      let child = node.children.find((c) => c.path === p);
      if (!child) {
        child = { name: part, path: p, page: null, folder: false, children: [] };
        node.children.push(child);
      }
      node = child;
    });
    return node;
  };
  for (const f of folders) nodeAt(f).folder = true;
  for (const p of pages) nodeAt(p.path).page = p;
  // Start page first, then folders, then pages, each alphabetically (like Obsidian).
  const rank = (n: TreeNode) => (n.path === WIKI_HOME_PATH ? 0 : n.folder || n.children.length ? 1 : 2);
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => rank(a) - rank(b) || labelOf(a).localeCompare(labelOf(b), locale, { numeric: true }));
    for (const n of nodes) sort(n.children);
  };
  sort(root.children);
  return root.children;
}

type Editing = { kind: 'folder'; parent: string } | { kind: 'rename'; path: string } | null;

/**
 * The page tree of a wiki space, like the sidebar in Obsidian or Notion: "Neue Seite" and "Neuer Ordner" in the
 * folder that is selected (or that holds the open page), "+" and "…" on every row, rename in place, drag and
 * drop to move pages and folders.
 */
export function PageTree({
  space,
  expanded,
  onToggleSpace,
  live,
  current,
  toolbarSlot,
  onOpen,
  onMoved,
  onDeleted,
  onDeleteSpace,
}: {
  space: WikiSpace;
  /** Whether the space shows its folders and pages; pages are only loaded then. */
  expanded: boolean;
  onToggleSpace: () => void;
  live: boolean;
  /** Path of the open page if it is in this space, else null. */
  current: string | null;
  /** Where the active space puts its "Neue Seite" / "Neuer Ordner" buttons; null for the other spaces. */
  toolbarSlot: HTMLElement | null;
  onOpen: (path: string, edit?: boolean) => void;
  /** A page or folder moved; the open page may have been part of it. */
  onMoved: (from: string, to: string) => void;
  onDeleted: (path: string) => void;
  /** Set for workspace admins: offers "Bereich löschen" in the space's menu. */
  onDeleteSpace?: () => void;
}) {
  const t = useT(M);
  const spaceId = space.id;
  const pagesQ = usePages(expanded ? spaceId : undefined, live);
  const foldersQ = useFolders(expanded ? spaceId : undefined, live);
  const pages = useMemo(() => pagesQ.data ?? [], [pagesQ.data]);
  const folders = useMemo(() => foldersQ.data ?? [], [foldersQ.data]);
  const qc = useQueryClient();
  const toast = useToast();
  const locale = intlLocale();
  const tree = useMemo(() => buildTree(pages, folders, locale), [pages, folders, locale]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [menu, setMenu] = useState<{ node: TreeNode | null; x: number; y: number } | null>(null);
  const [deleting, setDeleting] = useState<TreeNode | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Opening a page (also from a link) selects it and unfolds the folders it lies in; they can be folded again.
  useEffect(() => {
    setSelected(current);
    if (current) expand(current);
  }, [current]);

  const nodes = useMemo(() => {
    const m = new Map<string, TreeNode>();
    const walk = (ns: TreeNode[]) => ns.forEach((n) => (m.set(n.path, n), walk(n.children)));
    walk(tree);
    return m;
  }, [tree]);

  /** Where "Neue Seite" and "Neuer Ordner" put things: the selected folder, or the folder of the selected page. */
  const target = (() => {
    const n = selected ? nodes.get(selected) : undefined;
    if (!n || n.path === WIKI_HOME_PATH) return '';
    return n.folder && !n.page ? n.path : parentOf(n.path);
  })();

  const expand = (path: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      for (const p of [...n]) if (under(path, p)) n.delete(p);
      return n;
    });
  const toggle = (path: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });

  const refresh = () => qc.invalidateQueries({ queryKey: ['wiki-pages', spaceId] });
  const run = async (title: string, fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(e, title);
    } finally {
      setBusy(false);
    }
  };

  /** Creates "Unbenannt" (or "Unbenannt 2" …) in `parent` right away and opens it in the editor, like Notion. */
  const newPage = (parent: string) =>
    run(t.pageNotCreated, async () => {
      const taken = new Set(pages.map((p) => p.path));
      let title = t.untitled;
      for (let i = 2; taken.has(join(parent, wikiSlug(title))); i++) title = t.untitledN(i);
      const page = await api<WikiPage>(`/api/wiki/spaces/${spaceId}/pages`, {
        method: 'POST',
        body: { path: join(parent, wikiSlug(title)), title, content: '' },
      });
      if (parent) expand(parent);
      if (!expanded) onToggleSpace();
      await refresh();
      onOpen(page.path, true);
    });

  const newFolder = (parent: string) => {
    if (!expanded) onToggleSpace();
    if (parent) expand(parent);
    setEditing({ kind: 'folder', parent });
  };

  const commitFolder = (parent: string, name: string) =>
    run(t.folderNotCreated, async () => {
      if (name.includes('/') || name.startsWith('.')) throw new Error(t.badName);
      const path = join(parent, name);
      await api(`/api/wiki/spaces/${spaceId}/folders`, { method: 'POST', body: { path } });
      await refresh();
      setSelected(path);
    });

  const move = (from: string, to: string, title?: string) =>
    run(t.notMoved, async () => {
      await api(`/api/wiki/spaces/${spaceId}/move`, { method: 'POST', body: { from, to, title } });
      await refresh();
      await qc.invalidateQueries({ queryKey: ['wiki-page', spaceId] });
      if (from !== to) {
        expand(parentOf(to));
        if (selected && under(selected, from)) setSelected(to + selected.slice(from.length));
        onMoved(from, to);
      }
    });

  /**
   * Renaming a page changes its title; its name in the path follows the title when it did so before
   * (`urlaub` for "Urlaub"), otherwise the path stays. Renaming a folder changes its name.
   */
  const rename = (n: TreeNode, value: string) => {
    if (n.page) {
      const follows = nameOf(n.path) === wikiSlug(n.page.title);
      const to = follows ? join(parentOf(n.path), wikiSlug(value)) : n.path;
      return move(n.path, to, value);
    }
    if (value.includes('/') || value.startsWith('.')) {
      toast.error(new Error(t.badName), t.notRenamed);
      return;
    }
    return move(n.path, join(parentOf(n.path), value));
  };

  const remove = async (n: TreeNode) => {
    if (n.page) {
      const { data } = await apiWithEtag<WikiPage>(`/api/wiki/pages/${n.page.id}`);
      await apiFetch(`/api/wiki/pages/${n.page.id}`, { method: 'DELETE', ifMatch: data.etag });
    }
    if (n.folder || n.children.length)
      await apiFetch(`/api/wiki/spaces/${spaceId}/folders`, { method: 'DELETE', query: { path: n.path } });
    await refresh();
    toast.ok(n.page && !n.children.length ? t.pageDeleted : t.deleted, labelOf(n));
    onDeleted(n.path);
  };

  /* --------------------------------------------------------- drag & drop ---- */

  const canDrop = (into: string) => {
    if (!drag) return false;
    if (under(into, drag)) return false; // not into itself
    if (parentOf(drag) === into) return false; // already there
    return into !== WIKI_HOME_PATH;
  };
  const dropProps = (into: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!canDrop(into)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropAt(into);
    },
    onDragLeave: (e: DragEvent) => {
      e.stopPropagation();
      setDropAt((d) => (d === into ? null : d));
    },
    onDrop: (e: DragEvent) => {
      if (!drag || !canDrop(into)) return;
      e.preventDefault();
      e.stopPropagation();
      const from = drag;
      setDrag(null);
      setDropAt(null);
      void move(from, join(into, nameOf(from)));
    },
  });

  /* -------------------------------------------------------------- render ---- */

  const openMenu = (e: ReactMouseEvent, node: TreeNode | null) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({
      node,
      x: e.type === 'contextmenu' ? e.clientX : r.right - 4,
      y: e.type === 'contextmenu' ? e.clientY : r.bottom + 2,
    });
  };

  const folderInput = (parent: string, depth: number) =>
    editing?.kind === 'folder' && editing.parent === parent ? (
      <InlineName
        depth={depth}
        icon={<Folder className="i" />}
        initial=""
        placeholder={t.folderName}
        onDone={(v) => {
          setEditing(null);
          if (v) void commitFolder(parent, v);
        }}
      />
    ) : null;

  const render = (list: TreeNode[], depth: number): ReactNode =>
    list.map((n) => {
      const isFolder = n.folder || n.children.length > 0;
      const open = !collapsed.has(n.path);
      const isHome = n.path === WIKI_HOME_PATH;
      const renaming = editing?.kind === 'rename' && editing.path === n.path;
      const icon = isHome ? (
        <House className="i" style={{ color: 'var(--accent-deep)' }} />
      ) : n.page ? (
        <FileText className="i" />
      ) : open ? (
        <FolderOpen className="i" />
      ) : (
        <Folder className="i" />
      );
      return (
        <div key={n.path}>
          {renaming ? (
            <InlineName
              depth={depth}
              icon={icon}
              initial={labelOf(n)}
              onDone={(v) => {
                setEditing(null);
                if (v && v !== labelOf(n)) void rename(n, v);
              }}
            />
          ) : (
            <div
              className={`tree-row ${(n.page ? current === n.path : selected === n.path) ? 'on' : ''} ${dropAt === n.path ? 'drop' : ''} ${drag === n.path ? 'dragging' : ''}`}
              style={{ paddingLeft: 2 + depth * 14 }}
              draggable={!isHome}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', n.path);
                setDrag(n.path);
              }}
              onDragEnd={() => {
                setDrag(null);
                setDropAt(null);
              }}
              onContextMenu={(e) => openMenu(e, n)}
              {...dropProps(n.path)}
            >
              {isFolder ? (
                <button
                  type="button"
                  className="tree-chev"
                  onClick={() => toggle(n.path)}
                  aria-label={open ? t.collapse : t.expand}
                >
                  {open ? <ChevronDown className="i" /> : <ChevronRight className="i" />}
                </button>
              ) : (
                <span className="tree-chev" />
              )}
              <button
                type="button"
                className="tree-label"
                title={n.path}
                onClick={() => {
                  setSelected(n.path);
                  if (n.page) onOpen(n.path);
                  else toggle(n.path);
                }}
                onDoubleClick={() => !isHome && setEditing({ kind: 'rename', path: n.path })}
              >
                {icon}
                <span>{labelOf(n)}</span>
              </button>
              {!isHome ? (
                <span className="tree-acts">
                  <button
                    type="button"
                    className="ib"
                    title={n.page ? t.newSubpage : t.newPageInFolder}
                    onClick={() => void newPage(n.path)}
                    disabled={busy}
                  >
                    <Plus className="i" />
                  </button>
                  <button type="button" className="ib" title="Mehr" onClick={(e) => openMenu(e, n)}>
                    <MoreHorizontal className="i" />
                  </button>
                </span>
              ) : null}
            </div>
          )}
          {isFolder && open ? render(n.children, depth + 1) : null}
          {open || !isFolder ? folderInput(n.path, depth + 1) : null}
        </div>
      );
    });

  const toolbar = (
    <div className="row" style={{ gap: 4 }}>
      <button
        type="button"
        className="btn sm"
        onClick={() => void newPage(target)}
        disabled={busy}
        title={t.newPageIn(`${space.name}${target ? ` / ${target}` : ''}`)}
      >
        <FilePlus className="i" />
        {t.newPage}
      </button>
      <button
        type="button"
        className="btn sm"
        onClick={() => newFolder(target)}
        disabled={busy}
        title={t.newFolderIn(`${space.name}${target ? ` / ${target}` : ''}`)}
      >
        <FolderPlus className="i" />
        {t.newFolder}
      </button>
    </div>
  );

  const menuNode = menu?.node ?? null;
  const menuPath = menuNode?.path ?? '';

  return (
    <div className="tree">
      {toolbarSlot ? createPortal(toolbar, toolbarSlot) : null}
      <div
        className={`tree-row space ${dropAt === '' ? 'drop' : ''}`}
        onContextMenu={(e) => openMenu(e, null)}
        {...dropProps('')}
      >
        <button
          type="button"
          className="tree-chev"
          onClick={onToggleSpace}
          aria-label={expanded ? t.collapse : t.expand}
        >
          {expanded ? <ChevronDown className="i" /> : <ChevronRight className="i" />}
        </button>
        <button
          type="button"
          className="tree-label"
          title={t.space(space.name)}
          onClick={() => {
            if (!expanded) onToggleSpace();
            setSelected(null);
            if (current === null) onOpen('');
          }}
        >
          <BookOpen className="i" />
          <span>{space.name}</span>
        </button>
        <span className="tree-acts">
          <button
            type="button"
            className="ib"
            title={t.newPageInSpace}
            onClick={() => void newPage('')}
            disabled={busy}
          >
            <Plus className="i" />
          </button>
          <button type="button" className="ib" title="Mehr" onClick={(e) => openMenu(e, null)}>
            <MoreHorizontal className="i" />
          </button>
        </span>
      </div>
      {expanded ? (
        <>
          {render(tree, 1)}
          {folderInput('', 1)}
          {pagesQ.isPending ? (
            <div className="small muted" style={{ paddingLeft: 34 }}>
              {t.loading}
            </div>
          ) : null}
          {pagesQ.data && !tree.length && editing?.kind !== 'folder' ? (
            <div className="small muted" style={{ paddingLeft: 34 }}>
              {t.noPages}
            </div>
          ) : null}
        </>
      ) : null}

      {menu ? (
        <TreeMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <button type="button" onClick={() => (setMenu(null), void newPage(menuPath))}>
            <FilePlus className="i" />
            {menuNode?.page ? t.newSubpage : t.newPage}
          </button>
          <button type="button" onClick={() => (setMenu(null), newFolder(menuPath))}>
            <FolderPlus className="i" />
            {t.newFolder}
          </button>
          {menuNode ? (
            <>
              <div className="sepl" />
              <button
                type="button"
                onClick={() => (setMenu(null), setEditing({ kind: 'rename', path: menuNode.path }))}
              >
                <Pencil className="i" />
                {t.rename}
              </button>
              <button type="button" className="danger" onClick={() => (setMenu(null), setDeleting(menuNode))}>
                <Trash2 className="i" />
                {t.delete}
              </button>
            </>
          ) : onDeleteSpace ? (
            <>
              <div className="sepl" />
              <button type="button" className="danger" onClick={() => (setMenu(null), onDeleteSpace())}>
                <Trash2 className="i" />
                {t.deleteSpace}
              </button>
            </>
          ) : null}
        </TreeMenu>
      ) : null}

      {deleting ? (
        <ConfirmDialog
          title={deleting.page && !deleting.children.length ? t.deletePageTitle : t.delete}
          text={<DeleteText node={deleting} pages={pages} />}
          onConfirm={() => remove(deleting)}
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </div>
  );
}

function DeleteText({ node, pages }: { node: TreeNode; pages: WikiPageSummary[] }) {
  const t = useT(M);
  const inside = pages.filter((p) => p.path.startsWith(`${node.path}/`)).length;
  if (node.page && !node.children.length) return t.deletePage(node.page.title);
  return t.deleteNode(Boolean(node.page), labelOf(node), inside);
}

/** Name input inside the tree: Enter or leaving the field keeps it, Escape discards. */
function InlineName({
  initial,
  placeholder,
  depth,
  icon,
  onDone,
}: {
  initial: string;
  placeholder?: string;
  depth: number;
  icon: ReactNode;
  onDone: (value: string | null) => void;
}) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(keep ? value.trim() || null : null);
  };
  return (
    <div className="tree-row editing" style={{ paddingLeft: 2 + depth * 14 }}>
      <span className="tree-chev" />
      {icon}
      <input
        ref={ref}
        className="tree-input"
        value={value}
        placeholder={placeholder}
        maxLength={200}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') finish(true);
          if (e.key === 'Escape') finish(false);
        }}
      />
    </div>
  );
}

/** Context menu at a screen position; closes on outside click, Escape or scroll. */
function TreeMenu({ x, y, onClose, children }: { x: number; y: number; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [pos, setPos] = useState({ left: x, top: y });
  useEffect(() => {
    const el = ref.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({
        left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
        top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
      });
    }
    const shut = () => close.current();
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && shut();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && shut();
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', shut, true);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
      window.removeEventListener('scroll', shut, true);
    };
  }, [x, y]);
  return (
    <div ref={ref} className="menu" role="menu" style={{ position: 'fixed', left: pos.left, top: pos.top }}>
      {children}
    </div>
  );
}
