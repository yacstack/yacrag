import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Code2, Eye, FilePlus, GitCompare, ImagePlus, Save, Workflow, X } from 'lucide-react';
import { WIKI_HOME_PATH, wikiSlug, type WikiPage, type WikiPageSummary } from '@yacrag/shared';
import { Markdown } from '@/components/markdown';
import { CopyButton, ErrorBox, Modal } from '@/components/ui';
import { ApiError, api, apiWithEtag } from '@/lib/api';
import { diffLines } from '@/lib/diff';
import { fmtDateTime } from '@/lib/format';
import { fromBodyText, fromEditorText, toBodyText, toEditorText } from '@/lib/frontmatter';
import { defineMessages, useT } from '@/lib/i18n';
import { wikiLinkContext } from '@/lib/wiki-links';
import { DiffView } from './diff-view';
import { WikiWysiwyg } from './wysiwyg';
import { imageMarkdown, isWikiImage, uploadWikiImage, WIKI_IMAGE_ACCEPT } from '@/lib/wiki-files';
import { useUnsaved } from '@/lib/unsaved';

const M = defineMessages({
  de: {
    untitled: 'Unbenannt',
    needsTitle: 'Die Seite braucht einen Titel.',
    pathMissing: 'Pfad fehlt, z. B. „prozesse/urlaub“.',
    imagesOnly: 'Nur Bilder (PNG, JPEG, GIF, WebP) lassen sich hochladen.',
    discard: 'Ungespeicherte Änderungen verwerfen?',
    basedOn: (v: number) => `bearbeitet auf Basis von Version ${v}`,
    notSaved: 'noch nicht gespeichert',
    cancel: 'Abbrechen',
    save: 'Speichern',
    noTitle: 'Ohne Titel',
    title: 'Titel',
    path: 'Pfad',
    pathAria: 'Pfad (Ordner und Seitenname)',
    done: 'fertig',
    change: 'ändern',
    homePath: 'Startseite, bleibt unter „index“',
    fromTitleHint: 'Name im Pfad wieder aus dem Titel bilden',
    fromTitle: 'aus Titel',
    editorView: 'Editor-Ansicht',
    visual: 'Visuell',
    markdown: 'Markdown',
    alwaysMarkdown: 'Gespeichert wird immer Markdown; beide Ansichten zeigen dieselbe Seite.',
    propsSummary: 'Eigenschaften (YAML: documentType, tags, owner, validUntil …)',
    propsAria: 'Eigenschaften als YAML',
    uploadImageHint: 'Bild hochladen (auch per Einfügen oder Ziehen ins Textfeld)',
    image: 'Bild',
    mermaidSample: '```mermaid\nflowchart LR\n  A[Start] --> B[Ende]\n```',
    insertDiagram: 'Mermaid-Diagramm einfügen',
    diagram: 'Diagramm',
    linkTo: (q: string) => (q ? `Verweis auf Seite „${q}“` : 'Verweis auf Seite'),
    noMatch: 'Keine passende Seite',
    preview: 'Vorschau',
    linkHint:
      'für Verweis · Felder im Frontmatter sind die Standard-Attribute (documentType, tags, owner, validUntil …)',
    conflictTitle: 'Seite wurde inzwischen geändert',
    conflictText: (who: string, when: string, v: number, base: number) =>
      `${who} hat am ${when} Version ${v} gespeichert. Ihre Änderungen basieren auf Version ${base}. Nichts wurde überschrieben.`,
    showDiff: 'Unterschiede ansehen',
    version: (v: number) => `Version ${v}`,
    yourText: 'Ihr Text',
    yourTextCopy: 'Ihr Text (zum Kopieren)',
    copyYourText: 'Ihren Text kopieren',
    newPath: 'Neuer Pfad',
    createAsNew: 'Als neue Seite anlegen',
    copySuffix: '-kopie',
    saveAsNew: 'Als neue Seite speichern',
    loadTheirs: 'Deren Version laden',
    keepMineHint: 'Ihr Text bleibt im Editor; danach erneut speichern',
    keepMine: 'Ihre Version übernehmen und erneut speichern',
  },
  en: {
    untitled: 'Untitled',
    needsTitle: 'The page needs a title.',
    pathMissing: 'Path missing, e.g. "processes/vacation".',
    imagesOnly: 'Only images (PNG, JPEG, GIF, WebP) can be uploaded.',
    discard: 'Discard unsaved changes?',
    basedOn: (v: number) => `editing based on version ${v}`,
    notSaved: 'not saved yet',
    cancel: 'Cancel',
    save: 'Save',
    noTitle: 'Untitled',
    title: 'Title',
    path: 'Path',
    pathAria: 'Path (folder and page name)',
    done: 'done',
    change: 'change',
    homePath: 'Home page, stays at "index"',
    fromTitleHint: 'Take the name in the path from the title again',
    fromTitle: 'from title',
    editorView: 'Editor view',
    visual: 'Visual',
    markdown: 'Markdown',
    alwaysMarkdown: 'Pages are always saved as Markdown; both views show the same page.',
    propsSummary: 'Properties (YAML: documentType, tags, owner, validUntil …)',
    propsAria: 'Properties as YAML',
    uploadImageHint: 'Upload image (or paste or drag it into the text field)',
    image: 'Image',
    mermaidSample: '```mermaid\nflowchart LR\n  A[Start] --> B[End]\n```',
    insertDiagram: 'Insert Mermaid diagram',
    diagram: 'Diagram',
    linkTo: (q: string) => (q ? `Link to page "${q}"` : 'Link to page'),
    noMatch: 'No matching page',
    preview: 'Preview',
    linkHint: 'for a link · Frontmatter fields are the standard attributes (documentType, tags, owner, validUntil …)',
    conflictTitle: 'Page was changed in the meantime',
    conflictText: (who: string, when: string, v: number, base: number) =>
      `${who} saved version ${v} on ${when}. Your changes are based on version ${base}. Nothing was overwritten.`,
    showDiff: 'Show changes',
    version: (v: number) => `Version ${v}`,
    yourText: 'Your text',
    yourTextCopy: 'Your text (to copy)',
    copyYourText: 'Copy your text',
    newPath: 'New path',
    createAsNew: 'Create as new page',
    copySuffix: '-copy',
    saveAsNew: 'Save as new page',
    loadTheirs: 'Load their version',
    keepMineHint: 'Your text stays in the editor; then save again',
    keepMine: 'Keep your version and save again',
  },
});

const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** A freshly created page ("Neue Seite" in the tree) that nobody has named yet; its title depends on the UI language. */
const isUntitled = (p: WikiPage | null) =>
  Boolean(p && p.version === 1 && !p.content.trim() && /^(Unbenannt|Untitled)( \d+)?$/.test(p.title));

type EditorView = 'visual' | 'markdown';
const VIEW_KEY = 'kb.wiki.editor';
const storedView = (): EditorView =>
  typeof localStorage !== 'undefined' && localStorage.getItem(VIEW_KEY) === 'markdown' ? 'markdown' : 'visual';

/** Editor text → frontmatter YAML and body; text without frontmatter is all body. */
function splitText(text: string): { yaml: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  return m ? { yaml: m[1]!, body: m[2]! } : { yaml: '', body: text };
}
const joinText = (yaml: string, body: string) =>
  yaml.trim() ? `---\n${yaml.replace(/\s+$/, '')}\n---\n${body}` : body;

/** Text before the caret that starts a `[[` link, or null. */
function linkQueryAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /\[\[([^\]\n]*)$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[0].length, query: m[1] ?? '' } : null;
}

/**
 * Wiki editor (S06): Markdown with YAML frontmatter on the left, live preview on the right. Saves with
 * `If-Match`; a 412 opens the conflict dialog instead of overwriting (FR-WIK-09).
 */
export function PageEditor({
  spaceId,
  page,
  pages,
  initialPath,
  onSaved,
  onCancel,
}: {
  spaceId: string;
  /** The page being edited; `null` creates a new page. */
  page: WikiPage | null;
  pages: WikiPageSummary[];
  initialPath?: string;
  onSaved: (path: string) => void;
  onCancel: () => void;
}) {
  const t = useT(M);
  const qc = useQueryClient();
  // The title is its own field (like Notion); the text holds further properties as frontmatter and the body.
  const original = useMemo(() => (page ? toBodyText(page.attributes, page.content) : ''), [page]);
  const originalTitle = page?.title ?? (initialPath && !initialPath.endsWith('/') ? nameOf(initialPath) : '');
  const [title, setTitle] = useState(originalTitle);
  const [text, setText] = useState(original);
  // Latest text for callbacks the visual editor keeps from its first render.
  const textRef = useRef(text);
  textRef.current = text;
  const startPath = page?.path ?? (initialPath && !initialPath.endsWith('/') ? initialPath : '');
  const [path, setPath] = useState(startPath);
  // The name in the path follows the title while it did so before (`urlaub` for "Urlaub"), as file names do in
  // Obsidian. Editing the path by hand stops that; the start page always stays `index`.
  const [follow, setFollow] = useState(
    page ? page.path !== WIKI_HOME_PATH && nameOf(page.path) === wikiSlug(page.title) : !startPath,
  );
  const [editPath, setEditPath] = useState(false);
  const folder = page
    ? folderOf(page.path)
    : initialPath?.endsWith('/')
      ? initialPath.replace(/\/+$/, '')
      : folderOf(initialPath ?? '');
  const effectivePath = follow
    ? folder
      ? `${folder}/${wikiSlug(title || t.untitled)}`
      : wikiSlug(title || t.untitled)
    : path;
  const titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!page || isUntitled(page)) {
      titleRef.current?.focus();
      titleRef.current?.select();
    }
  }, [page]);
  const [base, setBase] = useState<{ etag: string; version: number } | null>(
    page ? { etag: page.etag, version: page.version } : null,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [conflict, setConflict] = useState<WikiPage | null>(null);
  const [picker, setPicker] = useState<{ start: number; query: string } | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [view, setView] = useState<EditorView>(storedView);
  const switchView = (v: EditorView) => {
    setView(v);
    localStorage.setItem(VIEW_KEY, v);
  };
  const parts = splitText(text);
  const dirty = text !== original || title !== originalTitle || effectivePath !== startPath;
  /** The whole page as editor text (title in the frontmatter), for the conflict dialog. */
  const fullText = () => {
    try {
      const b = fromBodyText(text);
      return toEditorText(title, b.attributes, b.content);
    } catch {
      return text;
    }
  };

  // Leaving the page or reloading asks first (lib/unsaved.tsx); saving and cancelling release the guard.
  const { release } = useUnsaved(dirty);

  const preview = useMemo(() => {
    try {
      const b = fromBodyText(text);
      return { ok: true as const, ...b, title: title.trim() || b.title || t.untitled };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  }, [text, title, t]);
  const linkCtx = useMemo(() => wikiLinkContext(spaceId, pages), [spaceId, pages]);

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['wiki-pages', spaceId] });
    await qc.invalidateQueries({ queryKey: ['wiki-page', spaceId] });
  };

  const save = async () => {
    setError(null);
    let parsed;
    try {
      parsed = fromBodyText(text);
    } catch (e) {
      setError(e);
      return;
    }
    const finalTitle = title.trim() || parsed.title;
    if (!finalTitle) {
      setError(new Error(t.needsTitle));
      titleRef.current?.focus();
      return;
    }
    parsed = { ...parsed, title: finalTitle };
    const cleanPath = effectivePath.trim().replace(/^\/+|\/+$/g, '');
    if (!cleanPath) {
      setError(new Error(t.pathMissing));
      return;
    }
    const body = { path: cleanPath, title: parsed.title, content: parsed.content, attributes: parsed.attributes };
    setSaving(true);
    try {
      let saved: WikiPage;
      if (page && base) {
        saved = (await apiWithEtag<WikiPage>(`/api/wiki/pages/${page.id}`, { method: 'PUT', body, ifMatch: base.etag }))
          .data;
      } else {
        saved = await api<WikiPage>(`/api/wiki/spaces/${spaceId}/pages`, { method: 'POST', body });
      }
      release();
      await refresh();
      onSaved(saved.path);
    } catch (e) {
      if (e instanceof ApiError && e.status === 412 && page) {
        try {
          setConflict((await apiWithEtag<WikiPage>(`/api/wiki/pages/${page.id}`)).data);
        } catch (e2) {
          setError(e2);
        }
      } else setError(e);
    } finally {
      setSaving(false);
    }
  };

  const onTextChange = (value: string, caret: number) => {
    setText(value);
    setPicker(linkQueryAt(value, caret));
  };

  const pickerHits = picker
    ? pages.filter((p) => `${p.title} ${p.path}`.toLowerCase().includes(picker.query.toLowerCase())).slice(0, 8)
    : [];

  const insertLink = (title: string) => {
    const ta = taRef.current;
    if (!picker || !ta) return;
    const caret = ta.selectionStart;
    const after = text.slice(caret).replace(/^[^\]\n]*\]\]/, '');
    const next = `${text.slice(0, picker.start)}[[${title}]]${after}`;
    setText(next);
    setPicker(null);
    const pos = picker.start + title.length + 4;
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(pos, pos);
    });
  };

  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  /** Inserts a snippet at the textarea's cursor (Markdown mode). */
  const insertAtCursor = (snippet: string) => {
    const ta = taRef.current;
    const cur = textRef.current;
    const at = ta ? ta.selectionStart : cur.length;
    const before = cur.slice(0, at);
    const pad = before && !before.endsWith('\n') ? '\n' : '';
    const next = `${before}${pad}${snippet}\n${cur.slice(at)}`;
    setText(next);
    const pos = at + pad.length + snippet.length + 1;
    requestAnimationFrame(() => {
      ta?.focus();
      ta?.setSelectionRange(pos, pos);
    });
  };
  /** Uploads images and inserts them as Markdown at the cursor. */
  const uploadImages = async (files: File[]) => {
    const images = files.filter(isWikiImage);
    if (files.length && !images.length) {
      setError(new Error(t.imagesOnly));
      return;
    }
    setUploading(true);
    try {
      for (const f of images) insertAtCursor(imageMarkdown(await uploadWikiImage(spaceId, f)));
    } catch (e) {
      setError(e);
    } finally {
      setUploading(false);
    }
  };

  const cancel = () => {
    if (dirty && !window.confirm(t.discard)) return;
    release();
    onCancel();
  };

  return (
    <div>
      <div className="row" style={{ marginBottom: 6 }}>
        {base ? (
          <span className="muted small">{t.basedOn(base.version)}</span>
        ) : (
          <span className="muted small">{t.notSaved}</span>
        )}
        <span style={{ flex: 1 }} />
        <button type="button" className="btn" onClick={cancel}>
          <X className="i" />
          {t.cancel}
        </button>
        <button type="button" className="btn pri" onClick={save} disabled={saving}>
          {saving ? <span className="spinner" /> : <Save className="i" />}
          {t.save}
        </button>
      </div>
      {error ? <ErrorBox error={error} /> : null}
      <input
        ref={titleRef}
        className="title-input"
        value={title}
        placeholder={t.noTitle}
        maxLength={500}
        aria-label={t.title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 's') {
            e.preventDefault();
            void save();
          }
        }}
      />
      <div className="row small" style={{ gap: 6, margin: '2px 0 10px' }}>
        <span className="muted">{t.path}</span>
        {editPath ? (
          <input
            className="input mono"
            style={{ flex: 1, maxWidth: 520 }}
            value={effectivePath}
            onChange={(e) => {
              setFollow(false);
              setPath(e.target.value);
            }}
            maxLength={500}
            aria-label={t.pathAria}
            autoFocus
          />
        ) : (
          <code className="muted">{effectivePath}</code>
        )}
        {page?.path !== WIKI_HOME_PATH ? (
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => {
              if (!editPath) setPath(effectivePath);
              setEditPath((v) => !v);
            }}
          >
            {editPath ? t.done : t.change}
          </button>
        ) : (
          <span className="muted">{t.homePath}</span>
        )}
        {!follow && page?.path !== WIKI_HOME_PATH ? (
          <button
            type="button"
            className="btn sm ghost"
            title={t.fromTitleHint}
            onClick={() => {
              setFollow(true);
              setEditPath(false);
            }}
          >
            {t.fromTitle}
          </button>
        ) : null}
      </div>
      <div className="row" style={{ gap: 6, marginBottom: 8 }}>
        <div className="seg" role="tablist" aria-label={t.editorView}>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'visual'}
            className={view === 'visual' ? 'on' : ''}
            onClick={() => switchView('visual')}
          >
            <Eye className="i" />
            {t.visual}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'markdown'}
            className={view === 'markdown' ? 'on' : ''}
            onClick={() => switchView('markdown')}
          >
            <Code2 className="i" />
            {t.markdown}
          </button>
        </div>
        <span className="small muted">{t.alwaysMarkdown}</span>
      </div>
      {view === 'visual' ? (
        <div className="wysiwyg-page">
          <details className="wysiwyg-props" open={Boolean(parts.yaml.trim()) && parts.yaml.split('\n').length <= 8}>
            <summary className="small muted">{t.propsSummary}</summary>
            <textarea
              className="md-src"
              style={{ minHeight: 90 }}
              value={parts.yaml}
              spellCheck={false}
              aria-label={t.propsAria}
              onChange={(e) => setText(joinText(e.target.value, parts.body))}
            />
            {!preview.ok ? <div className="notice warn small">{preview.error}</div> : null}
          </details>
          <WikiWysiwyg
            spaceId={spaceId}
            value={parts.body}
            pages={pages}
            onChange={(md) => setText(joinText(splitText(textRef.current).yaml, md))}
            onSave={() => void save()}
          />
        </div>
      ) : (
        <div className="grid2">
          <div style={{ position: 'relative' }}>
            <div className="row small" style={{ gap: 4 }}>
              <span className="muted">{t.markdown}</span>
              <span style={{ flex: 1 }} />
              <button
                type="button"
                className="btn sm"
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                title={t.uploadImageHint}
              >
                {uploading ? <span className="spinner" /> : <ImagePlus className="i" />}
                {t.image}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept={WIKI_IMAGE_ACCEPT}
                multiple
                hidden
                onChange={(e) => {
                  void uploadImages([...(e.target.files ?? [])]);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="btn sm"
                onClick={() => insertAtCursor(t.mermaidSample)}
                title={t.insertDiagram}
              >
                <Workflow className="i" />
                {t.diagram}
              </button>
            </div>
            <textarea
              ref={taRef}
              className="md-src"
              style={{ minHeight: 420 }}
              value={text}
              spellCheck={false}
              onChange={(e) => onTextChange(e.target.value, e.target.selectionStart)}
              onPaste={(e) => {
                const files = [...e.clipboardData.files].filter(isWikiImage);
                if (!files.length) return;
                e.preventDefault();
                void uploadImages(files);
              }}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes('Files')) e.preventDefault();
              }}
              onDrop={(e) => {
                if (!e.dataTransfer.files.length) return;
                e.preventDefault();
                void uploadImages([...e.dataTransfer.files]);
              }}
              onKeyUp={(e) => setPicker(linkQueryAt(e.currentTarget.value, e.currentTarget.selectionStart))}
              onClick={(e) => setPicker(linkQueryAt(e.currentTarget.value, e.currentTarget.selectionStart))}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setPicker(null);
                if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                  e.preventDefault();
                  void save();
                }
              }}
            />
            {picker ? (
              <div className="menu" style={{ left: 12, top: 40, maxHeight: 260, overflow: 'auto' }}>
                <div className="small muted" style={{ padding: '2px 8px 4px' }}>
                  {t.linkTo(picker.query)}
                </div>
                {pickerHits.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => insertLink(p.title)}
                  >
                    {p.title}
                    <span className="small muted mono" style={{ marginLeft: 'auto' }}>
                      {p.path}
                    </span>
                  </button>
                ))}
                {!pickerHits.length ? (
                  <div className="small muted" style={{ padding: '4px 8px' }}>
                    {t.noMatch}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          <div>
            <div className="small muted">{t.preview}</div>
            <div className="card" style={{ minHeight: 420 }}>
              {preview.ok ? (
                <>
                  <h4 className="title" style={{ marginBottom: 8 }}>
                    {preview.title}
                  </h4>
                  <Markdown text={preview.content} wiki={linkCtx} className="prose-kb wiki-read" />
                </>
              ) : (
                <div className="notice warn">{preview.error}</div>
              )}
            </div>
            <div className="row small" style={{ marginTop: 8 }}>
              <span className="muted">
                <code>[[</code> {t.linkHint}
              </span>
            </div>
          </div>
        </div>
      )}
      {conflict && page ? (
        <ConflictDialog
          spaceId={spaceId}
          server={conflict}
          mine={fullText()}
          myPath={effectivePath}
          baseVersion={base?.version ?? page.version}
          onClose={() => setConflict(null)}
          onKeepMine={() => {
            setBase({ etag: conflict.etag, version: conflict.version });
            setConflict(null);
          }}
          onLoadTheirs={() => {
            setText(toBodyText(conflict.attributes, conflict.content));
            setTitle(conflict.title);
            setFollow(false);
            setPath(conflict.path);
            setBase({ etag: conflict.etag, version: conflict.version });
            setConflict(null);
          }}
          onSavedAsNew={async (newPath) => {
            release();
            await refresh();
            onSaved(newPath);
          }}
        />
      ) : null}
    </div>
  );
}

/** S06.4: someone else saved in between; never overwrite silently. */
function ConflictDialog({
  spaceId,
  server,
  mine,
  myPath,
  baseVersion,
  onClose,
  onKeepMine,
  onLoadTheirs,
  onSavedAsNew,
}: {
  spaceId: string;
  server: WikiPage;
  mine: string;
  myPath: string;
  baseVersion: number;
  onClose: () => void;
  onKeepMine: () => void;
  onLoadTheirs: () => void;
  onSavedAsNew: (path: string) => Promise<void>;
}) {
  const t = useT(M);
  const theirs = toEditorText(server.title, server.attributes, server.content);
  const diff = useMemo(() => diffLines(theirs, mine), [theirs, mine]);
  const [showDiff, setShowDiff] = useState(true);
  const [copyPath, setCopyPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const saveAsNew = async () => {
    if (!copyPath) return;
    setBusy(true);
    setError(null);
    try {
      const parsed = fromEditorText(mine);
      const p = await api<WikiPage>(`/api/wiki/spaces/${spaceId}/pages`, {
        method: 'POST',
        body: { path: copyPath.trim(), title: parsed.title, content: parsed.content, attributes: parsed.attributes },
      });
      await onSavedAsNew(p.path);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t.conflictTitle} onClose={onClose} size="xwide">
      <p className="small" style={{ marginTop: 0 }}>
        {t.conflictText(server.updatedBy, fmtDateTime(server.updatedAt), server.version, baseVersion)}
      </p>
      <div className="row" style={{ marginBottom: 8 }}>
        <button type="button" className={`btn ${showDiff ? 'pri' : ''}`} onClick={() => setShowDiff((s) => !s)}>
          <GitCompare className="i" />
          {t.showDiff}
        </button>
        <span className="small muted">
          <span className="diff">
            <span className="del">− {t.version(server.version)}</span> <span className="add">+ {t.yourText}</span>
          </span>
        </span>
      </div>
      {showDiff ? <DiffView lines={diff} maxHeight={260} /> : null}
      <div className="row" style={{ marginTop: 10, marginBottom: 4 }}>
        <span className="small muted">{t.yourTextCopy}</span>
        <span style={{ flex: 1 }} />
        <CopyButton text={mine} label={t.copyYourText} />
      </div>
      <textarea className="md-src" readOnly value={mine} style={{ minHeight: 140 }} />
      {copyPath !== null ? (
        <div className="row" style={{ marginTop: 10 }}>
          <span className="small muted">{t.newPath}</span>
          <input className="input mono wide" value={copyPath} onChange={(e) => setCopyPath(e.target.value)} />
          <button type="button" className="btn pri" disabled={busy || !copyPath.trim()} onClick={saveAsNew}>
            {busy ? <span className="spinner" /> : null}
            {t.createAsNew}
          </button>
        </div>
      ) : null}
      {error ? <ErrorBox error={error} /> : null}
      <div className="modal-foot">
        <button
          type="button"
          className="btn"
          onClick={() => setCopyPath(`${myPath.trim().replace(/\/+$/, '')}${t.copySuffix}`)}
        >
          <FilePlus className="i" />
          {t.saveAsNew}
        </button>
        <button type="button" className="btn" onClick={onLoadTheirs}>
          {t.loadTheirs}
        </button>
        <button type="button" className="btn pri" onClick={onKeepMine} title={t.keepMineHint}>
          {t.keepMine}
        </button>
      </div>
    </Modal>
  );
}
