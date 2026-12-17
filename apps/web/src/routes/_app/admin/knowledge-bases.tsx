import { Link, createFileRoute } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Database, Folder, Pencil, Plus, Trash2 } from 'lucide-react';
import { isEmptyKb, type KbFolder, type KnowledgeBase, type KnowledgeBaseInput } from '@yacrag/shared';
import { ConfirmDialog, Empty, ErrorBox, Loading, Modal, PageHead, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { useConnectors } from '@/lib/admin-connectors';
import { api } from '@/lib/api';
import { SourceColorField } from '@/components/admin/source-color';
import { AccentField } from '@/components/kb-branding';
import { sameValues, useGuardedClose } from '@/lib/unsaved';
import { DocumentsCard } from '@/components/admin/source-documents';
import { DOCUMENT_ACCEPT, UploadBar } from '@/components/upload-bar';
import { colorStyle } from '@/lib/color';
import { defineMessages, useT } from '@/lib/i18n';
import { qk, useKbs, useMe, useSettings, useSpaces } from '@/lib/queries';
import { useWorkspace } from '@/lib/workspace';
import { Checkbox } from '@/components/shadcn/checkbox';

export const Route = createFileRoute('/_app/admin/knowledge-bases')({
  component: KnowledgeBasesPage,
});

const M = defineMessages({
  de: {
    title: 'Wissensbasen',
    intro:
      'Eine Wissensbasis fasst Quellen und Wiki-Bereiche eines Workspaces unter einem Namen zusammen. Im Chat lässt sich jede Wissensbasis mit einem Klick an- und abschalten. Sind alle an, sucht der Chat im ganzen Workspace.',
    create: 'Neue Wissensbasis',
    empty: 'Noch keine Wissensbasen in diesem Workspace.',
    pickWorkspace: 'Oben einen Workspace wählen, um seine Wissensbasen zu sehen.',
    name: 'Name',
    workspace: 'Workspace',
    contents: 'Inhalt',
    sources: 'Quellen',
    wikiSpaces: 'Wiki-Bereiche',
    noSources: 'Keine Quellen in diesem Workspace',
    noSpaces: 'Keine Wiki-Bereiche in diesem Workspace',
    needsContent:
      'Ohne Quelle, Ordner oder Wiki-Bereich lässt sich die Wissensbasis speichern, ist im Chat aber erst auswählbar, wenn sie Inhalte hat.',
    emptyKb: 'leer',
    emptyKbHint: 'Im Chat nicht auswählbar, bis sie Quellen, Ordner oder Wiki-Bereiche hat',
    standard: 'Standard',
    colorHelp: 'Hintergrund des Chips im Chat und in dieser Liste. Die Schrift wird automatisch hell oder dunkel.',
    look: 'Titel und Primärfarbe',
    lookHelp:
      'Gelten, solange diese Wissensbasis im Chat als einzige gewählt ist. Die Standard-Wissensbasis gibt sie dem ganzen Workspace, solange keine andere gewählt ist.',
    titleLabel: 'Titel oben links',
    titlePlaceholder: 'leer = yacRag',
    light: 'Hell',
    dark: 'Dunkel',
    analytics: 'Analytics für diese Wissensbasis',
    analyticsHint:
      'Fragen, bei denen diese Wissensbasis im Chat gewählt ist, erscheinen ohne Namen unter Analytics, ab dem Einschalten.',
    analyticsDefault: 'Die Standard-Wissensbasis folgt dem Analytics-Schalter des Workspace (Workspaces).',
    analyticsOff: 'Analytics ist zentral ausgeschaltet (Einstellungen).',
    everything: 'Automatisch alles aus diesem Workspace',
    everythingHint:
      'Die Standard-Wissensbasis enthält immer alle Quellen, das Wiki und hochgeladene Dateien dieses Workspace, auch später hinzugefügte. Nur der Name lässt sich ändern.',
    folders: 'Ordner wählen',
    noFolders: 'Keine Ordner im Index dieser Quelle (noch nicht synchronisiert oder alles im Hauptordner).',
    folderHint:
      'Ein Ordner umfasst alle Unterordner. Die Liste stammt aus dem Index; neue Ordner erscheinen nach dem nächsten Sync.',
    docs: (n: number) => `${n} Dok.`,
    chosenFolders: (n: number) => `${n} ${n === 1 ? 'Ordner' : 'Ordner'}`,
    editTitle: 'Wissensbasis bearbeiten',
    createTitle: 'Neue Wissensbasis',
    cancel: 'Abbrechen',
    save: 'Speichern',
    saved: 'Wissensbasis gespeichert',
    edit: 'Bearbeiten',
    delete: 'Löschen',
    deleteTitle: 'Wissensbasis löschen?',
    deleteText: (name: string) => `„${name}“ wird gelöscht. Quellen und Wiki-Bereiche bleiben erhalten.`,
    deleted: 'Wissensbasis gelöscht',
    show: 'Inhalt anzeigen',
    hide: 'Inhalt ausblenden',
    contentOf: (name: string) => `Inhalt von „${name}“`,
    uploadDocs: 'Dokumente hochladen',
    uploadHintDefault:
      'PDF, Word, Excel, PowerPoint, Text, Markdown, CSV, HTML bis 25 MB. Landen in der Quelle „Uploads“ des Workspace.',
    uploadHint: (folder: string) =>
      `PDF, Word, Excel, PowerPoint, Text, Markdown, CSV, HTML bis 25 MB. Landen in der Quelle „Uploads“ im Ordner „${folder}“, der zu dieser Wissensbasis gehört.`,
    nothingYet:
      'Noch keine Inhalte: Dokumente hochladen, eine neue Quelle anlegen oder über den Stift Quellen, Ordner und Wiki-Bereiche zuordnen.',
    newSource: 'Quelle anlegen',
    newSourceHint: 'Neue Quelle (z. B. Webseite) direkt in dieser Wissensbasis anlegen',
    builtinSources: 'Wiki, Push-API und Uploads dieses Workspace',
    count: (s: number, f: number, w: number) =>
      [
        s ? `${s} ${s === 1 ? 'Quelle' : 'Quellen'}` : '',
        f ? `${f} Ordner` : '',
        w ? `${w} Wiki-${w === 1 ? 'Bereich' : 'Bereiche'}` : '',
      ]
        .filter(Boolean)
        .join(', '),
  },
  en: {
    title: 'Knowledge bases',
    intro:
      'A knowledge base groups sources and wiki spaces of a workspace under one name. In the chat each knowledge base can be switched on and off with one click. With all of them on, the chat searches the whole workspace.',
    create: 'New knowledge base',
    empty: 'No knowledge bases in this workspace yet.',
    pickWorkspace: 'Choose a workspace at the top to see its knowledge bases.',
    name: 'Name',
    workspace: 'Workspace',
    contents: 'Contents',
    sources: 'Sources',
    wikiSpaces: 'Wiki spaces',
    noSources: 'No sources in this workspace',
    noSpaces: 'No wiki spaces in this workspace',
    needsContent:
      'Without a source, folder or wiki space the knowledge base can be saved, but the chat offers it only once it has contents.',
    emptyKb: 'empty',
    emptyKbHint: 'Not offered in the chat until it has sources, folders or wiki spaces',
    standard: 'Standard',
    colorHelp: 'Background of the chip in the chat and in this list. The text turns light or dark automatically.',
    look: 'Title and primary colour',
    lookHelp:
      'Apply while this knowledge base is the only one chosen in the chat. The standard knowledge base gives them to the whole workspace while no other one is chosen.',
    titleLabel: 'Title top left',
    titlePlaceholder: 'empty = yacRag',
    light: 'Light',
    dark: 'Dark',
    analytics: 'Analytics for this knowledge base',
    analyticsHint:
      'Questions asked with this knowledge base chosen in the chat appear under Analytics without names, from the moment it is switched on.',
    analyticsDefault: 'The standard knowledge base follows the analytics switch of its workspace (Workspaces).',
    analyticsOff: 'Analytics is switched off for the instance (settings).',
    everything: 'Automatically everything in this workspace',
    everythingHint:
      'The standard knowledge base always holds every source, the wiki and the uploaded files of this workspace, also ones added later. Only its name can be changed.',
    folders: 'Choose folders',
    noFolders: 'No folders in the index of this source (not synced yet, or everything at the top level).',
    folderHint:
      'A folder includes all its subfolders. The list comes from the index; new folders appear after the next sync.',
    docs: (n: number) => `${n} docs`,
    chosenFolders: (n: number) => `${n} ${n === 1 ? 'folder' : 'folders'}`,
    editTitle: 'Edit knowledge base',
    createTitle: 'New knowledge base',
    cancel: 'Cancel',
    save: 'Save',
    saved: 'Knowledge base saved',
    edit: 'Edit',
    delete: 'Delete',
    deleteTitle: 'Delete knowledge base?',
    deleteText: (name: string) => `"${name}" will be deleted. Its sources and wiki spaces stay.`,
    deleted: 'Knowledge base deleted',
    show: 'Show contents',
    hide: 'Hide contents',
    contentOf: (name: string) => `Contents of "${name}"`,
    uploadDocs: 'Upload documents',
    uploadHintDefault:
      'PDF, Word, Excel, PowerPoint, text, Markdown, CSV, HTML up to 25 MB. They go to the workspace source “Uploads”.',
    uploadHint: (folder: string) =>
      `PDF, Word, Excel, PowerPoint, text, Markdown, CSV, HTML up to 25 MB. They go to the source “Uploads”, folder “${folder}”, which belongs to this knowledge base.`,
    nothingYet:
      'No contents yet: upload documents, add a new source, or add sources, folders and wiki spaces with the pencil.',
    newSource: 'Add source',
    newSourceHint: 'Add a new source (e.g. a website) straight into this knowledge base',
    builtinSources: 'Wiki, push API and uploads of this workspace',
    count: (s: number, f: number, w: number) =>
      [
        s ? `${s} ${s === 1 ? 'source' : 'sources'}` : '',
        f ? `${f} ${f === 1 ? 'folder' : 'folders'}` : '',
        w ? `${w} wiki ${w === 1 ? 'space' : 'spaces'}` : '',
      ]
        .filter(Boolean)
        .join(', '),
  },
});

const toggle = (xs: string[], x: string) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

/** Knowledge bases of the workspace chosen at the top; workspace admins create, change and delete them. */
function KnowledgeBasesPage() {
  const t = useT(M);
  const me = useMe();
  const access = accessOf(me);
  const qc = useQueryClient();
  const toast = useToast();
  const { workspaceId } = useWorkspace();
  const kbs = useKbs(workspaceId);
  const [editing, setEditing] = useState<KnowledgeBase | 'new' | null>(null);
  const [deleting, setDeleting] = useState<KnowledgeBase | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const canEdit = Boolean(workspaceId && access.isWorkspaceAdmin(workspaceId));

  return (
    <div className="content">
      <PageHead title={t.title}>
        {canEdit ? (
          <button type="button" className="btn pri" onClick={() => setEditing('new')}>
            <Plus className="i" />
            {t.create}
          </button>
        ) : null}
      </PageHead>
      <p className="small muted" style={{ marginTop: 0 }}>
        {t.intro}
      </p>
      {!workspaceId ? <div className="notice warn small">{t.pickWorkspace}</div> : null}
      {workspaceId && kbs.isPending ? <Loading /> : null}
      {kbs.error ? <ErrorBox error={kbs.error} /> : null}
      {workspaceId && kbs.data && !kbs.data.length ? <Empty>{t.empty}</Empty> : null}
      {workspaceId && kbs.data?.length ? (
        <table className="t">
          <thead>
            <tr>
              <th>{t.name}</th>
              <th>{t.contents}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {kbs.data.map((k) => (
              <tr key={k.id} className={shown === k.id ? 'on' : undefined}>
                <td>
                  <button
                    type="button"
                    className="ib"
                    title={shown === k.id ? t.hide : t.show}
                    aria-label={shown === k.id ? t.hide : t.show}
                    aria-expanded={shown === k.id}
                    onClick={() => setShown(shown === k.id ? null : k.id)}
                    style={{ marginRight: 4 }}
                  >
                    {shown === k.id ? <ChevronDown className="i" /> : <ChevronRight className="i" />}
                  </button>
                  {k.color ? (
                    <span className="srcbadge colored" style={{ ...colorStyle(k.color), marginTop: 0 }}>
                      {k.name}
                    </span>
                  ) : (
                    k.name
                  )}
                  {k.isDefault ? (
                    <span className="st info" style={{ marginLeft: 8 }}>
                      {t.standard}
                    </span>
                  ) : null}
                  {isEmptyKb(k) ? (
                    <span className="st warn" style={{ marginLeft: 8 }} title={t.emptyKbHint}>
                      {t.emptyKb}
                    </span>
                  ) : null}
                </td>
                <td className="small muted">
                  {k.isDefault ? t.everything : t.count(k.sourceIds.length, k.folders.length, k.wikiSpaceIds.length)}
                </td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {canEdit ? (
                    <>
                      <button
                        type="button"
                        className="ib"
                        title={t.edit}
                        aria-label={t.edit}
                        onClick={() => setEditing(k)}
                      >
                        <Pencil className="i" />
                      </button>
                      {k.isDefault ? null : (
                        <button
                          type="button"
                          className="ib"
                          title={t.delete}
                          aria-label={t.delete}
                          onClick={() => setDeleting(k)}
                        >
                          <Trash2 className="i" />
                        </button>
                      )}
                    </>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {workspaceId && shown && kbs.data?.some((k) => k.id === shown) ? (
        <KbContents kb={kbs.data.find((k) => k.id === shown)!} workspaceId={workspaceId} canEdit={canEdit} />
      ) : null}
      {editing && workspaceId ? (
        <KbForm kb={editing === 'new' ? null : editing} workspaceId={workspaceId} onClose={() => setEditing(null)} />
      ) : null}
      {deleting ? (
        <ConfirmDialog
          title={t.deleteTitle}
          text={t.deleteText(deleting.name)}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await api(`/api/admin/kbs/${deleting.id}`, { method: 'DELETE' });
            await qc.invalidateQueries({ queryKey: qk.kbs });
            toast.ok(t.deleted);
          }}
        />
      ) : null}
    </div>
  );
}

/** Folder of the source „Uploads“ that uploads from a knowledge base go to: its name, without slashes. */
const kbUploadFolder = (name: string) => name.replace(/[/\\]+/g, '-').trim() || 'Wissensbasis';

/**
 * What a knowledge base holds: its sources, folders and wiki spaces, then every document the chat searches in it.
 * Admins upload here: into the source „Uploads“, for any other than the standard one into a folder of the
 * knowledge base, which the first upload adds to it.
 */
function KbContents({ kb, workspaceId, canEdit }: { kb: KnowledgeBase; workspaceId: string; canEdit: boolean }) {
  const t = useT(M);
  const qc = useQueryClient();
  const uploadId = `upload-${workspaceId}`;
  const ownFolder = kb.folders.find((f) => f.sourceId === uploadId)?.path;
  const folder = kb.isDefault ? undefined : (ownFolder ?? kbUploadFolder(kb.name));
  const prepare =
    kb.isDefault || ownFolder || kb.sourceIds.includes(uploadId)
      ? undefined
      : async () => {
          const body: KnowledgeBaseInput = {
            workspaceId,
            name: kb.name,
            sourceIds: kb.sourceIds,
            wikiSpaceIds: kb.wikiSpaceIds,
            folders: [...kb.folders, { sourceId: uploadId, path: folder! }],
            color: kb.color,
            analytics: kb.analytics,
            title: kb.title,
            accentLight: kb.accentLight,
            accentDark: kb.accentDark,
          };
          await api(`/api/admin/kbs/${kb.id}`, { method: 'PUT', body });
          await qc.invalidateQueries({ queryKey: qk.kbs });
        };
  const connectors = useConnectors();
  const spaces = useSpaces();
  const names = new Map((connectors.data ?? []).map((c) => [c.id, c.name]));
  const spaceNames = new Map((spaces.data ?? []).map((s) => [s.id, s.name]));
  const sources = kb.isDefault
    ? (connectors.data ?? [])
        .filter((c) => c.workspaceIds.includes(workspaceId) && !['wiki', 'api', 'upload'].includes(c.type))
        .map((c) => c.id)
    : kb.sourceIds;
  return (
    <>
      <div className="card" style={{ marginTop: 12 }}>
        <h5>{t.contentOf(kb.name)}</h5>
        {sources.length ? (
          <div className="small" style={{ marginBottom: 6 }}>
            <Database className="i" /> {t.sources}:{' '}
            {sources.map((id, i) => (
              <span key={id}>
                {i ? ', ' : ''}
                <Link to="/admin/sources/$id" params={{ id }}>
                  {names.get(id) ?? id}
                </Link>
              </span>
            ))}
            {kb.isDefault ? <span className="muted"> · {t.builtinSources}</span> : null}
          </div>
        ) : null}
        {kb.folders.length ? (
          <div className="small" style={{ marginBottom: 6 }}>
            <Folder className="i" />{' '}
            {kb.folders.map((f) => `${names.get(f.sourceId) ?? f.sourceId}: ${f.path}`).join(', ')}
          </div>
        ) : null}
        {kb.wikiSpaceIds.length ? (
          <div className="small">
            <BookOpen className="i" /> {t.wikiSpaces}:{' '}
            {kb.wikiSpaceIds.map((id) => spaceNames.get(id) ?? id).join(', ')}
          </div>
        ) : null}
        {isEmptyKb(kb) ? (
          <div className="small muted" style={{ marginBottom: 6 }}>
            {t.nothingYet}
          </div>
        ) : null}
        {canEdit ? (
          <div style={{ marginTop: 10 }}>
            <UploadBar
              workspaceId={workspaceId}
              accept={DOCUMENT_ACCEPT}
              label={t.uploadDocs}
              hint={folder ? t.uploadHint(folder) : t.uploadHintDefault}
              folder={folder}
              prepare={prepare}
            />
            {kb.isDefault ? null : (
              <Link
                to="/admin/sources/new"
                search={{ kb: kb.id }}
                className="btn"
                style={{ marginTop: 8 }}
                title={t.newSourceHint}
              >
                <Plus className="i" />
                {t.newSource}
              </Link>
            )}
          </div>
        ) : null}
      </div>
      <DocumentsCard key={kb.id} filter={{ kbId: kb.id }} sourceNames={names} />
    </>
  );
}

function KbForm({ kb, workspaceId, onClose }: { kb: KnowledgeBase | null; workspaceId: string; onClose: () => void }) {
  const t = useT(M);
  const qc = useQueryClient();
  const toast = useToast();
  const connectors = useConnectors();
  const spaces = useSpaces();
  const [name, setName] = useState(kb?.name ?? '');
  const [sourceIds, setSourceIds] = useState<string[]>(kb?.sourceIds ?? []);
  const [wikiSpaceIds, setWikiSpaceIds] = useState<string[]>(kb?.wikiSpaceIds ?? []);
  const [folders, setFolders] = useState<KbFolder[]>(kb?.folders ?? []);
  const [color, setColor] = useState<string | null>(kb?.color ?? null);
  const [title, setTitle] = useState(kb?.title ?? '');
  const [accentLight, setAccentLight] = useState<string | null>(kb?.accentLight ?? null);
  const [accentDark, setAccentDark] = useState<string | null>(kb?.accentDark ?? null);
  const [analytics, setAnalytics] = useState(Boolean(kb?.analytics));
  const settings = useSettings();
  const analyticsOn = Boolean(settings.data?.analyticsEnabled);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const dirty = !sameValues(
    { name, sourceIds, wikiSpaceIds, folders, color, title, accentLight, accentDark, analytics },
    {
      name: kb?.name ?? '',
      sourceIds: kb?.sourceIds ?? [],
      wikiSpaceIds: kb?.wikiSpaceIds ?? [],
      folders: kb?.folders ?? [],
      color: kb?.color ?? null,
      title: kb?.title ?? '',
      accentLight: kb?.accentLight ?? null,
      accentDark: kb?.accentDark ?? null,
      analytics: Boolean(kb?.analytics),
    },
  );
  const guard = useGuardedClose(dirty);

  // The built-in wiki comes in by space; every other source of the workspace can be chosen.
  const sources = (connectors.data ?? []).filter((c) => c.type !== 'wiki' && c.workspaceIds.includes(workspaceId));
  const wsSpaces = (spaces.data ?? []).filter((s) => s.workspaceId === workspaceId);
  const isDefault = Boolean(kb?.isDefault);
  const empty = !isDefault && !sourceIds.length && !wikiSpaceIds.length && !folders.length;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    // A whole source makes its folders redundant.
    const body: KnowledgeBaseInput = {
      workspaceId,
      name: name.trim(),
      sourceIds,
      wikiSpaceIds,
      folders: folders.filter((f) => !sourceIds.includes(f.sourceId)),
      color,
      analytics,
      title: title.trim() || null,
      accentLight,
      accentDark,
    };
    try {
      await api(kb ? `/api/admin/kbs/${kb.id}` : '/api/admin/kbs', { method: kb ? 'PUT' : 'POST', body });
      guard.release();
      await qc.invalidateQueries({ queryKey: qk.kbs });
      toast.ok(t.saved);
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const check = { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 3 } as const;
  return (
    <Modal title={kb ? t.editTitle : t.createTitle} onClose={() => guard.close(onClose)}>
      {guard.dialog}
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="kb-name">{t.name}</label>
          <input
            id="kb-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            required
            autoFocus
          />
        </div>
        <SourceColorField value={color} onChange={setColor} name={name.trim()} help={t.colorHelp} />
        <div className="field">
          <label htmlFor="kb-title">{t.look}</label>
          <div className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 6 }}>
            <span style={{ width: 70 }}>{t.titleLabel}</span>
            <input
              id="kb-title"
              className="input"
              style={{ flex: 1 }}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={100}
              placeholder={t.titlePlaceholder}
            />
          </div>
          <AccentField
            label={t.light}
            value={accentLight}
            onChange={setAccentLight}
            fallback="#009394"
            background="#ffffff"
          />
          <AccentField
            label={t.dark}
            value={accentDark}
            onChange={setAccentDark}
            fallback="#19a9aa"
            background="#151c1b"
          />
          <div className="small muted">{t.lookHelp}</div>
        </div>
        <div className="field">
          {kb?.isDefault ? (
            <div className="small muted">{t.analyticsDefault}</div>
          ) : (
            <>
              <label className="row" style={{ gap: 6, alignItems: 'center' }}>
                <Checkbox
                  checked={analytics}
                  onCheckedChange={(checked) => setAnalytics(checked === true)}
                  disabled={!analyticsOn && !analytics}
                />
                {t.analytics}
              </label>
              <div className="small muted">{analyticsOn ? t.analyticsHint : t.analyticsOff}</div>
            </>
          )}
        </div>
        {isDefault ? <div className="notice info small">{t.everythingHint}</div> : null}
        <div className="field" hidden={isDefault}>
          <div className="label">{t.sources}</div>
          {connectors.isPending ? <Loading /> : null}
          {connectors.data && !sources.length ? <div className="small muted">{t.noSources}</div> : null}
          {sources.map((c) => {
            const whole = sourceIds.includes(c.id);
            const chosen = folders.filter((f) => f.sourceId === c.id);
            const isOpen = open === c.id && !whole;
            return (
              <div key={c.id}>
                <div style={check}>
                  <label className="small" style={{ ...check, marginBottom: 0, flex: 1 }}>
                    <Checkbox checked={whole} onCheckedChange={() => setSourceIds(toggle(sourceIds, c.id))} />
                    <Database className="i" />
                    {c.name}
                    {!whole && chosen.length ? <span className="muted">· {t.chosenFolders(chosen.length)}</span> : null}
                  </label>
                  {!whole ? (
                    <button
                      type="button"
                      className="ib"
                      title={t.folders}
                      aria-label={t.folders}
                      aria-expanded={isOpen}
                      onClick={() => setOpen(isOpen ? null : c.id)}
                    >
                      {isOpen ? <ChevronDown className="i" /> : <ChevronRight className="i" />}
                    </button>
                  ) : null}
                </div>
                {isOpen ? (
                  <SourceFolders
                    workspaceId={workspaceId}
                    sourceId={c.id}
                    chosen={chosen.map((f) => f.path)}
                    onToggle={(path) =>
                      setFolders(
                        chosen.some((f) => f.path === path)
                          ? folders.filter((f) => !(f.sourceId === c.id && f.path === path))
                          : // Choosing a folder replaces the chosen folders below it.
                            [
                              ...folders.filter((f) => !(f.sourceId === c.id && f.path.startsWith(`${path}/`))),
                              { sourceId: c.id, path },
                            ],
                      )
                    }
                  />
                ) : null}
              </div>
            );
          })}
        </div>
        <div className="field" hidden={isDefault}>
          <div className="label">{t.wikiSpaces}</div>
          {spaces.isPending ? <Loading /> : null}
          {spaces.data && !wsSpaces.length ? <div className="small muted">{t.noSpaces}</div> : null}
          {wsSpaces.map((s) => (
            <label key={s.id} className="small" style={check}>
              <Checkbox
                checked={wikiSpaceIds.includes(s.id)}
                onCheckedChange={() => setWikiSpaceIds(toggle(wikiSpaceIds, s.id))}
              />
              <BookOpen className="i" />
              {s.name}
            </label>
          ))}
        </div>
        {empty ? <div className="notice warn small">{t.needsContent}</div> : null}
        {error ? <ErrorBox error={error} /> : null}
        <div className="modal-foot">
          <button type="button" className="btn" onClick={() => guard.close(onClose)}>
            {t.cancel}
          </button>
          <button type="submit" className="btn pri" disabled={busy || !name.trim()}>
            {busy ? <span className="spinner" /> : null}
            {t.save}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Folder tree of one source, from the paths in the index (the external source is not listed again). */
function SourceFolders({
  workspaceId,
  sourceId,
  chosen,
  onToggle,
}: {
  workspaceId: string;
  sourceId: string;
  chosen: string[];
  onToggle: (path: string) => void;
}) {
  const t = useT(M);
  const q = useQuery({
    queryKey: ['kb-folders', workspaceId, sourceId],
    queryFn: () =>
      api<{ path: string; documents: number }[]>(
        `/api/admin/kbs/folders?workspaceId=${encodeURIComponent(workspaceId)}&sourceId=${encodeURIComponent(sourceId)}`,
      ),
  });
  if (q.isPending) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data.length)
    return (
      <div className="small muted" style={{ margin: '2px 0 6px 24px' }}>
        {t.noFolders}
      </div>
    );
  // A folder below a chosen one is part of it already.
  const covered = (p: string) => chosen.some((c) => p.startsWith(`${c}/`));
  return (
    <div style={{ margin: '2px 0 8px 24px', maxHeight: 260, overflowY: 'auto' }}>
      <div className="small muted" style={{ marginBottom: 4 }}>
        {t.folderHint}
      </div>
      {q.data.map((f) => {
        const depth = f.path.split('/').length - 1;
        const inherited = covered(f.path);
        return (
          <label
            key={f.path}
            className="small"
            style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 2, paddingLeft: depth * 16 }}
          >
            <Checkbox
              checked={inherited || chosen.includes(f.path)}
              disabled={inherited}
              onCheckedChange={() => onToggle(f.path)}
            />
            <Folder className="i" />
            {f.path.split('/').pop()}
            <span className="muted">{t.docs(f.documents)}</span>
          </label>
        );
      })}
    </div>
  );
}
