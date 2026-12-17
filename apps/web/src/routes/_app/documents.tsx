import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { BookPlus, ExternalLink, Search, Trash2 } from 'lucide-react';
import { AdoptDialog } from '@/components/drafts/adopt-dialog';
import { DraftPane, DraftStatus, fetchDraft } from '@/components/drafts/draft-pane';
import { ConfirmDialog, Empty, ErrorBox, Loading, useToast } from '@/components/ui';
import { DOCUMENT_ACCEPT } from '@/components/upload-bar';
import { KbUploadBar } from '@/components/kb-upload-bar';
import { DocumentsCard } from '@/components/admin/source-documents';
import { api } from '@/lib/api';
import { validateChatSearch } from '@/lib/chat-search';
import { useActiveKb } from '@/lib/kb-scope';
import { daysUntil, fmtRelative } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { qk, useChats, useDrafts, useMe, useSources } from '@/lib/queries';
import { useWorkspace } from '@/lib/workspace';
import type { DraftSummary } from '@/lib/types';
import type { Draft } from '@yacrag/shared';
import { usePageTitle } from '@/lib/page-title';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/documents')({
  validateSearch: validateChatSearch,
  component: DraftsPage,
});

type StatusFilter = 'all' | 'draft' | 'wiki' | 'changed';
const FILTERS: StatusFilter[] = ['all', 'draft', 'wiki', 'changed'];

const M = defineMessages({
  de: {
    filters: { all: 'Alle', draft: 'Entwurf', wiki: 'Im Wiki', changed: 'Geändert seit Übernahme' } as Record<
      StatusFilter,
      string
    >,
    title: 'Meine Dokumente',
    workspace: (name: string) => `Workspace ${name}`,
    searchPlaceholder: 'Dokumente durchsuchen',
    noneForFilter: 'Keine Dokumente für diesen Filter.',
    noneYet: 'Noch keine Dokumente. Im Chat erzeugst du sie mit „Als Dokument ausarbeiten“.',
    uploadDocs: 'Dokumente hochladen',
    uploadedTitle: 'Hochgeladene Dateien',
    websitesTitle: 'Webseiten',
    kbDocsTitle: (name: string) => `Dokumente in „${name}“`,
    uploadedPick: 'Hochgeladene Dateien gehören zu einem Workspace: oben einen wählen, um sie zu sehen.',
    draftsTitle: 'Entwürfe aus dem Chat',
    uploadHint:
      'PDF, Word, Excel, PowerPoint, Text, Markdown, CSV, HTML bis 25 MB. Hochgeladene Dateien sind nach dem Indexieren für alle Mitglieder des Workspace durchsuchbar (Quelle „Uploads“), anders als die Entwürfe unten.',
    colTitle: 'Titel',
    colChat: 'Aus Chat',
    colVersion: 'Version',
    colStatus: 'Status',
    colChanged: 'Geändert',
    colDeletedIn: 'Gelöscht in',
    inDays: (n: number) => `${n} Tagen`,
    open: 'Öffnen',
    applyChanges: 'Änderungen übernehmen',
    addToWiki: 'Ins Wiki übernehmen',
    delete: 'Löschen',
    shownFrom: (name: string) => `Gezeigt werden Entwürfe aus Workspace ${name}. `,
    unassigned: (n: number) =>
      `${n} ältere ${n === 1 ? 'Entwurf hat' : 'Entwürfe haben'} keinen Workspace und ${n === 1 ? 'erscheint' : 'erscheinen'} nur bei`,
    allWorkspaces: '„Workspace: alle“',
    privacy:
      'Entwürfe siehst nur du; teilen ist nicht möglich. Sie werden nicht durchsucht und nicht indexiert und 30 Tage nach der letzten Änderung gelöscht. Was bleiben soll, übernimm ins Wiki.',
    deleteTitle: 'Dokument löschen?',
    deleteText: (title: string) =>
      `„${title}“ wird mit allen Versionen gelöscht. Eine bereits übernommene Wiki-Seite bleibt bestehen.`,
  },
  en: {
    filters: { all: 'All', draft: 'Draft', wiki: 'In wiki', changed: 'Changed since added' },
    title: 'My documents',
    workspace: (name: string) => `Workspace ${name}`,
    searchPlaceholder: 'Search documents',
    noneForFilter: 'No documents for this filter.',
    noneYet: 'No documents yet. Create them in the chat with "Turn into document".',
    uploadDocs: 'Upload documents',
    uploadedTitle: 'Uploaded files',
    websitesTitle: 'Web pages',
    kbDocsTitle: (name: string) => `Documents in “${name}”`,
    uploadedPick: 'Uploaded files belong to a workspace: pick one at the top to see them.',
    draftsTitle: 'Drafts from the chat',
    uploadHint:
      'PDF, Word, Excel, PowerPoint, text, Markdown, CSV, HTML up to 25 MB. Uploaded files can be searched by every member of the workspace once indexed (source “Uploads”), unlike the drafts below.',
    colTitle: 'Title',
    colChat: 'From chat',
    colVersion: 'Version',
    colStatus: 'Status',
    colChanged: 'Modified',
    colDeletedIn: 'Deleted in',
    inDays: (n: number) => (n === 1 ? '1 day' : `${n} days`),
    open: 'Open',
    applyChanges: 'Apply changes',
    addToWiki: 'Add to wiki',
    delete: 'Delete',
    shownFrom: (name: string) => `Showing drafts from workspace ${name}. `,
    unassigned: (n: number) =>
      `${n} older ${n === 1 ? 'draft has' : 'drafts have'} no workspace and ${n === 1 ? 'appears' : 'appear'} only under`,
    allWorkspaces: '"Workspace: all"',
    privacy:
      'Only you can see drafts; they cannot be shared. They are not searched or indexed and are deleted 30 days after the last change. Add anything worth keeping to the wiki.',
    deleteTitle: 'Delete document?',
    deleteText: (title: string) =>
      `"${title}" will be deleted with all its versions. A wiki page already added from it stays.`,
  },
});

const changed = (d: DraftSummary) =>
  d.wikiPageId !== null && d.adoptedVersion !== null && d.adoptedVersion !== d.version;

/** My documents (S25): private drafts, 30 days after the last change, adoptable into the wiki. */
function DraftsPage() {
  const t = useT(M);
  usePageTitle(t.title);
  const { doc } = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const drafts = useDrafts();
  const allDrafts = useDrafts(true);
  const { workspaceId, setWorkspaceId } = useWorkspace();
  // Opened from a knowledge base's sidebar group: its documents instead of uploads and web pages (the standard one is everything).
  const kb = useActiveKb();
  const kbOwn = kb && !kb.isDefault ? kb : null;
  const unassigned = workspaceId ? (allDrafts.data ?? []).filter((d) => !d.workspaceId).length : 0;
  const me = useMe();
  const wsName = workspaceId ? me.workspaces.find((w) => w.id === workspaceId)?.name : null;
  // Pages of the workspace's website sources; the card shows only when the workspace has one.
  const sources = useSources(workspaceId ? [workspaceId] : []);
  const webSources = useMemo(
    () => (workspaceId ? (sources.data ?? []).filter((s) => s.sourceType === 'web') : []),
    [sources.data, workspaceId],
  );
  const webNames = useMemo(() => new Map(webSources.map((s) => [s.connectorId, s.name])), [webSources]);
  // Titles of all chats: a draft's chat may lie in another workspace.
  const chats = useChats(undefined, true);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [adopting, setAdopting] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<DraftSummary | null>(null);

  const chatTitle = useMemo(() => new Map((chats.data ?? []).map((c) => [c.id, c.title])), [chats.data]);
  const rows = (drafts.data ?? []).filter((d) => {
    if (q.trim() && !d.title.toLowerCase().includes(q.trim().toLowerCase())) return false;
    if (status === 'draft') return d.wikiPageId === null;
    if (status === 'wiki') return d.wikiPageId !== null;
    if (status === 'changed') return changed(d);
    return true;
  });
  const { pageItems, pager } = usePagination(rows, `${q.trim()}|${status}|${workspaceId ?? ''}`);

  const open = (d: DraftSummary) => {
    if (d.chatId && chatTitle.has(d.chatId))
      void navigate({ to: '/chat/$chatId', params: { chatId: d.chatId }, search: { doc: d.id } });
    else void navigate({ to: '/documents', search: { doc: d.id } });
  };

  const table = (
    <div className="content">
      <div className="row" style={{ marginBottom: 12 }}>
        <h4 className="title">{t.title}</h4>
        {wsName ? <span className="small muted">{t.workspace(wsName)}</span> : null}
        <span style={{ flex: 1 }} />
        <label className="input row" style={{ minWidth: 240, gap: 6, flexWrap: 'nowrap' }}>
          <Search className="i" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t.searchPlaceholder}
            style={{
              border: 0,
              outline: 0,
              background: 'transparent',
              color: 'var(--ink)',
              font: 'inherit',
              width: '100%',
            }}
          />
        </label>
      </div>
      <KbUploadBar
        workspaceId={workspaceId}
        accept={DOCUMENT_ACCEPT}
        label={t.uploadDocs}
        hint={t.uploadHint}
        fromUrl
      />
      {kbOwn ? (
        <DocumentsCard
          key={`kb-${kbOwn.id}`}
          filter={{ workspaceId: kbOwn.workspaceId, kbId: kbOwn.id }}
          title={t.kbDocsTitle(kbOwn.name)}
        />
      ) : workspaceId ? (
        <>
          <DocumentsCard key={workspaceId} filter={{ connectorId: `upload-${workspaceId}` }} title={t.uploadedTitle} />
          {webSources.length ? (
            <DocumentsCard
              key={`web-${workspaceId}`}
              filter={{ workspaceId, sourceType: 'web' }}
              title={t.websitesTitle}
              sourceNames={webSources.length > 1 ? webNames : undefined}
            />
          ) : null}
        </>
      ) : (
        <div className="small muted">{t.uploadedPick}</div>
      )}
      <h5 style={{ marginTop: 20 }}>{t.draftsTitle}</h5>
      <div className="row small" style={{ marginBottom: 10, gap: 0 }}>
        {FILTERS.map((k) => (
          <button key={k} type="button" className={`chip ${status === k ? 'on' : ''}`} onClick={() => setStatus(k)}>
            {t.filters[k]}
          </button>
        ))}
      </div>
      {drafts.isPending ? <Loading /> : null}
      {drafts.error ? <ErrorBox error={drafts.error} /> : null}
      {drafts.data && !rows.length ? <Empty>{drafts.data.length ? t.noneForFilter : t.noneYet}</Empty> : null}
      {rows.length ? (
        <table className="t">
          <thead>
            <tr>
              <th>{t.colTitle}</th>
              <th>{t.colChat}</th>
              <th>{t.colVersion}</th>
              <th>{t.colStatus}</th>
              <th>{t.colChanged}</th>
              <th>{t.colDeletedIn}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {pageItems.map((d) => (
              <tr
                key={d.id}
                className={d.id === doc ? 'clickable' : undefined}
                style={d.id === doc ? { background: 'var(--soft)' } : undefined}
              >
                <td>
                  <b>{d.title}</b>
                </td>
                <td className="small">
                  {d.chatId && chatTitle.has(d.chatId) ? (
                    <Link to="/chat/$chatId" params={{ chatId: d.chatId }}>
                      {chatTitle.get(d.chatId)}
                    </Link>
                  ) : (
                    <span className="muted">–</span>
                  )}
                </td>
                <td>{d.version}</td>
                <td>
                  <DraftStatus
                    draft={{
                      wikiPageId: d.wikiPageId,
                      changedSinceAdoption: changed(d),
                      adoptedVersion: d.adoptedVersion,
                    }}
                  />
                </td>
                <td className="small muted">{fmtRelative(d.updatedAt)}</td>
                <td className="small">{t.inDays(daysUntil(d.expiresAt))}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button type="button" className="btn sm" onClick={() => open(d)}>
                    <ExternalLink className="i" />
                    {t.open}
                  </button>{' '}
                  {!d.wikiPageId || changed(d) ? (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={async () => {
                        try {
                          setAdopting(await fetchDraft(d.id));
                        } catch (e) {
                          toast.error(e);
                        }
                      }}
                    >
                      <BookPlus className="i" />
                      {d.wikiPageId ? t.applyChanges : t.addToWiki}
                    </button>
                  ) : null}{' '}
                  <button type="button" className="btn sm danger" onClick={() => setDeleting(d)} title={t.delete}>
                    <Trash2 className="i" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <TablePager {...pager} />
      <div className="notice info small" style={{ marginTop: 12 }}>
        {wsName ? t.shownFrom(wsName) : ''}
        {unassigned ? (
          <>
            {t.unassigned(unassigned)}{' '}
            <button type="button" className="linklike" onClick={() => setWorkspaceId(null)}>
              {t.allWorkspaces}
            </button>
            .{' '}
          </>
        ) : null}
        {t.privacy}
      </div>
      {adopting ? <AdoptDialog draft={adopting} onClose={() => setAdopting(null)} /> : null}
      {deleting ? (
        <ConfirmDialog
          title={t.deleteTitle}
          text={t.deleteText(deleting.title)}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await api(`/api/drafts/${deleting.id}`, { method: 'DELETE' });
            await qc.invalidateQueries({ queryKey: qk.drafts });
            if (doc === deleting.id) void navigate({ to: '/documents', search: {} });
          }}
        />
      ) : null}
    </div>
  );

  if (!doc) return table;
  return (
    <div className="content flush">
      <div className="artgrid">
        <div style={{ overflow: 'auto', minHeight: 0 }}>{table}</div>
        <DraftPane draftId={doc} onClose={() => void navigate({ to: '/documents', search: {} })} />
      </div>
    </div>
  );
}
