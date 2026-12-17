import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Film, Image, Music } from 'lucide-react';
import { Empty, ErrorBox, Loading } from '@/components/ui';
import { validateKbSearch } from '@/lib/kb-scope';
import { MEDIA_ACCEPT } from '@/components/upload-bar';
import { KbUploadBar } from '@/components/kb-upload-bar';
import { api } from '@/lib/api';
import { fmtDate, intlLocale, sourceLabel } from '@/lib/format';
import { useDocumentTypeLabel } from '@/lib/document-types';
import { defineMessages, useLocale, useT } from '@/lib/i18n';
import type { DocumentDetail } from '@/lib/types';
import { useWorkspace } from '@/lib/workspace';
import { usePageNames, usePageTitle } from '@/lib/page-title';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/media')({
  validateSearch: validateKbSearch,
  component: MediaPage,
});

const MEDIA_TYPES = ['png', 'jpg', 'gif', 'webp', 'mp3', 'mp4'];
/** Page size of the API; the page loads every media document up to MAX. */
const PAGE = 200;
const MAX = 2000;

const M = defineMessages({
  de: {
    tree: 'Quellen / Präfixe',
    noMedia: 'Keine Medien gefunden.',
    noneFound: 'Keine Bilder, Audio- oder Videodateien in diesem Workspace.',
    uploadHint:
      'PNG, JPG, GIF, WebP, MP3, MP4 bis 25 MB. Gespeichert im S3-Ordner des Workspace; eine Datei mit gleichem Namen wird ersetzt.',
    colFile: 'Datei',
    colType: 'Typ',
    colDocumentType: 'Dokumentart',
    colChanged: 'Geändert',
    colProcessing: 'Verarbeitung',
    transcript: 'Transkript',
    ocr: 'OCR',
    exifNote:
      'EXIF-Daten (Kamera, GPS, Aufnahmedatum) werden nicht gelesen und nicht indexiert; die Datei selbst bleibt unverändert. Text aus OCR und Transkripte sind über die Suche und das Dokument-Detail erreichbar.',
    limitNote: 'Sidecar von Hand korrigieren und „OCR neu“ sind noch nicht verfügbar.',
    truncated: (shown: number, total: number) => `Angezeigt werden die neuesten ${shown} von ${total} Medien.`,
  },
  en: {
    tree: 'Sources / prefixes',
    noMedia: 'No media found.',
    noneFound: 'No images, audio or video files in this workspace.',
    uploadHint:
      'PNG, JPG, GIF, WebP, MP3, MP4 up to 25 MB. Stored in the workspace folder in S3; a file with the same name is replaced.',
    colFile: 'File',
    colType: 'Type',
    colDocumentType: 'Document type',
    colChanged: 'Modified',
    colProcessing: 'Processing',
    transcript: 'Transcript',
    ocr: 'OCR',
    exifNote:
      'EXIF data (camera, GPS, capture date) is neither read nor indexed; the file itself is left unchanged. OCR text and transcripts can be found through search and on the document page.',
    limitNote: 'Correcting the sidecar by hand and "Rerun OCR" are not available yet.',
    truncated: (shown: number, total: number) => `Showing the newest ${shown} of ${total} media files.`,
  },
});

/** Folder of a media document: source name plus the path without the file name. */
function folderOf(d: DocumentDetail): string {
  const p = (d.source.path ?? d.source.externalId).replace(/^\/+/, '');
  const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
  const src = sourceLabel(d.source.type);
  return dir ? `${src}/${dir}` : src;
}

/**
 * S08: images, audio and video. There is no media listing endpoint yet, so this reads the newest documents and keeps
 * the media file types.
 */
function MediaPage() {
  const t = useT(M);
  const docType = useDocumentTypeLabel();
  usePageTitle(usePageNames().media);
  const locale = useLocale();
  const { workspaceId } = useWorkspace();
  const { kb } = Route.useSearch();
  const docs = useQuery({
    queryKey: ['documents', 'media', workspaceId, kb],
    queryFn: async () => {
      // Media only, filtered by the API, page by page up to MAX.
      const items: DocumentDetail[] = [];
      let total: number;
      do {
        const page = await api<{ items: DocumentDetail[]; total: number }>('/api/documents', {
          query: {
            limit: PAGE,
            offset: items.length,
            filetype: MEDIA_TYPES,
            workspaceId: workspaceId ?? undefined,
            kbId: kb,
          },
        });
        total = page.total;
        items.push(...page.items);
        if (!page.items.length) break;
      } while (items.length < Math.min(total, MAX));
      return { items, total };
    },
  });
  const media = useMemo(() => docs.data?.items ?? [], [docs.data]);
  const folders = useMemo(() => {
    const m = new Map<string, DocumentDetail[]>();
    for (const d of media) m.set(folderOf(d), [...(m.get(folderOf(d)) ?? []), d]);
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b, intlLocale()));
  }, [media, locale]);
  const [selected, setSelected] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // Folder names carry the translated source name, so a selection from another language falls back to the first folder.
  const current = (selected && folders.some(([f]) => f === selected) ? selected : folders[0]?.[0]) ?? null;
  const items = folders.find(([f]) => f === current)?.[1] ?? [];
  const { pageItems, pager } = usePagination(items, current);

  // Folder tree: every prefix of every folder path.
  const tree = useMemo(() => {
    const all = new Set<string>();
    for (const [f] of folders) {
      const parts = f.split('/');
      for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join('/'));
    }
    return [...all].sort((a, b) => a.localeCompare(b, intlLocale()));
  }, [folders]);
  const hidden = (f: string) => [...collapsed].some((c) => f.startsWith(`${c}/`));

  return (
    <div className="content">
      <KbUploadBar
        workspaceId={workspaceId}
        accept={MEDIA_ACCEPT}
        hint={t.uploadHint}
        fromUrl
        onDone={() => void docs.refetch()}
      />
      <div className="split">
        <div className="card tree" style={{ alignSelf: 'start' }}>
          <b>{t.tree}</b>
          {docs.isPending ? <Loading /> : null}
          {tree
            .filter((f) => !hidden(f))
            .map((f) => {
              const depth = f.split('/').length - 1;
              const hasChildren = tree.some((x) => x.startsWith(`${f}/`));
              const isOpen = !collapsed.has(f);
              const count = folders.find(([x]) => x === f)?.[1].length;
              return (
                <button
                  key={f}
                  type="button"
                  className={`node ${current === f ? 'on' : ''}`}
                  style={{ paddingLeft: 6 + depth * 14 }}
                  onClick={() => {
                    if (count) setSelected(f);
                    else if (hasChildren)
                      setCollapsed((s) => {
                        const n = new Set(s);
                        if (n.has(f)) n.delete(f);
                        else n.add(f);
                        return n;
                      });
                  }}
                >
                  {hasChildren ? isOpen ? <ChevronDown className="i" /> : <ChevronRight className="i" /> : null}
                  {f.split('/').pop()}
                  {count ? (
                    <span className="muted small" style={{ marginLeft: 'auto' }}>
                      {count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          {docs.data && !tree.length ? <div className="small muted">{t.noMedia}</div> : null}
        </div>
        <div style={{ minWidth: 0 }}>
          {docs.error ? <ErrorBox error={docs.error} /> : null}
          {docs.data && !media.length ? <Empty>{t.noneFound}</Empty> : null}
          {items.length ? (
            <table className="t">
              <thead>
                <tr>
                  <th>{t.colFile}</th>
                  <th>{t.colType}</th>
                  <th>{t.colDocumentType}</th>
                  <th>{t.colChanged}</th>
                  <th>{t.colProcessing}</th>
                </tr>
              </thead>
              <tbody>
                {pageItems.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <Link
                        to="/document/$id"
                        params={{ id: d.id }}
                        style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}
                      >
                        {d.filetype === 'mp4' ? (
                          <Film className="i" />
                        ) : d.filetype === 'mp3' ? (
                          <Music className="i" />
                        ) : (
                          <Image className="i" />
                        )}
                        {d.title}
                      </Link>
                      {d.summary ? <div className="small muted">{d.summary}</div> : null}
                    </td>
                    <td>
                      <span className="chip">{d.filetype}</span>
                    </td>
                    <td className="small">{docType(d.documentType)}</td>
                    <td className="small muted">{fmtDate(d.timestamp)}</td>
                    <td>
                      <span
                        className={`st ${d.processingStatus === 'indexed' ? 'ok' : d.processingStatus === 'failed' ? 'err' : 'info'}`}
                      >
                        {d.filetype === 'mp3' || d.filetype === 'mp4' ? t.transcript : t.ocr} · {d.processingStatus}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <TablePager {...pager} />
          <div className="small muted" style={{ marginTop: 10 }}>
            {t.exifNote}
          </div>
          {docs.data && docs.data.total > media.length ? (
            <div className="notice warn small">{t.truncated(media.length, docs.data.total)}</div>
          ) : null}
          <div className="notice info small">{t.limitNote}</div>
        </div>
      </div>
    </div>
  );
}
