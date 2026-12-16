import { Link, useNavigate } from '@tanstack/react-router';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, FileText } from 'lucide-react';
import type { Citation } from '@yacrag/shared';
import { Markdown } from '@/components/markdown';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/shadcn/sheet';
import { ErrorBox, Loading } from '@/components/ui';
import { api } from '@/lib/api';
import { badgeStyle } from '@/lib/color';
import { fmtDate, positionLabel, sourceLabel } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import type { DocumentDetail } from '@/lib/types';
import { originalHref } from '@/lib/original';

const M = defineMessages({
  de: {
    original: 'Original',
    outdated: (n: number, date: string) =>
      `Quelle ${n} ist seit ${date} über ihrem Prüfdatum und möglicherweise veraltet.`,
    sources: (n: number) => (n === 1 ? '1 Quelle' : `${n} Quellen`),
    showSource: 'Quelle anzeigen',
    reviewOverdue: 'Prüfdatum überschritten',
    openDocument: 'Dokument öffnen',
    citedPassage: 'Zitierte Stelle',
    document: 'Dokument',
    preview: 'Vorschau',
  },
  en: {
    original: 'Original',
    outdated: (n: number, date: string) =>
      `Source ${n} has been past its review date since ${date} and may be outdated.`,
    sources: (n: number) => (n === 1 ? '1 source' : `${n} sources`),
    showSource: 'Show source',
    reviewOverdue: 'Review date passed',
    openDocument: 'Open document',
    citedPassage: 'Cited passage',
    document: 'Document',
    preview: 'Preview',
  },
});

const today = () => new Date().toISOString().slice(0, 10);

/** The platform's copy of the original (uploads, push API, agent, keepCopy); `inline` shows it in the browser. */
const fileUrl = (d: DocumentDetail, inline = false) => `/api/documents/${d.id}/file${inline ? '?inline=1' : ''}`;
const IMAGE = /^image\/(png|jpe?g|gif|webp)$/;

/**
 * The original in the browser, if the platform keeps it: images as a picture, PDFs at the cited page (the
 * browser's PDF viewer understands `#page=N`), audio and video as a player. Word, PowerPoint and web pages
 * have no preview; their text follows below.
 */
function FilePreview({ d, page }: { d: DocumentDetail; page?: number }) {
  if (!d.hasFile) return null;
  const src = fileUrl(d, true);
  if (IMAGE.test(d.mimeType))
    return (
      <img className="srcsheet-img" src={src} alt={d.title} onError={(e) => (e.currentTarget.hidden = true)} />
    );
  if (d.mimeType === 'application/pdf')
    return <iframe className="srcsheet-pdf" src={page ? `${src}#page=${page}` : src} title={d.title} />;
  if (d.mimeType.startsWith('audio/')) return <audio className="srcsheet-media" controls preload="metadata" src={src} />;
  if (d.mimeType.startsWith('video/')) return <video className="srcsheet-img" controls preload="metadata" src={src} />;
  return null;
}

const hasPreview = (d: DocumentDetail | undefined) =>
  Boolean(d?.hasFile && (IMAGE.test(d.mimeType) || /^(application\/pdf|audio\/|video\/)/.test(d.mimeType)));

/** Link to the original: web URLs open in a new tab, app paths stay inside the app. */
function OriginalLink({ uri }: { uri: string }) {
  const t = useT(M);
  // Wiki pages carry an absolute address of this web app; open those inside the app.
  if (typeof window !== 'undefined' && uri.startsWith(`${window.location.origin}/`))
    return <InternalLink href={uri.slice(window.location.origin.length)} />;
  if (/^https?:\/\//i.test(uri))
    return (
      <a href={uri} target="_blank" rel="noopener noreferrer" title={uri}>
        <ExternalLink className="i" style={{ width: 12, height: 12 }} /> {t.original}
      </a>
    );
  if (uri.startsWith('/api/'))
    return (
      <a href={uri} target="_blank" rel="noopener noreferrer">
        <ExternalLink className="i" style={{ width: 12, height: 12 }} /> {t.original}
      </a>
    );
  if (uri.startsWith('/') && !uri.startsWith('//')) return <InternalLink href={uri} />;
  return null;
}

function InternalLink({ href }: { href: string }) {
  const t = useT(M);
  const navigate = useNavigate();
  return (
    <a
      href={href}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        void navigate({ href });
      }}
    >
      {t.original}
    </a>
  );
}

/**
 * Sources under an answer (S02.4) with a warning for documents past their review date (S02.3, A20).
 * Document details are fetched per citation to know the source type and `validUntil`.
 */
export function SourceList({
  citations,
  anchorPrefix,
  highlighted,
  onOpen,
}: {
  citations: Citation[];
  anchorPrefix: string;
  highlighted: number | null;
  /** Opens the source in the side sheet. */
  onOpen: (c: Citation) => void;
}) {
  const t = useT(M);
  // Collapsed by default; a click on a [n] in the answer opens the list so the source can be highlighted.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (highlighted !== null) setOpen(true);
  }, [highlighted]);
  const docs = useQueries({
    queries: citations.map((c) => ({
      queryKey: ['document', c.documentId],
      queryFn: () => api<DocumentDetail>(`/api/documents/${c.documentId}`),
      staleTime: 5 * 60_000,
      retry: false,
    })),
  });
  if (!citations.length) return null;
  const outdated = citations
    .map((c, i) => ({ c, d: docs[i]?.data }))
    .filter((x) => x.d?.validUntil && x.d.validUntil < today());
  // One badge per source (connector), in the order they are first cited.
  const sources = [...new Map(citations.filter((c) => c.source?.name).map((c) => [c.source!.id, c.source!])).values()];

  return (
    <>
      {outdated.map(({ c, d }) => (
        <div key={c.n} className="notice warn small" style={{ margin: '8px 0 0' }}>
          {t.outdated(c.n, fmtDate(d!.validUntil))}
        </div>
      ))}
      <button type="button" className="srctoggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown className="i" /> : <ChevronRight className="i" />}
        {t.sources(citations.length)}
        {sources.map((x) => (
          <span key={x.id} className="srcbadge" style={badgeStyle(x.color)}>
            {x.name}
          </span>
        ))}
      </button>
      <div className="srcs" hidden={!open}>
        {citations.map((c, i) => {
          const d = docs[i]?.data;
          const where = positionLabel(c.position);
          const past = d?.validUntil && d.validUntil < today();
          return (
            <div key={c.n} id={`${anchorPrefix}${c.n}`} className={`srcc ${highlighted === c.n ? 'hl' : ''}`}>
              <b>
                <span className="cite" style={badgeStyle(c.source?.color)}>
                  {c.n}
                </span>{' '}
                <button type="button" className="srcopen" onClick={() => onOpen(c)} title={t.showSource}>
                  {c.title}
                </button>
              </b>
              {c.source?.name ? (
                <span className="srcbadge" style={badgeStyle(c.source.color)}>
                  {c.source.name}
                </span>
              ) : null}{' '}
              <span className="muted">
                {[
                  d ? sourceLabel(d.source.type) : c.source ? sourceLabel(c.source.type) : null,
                  where,
                  d ? fmtDate(d.timestamp) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>{' '}
              {past ? <span className="st warn">{t.reviewOverdue}</span> : null}{' '}
              <OriginalLink uri={d ? (originalHref(d, { inline: true }) ?? '') : ''} />
              {d?.hasFile && IMAGE.test(d.mimeType) ? (
                <button type="button" className="srcthumb" onClick={() => onOpen(c)} title={t.showSource}>
                  <img
                    src={fileUrl(d, true)}
                    alt=""
                    loading="lazy"
                    onError={(e) => ((e.currentTarget.parentElement as HTMLElement).hidden = true)}
                  />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * One source in a side sheet (shadcn Sheet): the cited passage first, then the whole document text,
 * with links to the document page and the original.
 */
export function SourceSheet({ citation, onClose }: { citation: Citation | null; onClose: () => void }) {
  const t = useT(M);
  const c = citation;
  const doc = useQuery({
    queryKey: ['document', c?.documentId],
    queryFn: () => api<DocumentDetail>(`/api/documents/${c!.documentId}`),
    enabled: Boolean(c),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const text = useQuery({
    queryKey: ['document-text', c?.documentId],
    queryFn: () => api<{ text: string; chunks: number }>(`/api/documents/${c!.documentId}/text`),
    enabled: Boolean(c),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const d = doc.data;
  const past = d?.validUntil && d.validUntil < today();
  const type = d ? d.source.type : c?.source?.type;

  return (
    <Sheet open={Boolean(c)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="srcsheet w-full sm:max-w-2xl gap-0">
        {c ? (
          <>
            <SheetHeader className="srcsheet-head">
              <SheetTitle className="flex items-center gap-2 pr-8">
                <span className="cite" style={badgeStyle(c.source?.color)}>
                  {c.n}
                </span>
                <span className="truncate">{c.title}</span>
              </SheetTitle>
              <SheetDescription asChild>
                <div className="flex flex-wrap items-center gap-2">
                  {c.source?.name ? (
                    <span className="srcbadge" style={{ ...badgeStyle(c.source.color), marginTop: 0 }}>
                      {c.source.name}
                    </span>
                  ) : null}
                  <span>
                    {[type ? sourceLabel(type) : null, positionLabel(c.position), d ? fmtDate(d.timestamp) : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {past ? <span className="st warn">{t.reviewOverdue}</span> : null}
                </div>
              </SheetDescription>
              {d?.tags.length ? (
                <div className="flex flex-wrap items-center gap-1 small">
                  {d.tags.map((tag) => (
                    <span key={tag.concept} className="chip">
                      {tag.concept}
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="srcsheet-links">
                <Link to="/document/$id" params={{ id: c.documentId }} className="btn sm" onClick={onClose}>
                  <FileText className="i" />
                  {t.openDocument}
                </Link>
                <span className="btn sm srcsheet-orig">
                  <OriginalLink uri={d ? (originalHref(d, { inline: true }) ?? '') : ''} />
                </span>
              </div>
            </SheetHeader>
            <div className="srcsheet-body">
              {d && hasPreview(d) ? (
                <>
                  <h6>{t.preview}</h6>
                  <FilePreview d={d} page={c.position.page} />
                </>
              ) : null}
              <h6>{t.citedPassage}</h6>
              <blockquote className="srcsheet-quote">{c.snippet}</blockquote>
              <h6>{t.document}</h6>
              {text.isPending ? <Loading /> : null}
              {text.error ? <ErrorBox error={text.error} /> : null}
              {text.data ? <Markdown text={text.data.text} /> : null}
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
