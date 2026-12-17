import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ExternalLink, Search, Trash2 } from 'lucide-react';
import { ConfirmDialog, ErrorBox, Loading, useToast } from '@/components/ui';
import { TablePager, usePageSize } from '@/components/table-pager';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { fmtDateTime, fmtNumber } from '@/lib/format';
import { originalHref } from '@/lib/original';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe } from '@/lib/queries';
import type { DocumentDetail } from '@/lib/types';

const M = defineMessages({
  de: {
    title: 'Dokumente',
    count: (n: string) => `${n} im Index`,
    search: 'Titel oder Adresse suchen',
    colTitle: 'Titel',
    colIndexed: 'Indexiert',
    colChunks: 'Chunks',
    colSource: 'Quelle',
    none: 'Keine Dokumente.',
    noneForSearch: 'Keine Treffer.',
    open: 'Original öffnen',
    hint: 'Ein Klick auf den Titel zeigt Volltext, Chunks und Attribute des Dokuments.',
    delete: 'Löschen',
    deleteTitle: 'Datei löschen?',
    deleteText: (name: string) =>
      `„${name}“ wird aus der Quelle „Uploads“ und aus dem Index gelöscht, für alle Mitglieder des Workspace und in jeder Wissensbasis. Das lässt sich nicht rückgängig machen.`,
    deleted: 'Gelöscht',
  },
  en: {
    title: 'Documents',
    count: (n: string) => `${n} in the index`,
    search: 'Search title or address',
    colTitle: 'Title',
    colIndexed: 'Indexed',
    colChunks: 'Chunks',
    colSource: 'Source',
    none: 'No documents.',
    noneForSearch: 'No matches.',
    open: 'Open original',
    hint: 'Click a title to see the full text, chunks and attributes of the document.',
    delete: 'Delete',
    deleteTitle: 'Delete file?',
    deleteText: (name: string) =>
      `"${name}" is deleted from the source “Uploads” and from the index, for every member of the workspace and in every knowledge base. This cannot be undone.`,
    deleted: 'Deleted',
  },
});

/** Workspace of an uploaded document (source `upload-<workspace>`); only those can be deleted here. */
const uploadWorkspace = (connectorId: string) => /^upload-(.+)$/.exec(connectorId)?.[1] ?? null;

/** Every document of a source (for a website: every page), searchable, with a link to its document page. */
export function SourceDocumentsCard({ connectorId }: { connectorId: string }) {
  return <DocumentsCard filter={{ connectorId }} />;
}

/**
 * Documents of a source (`connectorId`), of a knowledge base (`kbId`) or of every source of one type in a workspace
 * (`workspaceId` + `sourceType`), searchable by title and address, paged.
 * With `sourceNames` a column names the source of each document.
 */
export function DocumentsCard({
  filter,
  sourceNames,
  title,
}: {
  filter: { connectorId?: string; kbId?: string; workspaceId?: string; sourceType?: string };
  sourceNames?: Map<string, string>;
  /** Heading instead of „Dokumente“. */
  title?: string;
}) {
  const t = useT(M);
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = usePageSize();
  const offset = page * pageSize;
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const access = accessOf(me);
  // Uploads go away by the person who uploaded them or an admin of the workspace (the API checks the same).
  const canDelete = (d: DocumentDetail) => {
    const ws = uploadWorkspace(d.connectorId);
    return Boolean(ws && (access.isWorkspaceAdmin(ws) || d.owner === me.id));
  };
  const [deleting, setDeleting] = useState<DocumentDetail | null>(null);
  // Deleted rows disappear at once; the index drops them a moment later (ingest job).
  const [gone, setGone] = useState<Set<string>>(() => new Set());

  // Search after a short pause in typing; a new search starts on the first page.
  useEffect(() => {
    const id = setTimeout(() => {
      setQ(input.trim());
      setPage(0);
    }, 300);
    return () => clearTimeout(id);
  }, [input]);

  const docs = useQuery({
    queryKey: [
      'source-documents',
      filter.connectorId ?? null,
      filter.kbId ?? null,
      filter.workspaceId ?? null,
      filter.sourceType ?? null,
      q,
      offset,
      pageSize,
    ],
    queryFn: () =>
      api<{ items: DocumentDetail[]; total: number }>('/api/documents', {
        query: { ...filter, q: q || undefined, limit: pageSize, offset },
      }),
    placeholderData: keepPreviousData,
  });
  const total = docs.data?.total ?? 0;
  // Rows deleted on the last page: go back to the last page that still has rows.
  useEffect(() => {
    if (docs.data && page > 0 && offset >= total) setPage(Math.max(0, Math.ceil(total / pageSize) - 1));
  }, [docs.data, page, offset, total, pageSize]);
  const items = (docs.data?.items ?? []).filter((d) => !gone.has(d.id));

  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <h5 style={{ margin: 0 }}>
          {title ?? t.title} {docs.data ? <span className="muted small">· {t.count(fmtNumber(total))}</span> : null}
        </h5>
        <label className="row" style={{ gap: 6, alignItems: 'center', minWidth: 260 }}>
          <Search className="i" aria-hidden />
          <input
            className="input"
            type="search"
            placeholder={t.search}
            aria-label={t.search}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
      </div>
      {docs.error ? <ErrorBox error={docs.error} /> : null}
      {docs.isPending ? <Loading /> : null}
      {docs.data && !items.length ? (
        <div className="small muted" style={{ marginTop: 8 }}>
          {q ? t.noneForSearch : t.none}
        </div>
      ) : null}
      {items.length ? (
        <>
          <table className="t" style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th>{t.colTitle}</th>
                {sourceNames ? <th>{t.colSource}</th> : null}
                <th>{t.colIndexed}</th>
                <th style={{ textAlign: 'right' }}>{t.colChunks}</th>
                {items.some(canDelete) ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((d) => (
                <tr key={d.id}>
                  <td style={{ overflowWrap: 'anywhere' }}>
                    {/* Document and original open in a new tab, so the list keeps its search and page. */}
                    <Link to="/document/$id" params={{ id: d.id }} target="_blank" rel="noopener noreferrer">
                      <b>{d.title || d.source.externalId}</b>
                    </Link>
                    {(() => {
                      // Local originals open only through the platform's protected copy, never by their storage address.
                      const href = originalHref(d, { inline: true });
                      const label =
                        d.hasFile || !/^https?:\/\//.test(d.source.uri)
                          ? (d.source.path ?? d.source.externalId)
                          : d.source.uri;
                      return href ? (
                        <div className="small muted">
                          <a href={href} target="_blank" rel="noopener noreferrer" title={t.open} className="muted">
                            {label}{' '}
                            <ExternalLink
                              style={{ width: 12, height: 12, display: 'inline', verticalAlign: '-2px' }}
                              aria-hidden
                            />
                          </a>
                        </div>
                      ) : (
                        <div className="small muted">{d.source.path ?? d.source.externalId}</div>
                      );
                    })()}
                    {d.processingMessage ? (
                      <div className="small" style={{ color: 'var(--warn)' }}>
                        {d.processingMessage}
                      </div>
                    ) : null}
                  </td>
                  {sourceNames ? <td className="small">{sourceNames.get(d.connectorId) ?? d.source.type}</td> : null}
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>
                    {fmtDateTime(d.indexedAt)}
                  </td>
                  <td style={{ textAlign: 'right' }}>{fmtNumber(d.chunkCount)}</td>
                  {items.some(canDelete) ? (
                    <td style={{ textAlign: 'right' }}>
                      {canDelete(d) ? (
                        <button
                          type="button"
                          className="ib"
                          title={t.delete}
                          aria-label={t.delete}
                          onClick={() => setDeleting(d)}
                        >
                          <Trash2 className="i" />
                        </button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
          <TablePager
            page={page}
            pageSize={pageSize}
            total={total}
            onPageChange={setPage}
            onPageSizeChange={(n) => {
              setPageSize(n);
              setPage(0);
            }}
          />
          <div className="small muted" style={{ marginTop: 4 }}>
            {t.hint}
          </div>
        </>
      ) : null}
      {deleting ? (
        <ConfirmDialog
          title={t.deleteTitle}
          text={t.deleteText(deleting.title || deleting.source.externalId)}
          confirmLabel={t.delete}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            const ws = uploadWorkspace(deleting.connectorId)!;
            // Dots encoded: the Vite dev server would answer a path ending in `.pdf` itself instead of the /api proxy.
            const name = encodeURIComponent(deleting.source.externalId).replace(/\./g, '%2E');
            await api(`/api/uploads/${ws}/${name}`, { method: 'DELETE' });
            setGone((s) => new Set(s).add(deleting.id));
            toast.ok(t.deleted);
            const refresh = () => {
              void qc.invalidateQueries({ queryKey: ['source-documents'] });
              void qc.invalidateQueries({ queryKey: ['documents'] });
            };
            setTimeout(refresh, 3000);
            setTimeout(refresh, 10000);
          }}
        />
      ) : null}
    </div>
  );
}

const TM = defineMessages({
  de: {
    tags: 'Schlagwörter dieser Quelle',
    tagsHint:
      'Von der KI beim Import vergeben oder aus der Quelle übernommen; die Zahl nennt die Dokumente. Ein Klick sucht in dieser Quelle.',
    noTags: 'Noch keine Schlagwörter.',
  },
  en: {
    tags: 'Keywords of this source',
    tagsHint:
      'Assigned by the AI at import or taken from the source; the number counts the documents. A click searches this source.',
    noTags: 'No keywords yet.',
  },
});

/** The keywords of one source with document counts; each opens the search for that keyword in the source. */
export function SourceTagsCard({ connectorId }: { connectorId: string }) {
  const t = useT(TM);
  const tags = useQuery({
    queryKey: ['tags', 'source', connectorId],
    queryFn: () => api<{ concept: string; count: number }[]>('/api/tags', { query: { connectorId } }),
  });
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <h5>{t.tags}</h5>
      <div className="small muted" style={{ marginBottom: 8 }}>
        {t.tagsHint}
      </div>
      {tags.isPending ? <Loading /> : null}
      {tags.error ? <ErrorBox error={tags.error} /> : null}
      {tags.data && !tags.data.length ? <div className="small muted">{t.noTags}</div> : null}
      <div>
        {(tags.data ?? []).slice(0, 60).map((tag) => (
          <Link key={tag.concept} className="chip" to="/search" search={{ tag: [tag.concept], src: [connectorId] }}>
            {tag.concept} <span className="muted">{fmtNumber(tag.count)}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
