import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { FileText } from 'lucide-react';
import type { SearchHit } from '@yacrag/shared';
import { Modal } from '@/components/ui';
import { fmtDate, intlLocale, positionLabel, sourceLabel } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { useDocumentTypeLabel } from '@/lib/document-types';

/* Hits of the search as the search page and the search lab show them: card, rank move and the scoring dialog. */

const M = defineMessages({
  de: {
    scoreTitle: 'Score (Reciprocal Rank Fusion)',
    close: 'Schließen',
    openDocument: 'Dokument öffnen',
    total: 'Gesamt (RRF)',
    max: (v: string) => `max. ${v}`,
    vector: 'Vektor',
    vectorDetail: (rank: number, share: string) => `Rang ${rank} · Kosinus-Ähnlichkeit · Beitrag ${share}`,
    noVector: 'nicht unter den Vektor-Kandidaten',
    bm25: 'BM25',
    rerank: 'Reranker',
    rerankDetail: 'Relevanz laut Cross-Encoder; die Reihenfolge folgt ihr',
    bm25Detail: (rank: number, config: string, share: string) => `Rang ${rank} · ${config} · Beitrag ${share}`,
    noBm25: 'kein BM25-Treffer',
    rrfNote: (k: number, vw: string, kw: string) =>
      `RRF = Σ Gewicht / (${k} + Rang) über beide Listen; Gewicht Vektor ${vw}, BM25 ${kw}. Der BM25-Balken ist relativ zum besten Treffer dieser Suche.`,
    isNew: 'neu',
    moveTitle: (from: number) => `Im Standard auf Platz ${from}`,
    newTitle: 'Nicht im Standard-Ergebnis',
    moveIn: (label: string, from: number) => `In ${label} auf Platz ${from}`,
    newIn: (label: string) => `Nicht im Ergebnis von ${label}`,
  },
  en: {
    scoreTitle: 'Score (Reciprocal Rank Fusion)',
    close: 'Close',
    openDocument: 'Open document',
    total: 'Total (RRF)',
    max: (v: string) => `max. ${v}`,
    vector: 'Vector',
    vectorDetail: (rank: number, share: string) => `Rank ${rank} · cosine similarity · contribution ${share}`,
    noVector: 'not among the vector candidates',
    bm25: 'BM25',
    rerank: 'Reranker',
    rerankDetail: 'Relevance from the cross-encoder; the order follows it',
    bm25Detail: (rank: number, config: string, share: string) => `Rank ${rank} · ${config} · contribution ${share}`,
    noBm25: 'no BM25 match',
    rrfNote: (k: number, vw: string, kw: string) =>
      `RRF = Σ weight / (${k} + rank) across both lists; weight of vector ${vw}, of BM25 ${kw}. The BM25 bar is relative to the best result of this search.`,
    isNew: 'new',
    moveTitle: (from: number) => `Rank ${from} with the defaults`,
    newTitle: 'Not in the default result',
    moveIn: (label: string, from: number) => `Rank ${from} in ${label}`,
    newIn: (label: string) => `Not in the result of ${label}`,
  },
});

/** Splits text at the query words and marks them; React nodes, no HTML injection. */
export function highlight(text: string, query: string): ReactNode[] {
  const words = [
    ...new Set(
      query
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 2),
    ),
  ];
  if (!words.length) return [text];
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return text.split(re).map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : part));
}

export const whereOf = (hit: SearchHit, sourceName?: string) =>
  [
    sourceName ?? sourceLabel(hit.source.type),
    hit.source.path,
    positionLabel(hit.position),
    fmtDate(hit.timestamp),
  ].filter(Boolean);

export const fmt = (n: number, digits = 4) =>
  n.toLocaleString(intlLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });

/**
 * Rank against a reference result (the defaults; in the lab column A): ▲ moved up, ▼ down, „neu“ missing there.
 * `baseRank` 0 = not there. `label` names the reference in the tooltips.
 */
export function RankMove({ rank, baseRank, label }: { rank: number; baseRank: number; label?: string }) {
  const t = useT(M);
  if (!baseRank)
    return (
      <span className="rankmove up" title={label ? t.newIn(label) : t.newTitle}>
        {t.isNew}
      </span>
    );
  const d = baseRank - rank;
  if (!d) return <span className="rankmove">=</span>;
  return (
    <span
      className={`rankmove ${d > 0 ? 'up' : 'down'}`}
      title={label ? t.moveIn(label, baseRank) : t.moveTitle(baseRank)}
    >
      {d > 0 ? `▲ ${d}` : `▼ ${-d}`}
    </span>
  );
}

export function HitCard({
  hit,
  rank,
  baseRank,
  query,
  sourceName,
  onOpen,
}: {
  hit: SearchHit;
  rank: number;
  /** Rank with the default values while test values are active; 0 = not in that result. */
  baseRank: number | null;
  query: string;
  sourceName?: string;
  onOpen: () => void;
}) {
  const t = useT(M);
  const docType = useDocumentTypeLabel();
  return (
    <div
      className="card hit"
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="row" style={{ gap: 6, alignItems: 'baseline' }}>
        <b style={{ flex: 1, minWidth: 0 }}>{hit.title}</b>
        {baseRank !== null ? <RankMove rank={rank} baseRank={baseRank} /> : null}
        <span className="score" title={t.scoreTitle}>
          {fmt(hit.scoring.rrf)}
        </span>
      </div>
      <span className="st info">{docType(hit.documentType)}</span> <span className="chip">{hit.filetype}</span>
      {hit.language && hit.language !== 'de' ? <span className="chip">{hit.language}</span> : null}{' '}
      <span className="small muted">{whereOf(hit, sourceName).join(' · ')}</span>
      <div className="small" style={{ marginTop: 4 }}>
        … {highlight(hit.snippet, query)}
      </div>
      {hit.tags.length ? (
        <div className="small">
          {hit.tags.map((tag) => (
            <span key={tag} className="chip">
              {tag}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** One bar of the scoring breakdown; `share` is 0…1. */
export function ScoreRow({
  label,
  value,
  detail,
  share,
}: {
  label: string;
  value: string;
  detail: string;
  share: number | null;
}) {
  return (
    <div className="scorerow">
      <div className="scorelabel">{label}</div>
      <div className="scorebar">
        {share !== null ? <span style={{ width: `${Math.max(2, Math.min(100, share * 100))}%` }} /> : null}
      </div>
      <div className="scoreval">
        <b>{value}</b>
        <span className="small muted">{detail}</span>
      </div>
    </div>
  );
}

/** A search hit with the whole chunk and how its score came about. */
export function HitModal({
  hit,
  query,
  sourceName,
  maxBm25,
  onClose,
}: {
  hit: SearchHit;
  query: string;
  sourceName?: string;
  maxBm25: number;
  onClose: () => void;
}) {
  const t = useT(M);
  const docType = useDocumentTypeLabel();
  const s = hit.scoring;
  // Best possible RRF: rank 1 in the vector list and in the BM25 list, each with its weight.
  const rrfMax = (s.vectorWeight + s.keywordWeight) / (s.rrfK + 1);
  return (
    <Modal
      title={hit.title}
      onClose={onClose}
      size="wide"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t.close}
          </button>
          <Link to="/document/$id" params={{ id: hit.documentId }} className="btn pri">
            <FileText className="i" />
            {t.openDocument}
          </Link>
        </>
      }
    >
      <div className="small muted" style={{ marginBottom: 8 }}>
        <span className="st info">{docType(hit.documentType)}</span> <span className="chip">{hit.filetype}</span>{' '}
        <span className="chip">{hit.language}</span> {whereOf(hit, sourceName).join(' · ')}
      </div>

      <div className="scorebox">
        <ScoreRow label={t.total} value={fmt(s.rrf)} detail={t.max(fmt(rrfMax))} share={s.rrf / rrfMax} />
        <ScoreRow
          label={t.vector}
          value={s.vector ? fmt(s.vector.similarity, 3) : '–'}
          detail={s.vector ? t.vectorDetail(s.vector.rank, fmt(s.vectorWeight / (s.rrfK + s.vector.rank))) : t.noVector}
          share={s.vector ? Math.max(0, s.vector.similarity) : null}
        />
        <ScoreRow
          label={t.bm25}
          value={s.bm25 ? fmt(s.bm25.score, 2) : '–'}
          detail={
            s.bm25 ? t.bm25Detail(s.bm25.rank, s.bm25.config, fmt(s.keywordWeight / (s.rrfK + s.bm25.rank))) : t.noBm25
          }
          share={s.bm25 && maxBm25 > 0 ? s.bm25.score / maxBm25 : null}
        />
        {s.rerank !== undefined ? (
          <ScoreRow label={t.rerank} value={fmt(s.rerank, 3)} detail={t.rerankDetail} share={s.rerank} />
        ) : null}
        <div className="small muted" style={{ marginTop: 6 }}>
          {t.rrfNote(s.rrfK, fmt(s.vectorWeight, 1), fmt(s.keywordWeight, 1))}
        </div>
      </div>

      <div className="hitbody">{highlight(hit.content, query)}</div>

      {hit.tags.length ? (
        <div className="small" style={{ marginTop: 8 }}>
          {hit.tags.map((tag) => (
            <span key={tag} className="chip">
              {tag}
            </span>
          ))}
        </div>
      ) : null}
    </Modal>
  );
}
